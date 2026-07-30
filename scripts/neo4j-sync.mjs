#!/usr/bin/env node
// Bulk reconcile the Neo4j graph with the extraction artifacts on disk. For every
// video that has a `<id>.comments.json` and/or `<id>.document-graph.json` in output/,
// compare what's on disk against what's in the graph and re-import anything that is
// missing or behind. This is the one-command version of the by-hand repair you do
// after Neo4j has been down while videos were still being added.
//
// Read-only by default (prints the plan); pass --write to apply. Never deletes: a
// video whose graph copy is *ahead* of disk (more comments in Neo4j than in the local
// file) is reported and left untouched, so re-syncing can't lose data.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_DATABASE,
  DEFAULT_NEO4J_URL,
  cypherRows,
  loadDotEnv,
  resolveConfig,
} from "./neo4j-lib.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_DIR = path.resolve(SCRIPT_DIR, "..");
const OUT_DIR = path.join(PROJECT_DIR, "output");
const COMMENTS_IMPORTER = path.join(SCRIPT_DIR, "neo4j-import-youtube-comments.mjs");
const DOCUMENT_IMPORTER = path.join(SCRIPT_DIR, "neo4j-import-document.mjs");
const CHILD_TIMEOUT_MS = Number(process.env.YCA_SYNC_CHILD_TIMEOUT_MS || 120000);

// One round-trip: for each disk-known id, does the video node exist and how many
// comments / chapters does the graph hold? Scoped to disk ids so channel-only videos
// (metadata with no local extraction) are never touched.
export const SYNC_GRAPH_QUERY = `
  UNWIND $ids AS id
  OPTIONAL MATCH (v:YouTubeVideo {id: id})
  OPTIONAL MATCH (v)-[:HAS_COMMENT]->(comment:YouTubeComment)
  OPTIONAL MATCH (v)-[:HAS_CHAPTER]->(chapter)
  RETURN id, v IS NOT NULL AS inGraph,
         count(DISTINCT comment) AS comments, count(DISTINCT chapter) AS chapters
`;

// Scan output/ for the two importable artifacts per video. `comments` is the count in
// the local file (null when the file is unreadable), used to detect a graph that's behind.
export function scanDiskVideos(outDir = OUT_DIR) {
  if (!fs.existsSync(outDir)) return [];
  const byId = new Map();
  const entryFor = (id) => {
    let entry = byId.get(id);
    if (!entry) {
      entry = { id, comments: null, commentsPath: null, docGraphPath: null };
      byId.set(id, entry);
    }
    return entry;
  };
  for (const file of fs.readdirSync(outDir)) {
    const commentsMatch = file.match(/^(.+)\.comments\.json$/);
    if (commentsMatch) {
      const entry = entryFor(commentsMatch[1]);
      entry.commentsPath = path.join(outDir, file);
      try {
        const data = JSON.parse(fs.readFileSync(entry.commentsPath, "utf8"));
        entry.comments = Array.isArray(data.comments) ? data.comments.length : null;
      } catch {
        entry.comments = null;
      }
      continue;
    }
    const graphMatch = file.match(/^(.+)\.document-graph\.json$/);
    if (graphMatch) {
      entryFor(graphMatch[1]).docGraphPath = path.join(outDir, file);
    }
  }
  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function emptyGraphState() {
  return { inGraph: false, comments: 0, chapters: 0 };
}

// Decide, for a single video, what (if anything) needs re-importing. Pure: no I/O.
function classifyVideo(disk, graph) {
  const action = { videoId: disk.id, comments: false, docGraph: false, reasons: [] };

  if (!graph.inGraph) {
    if (disk.commentsPath) { action.comments = true; action.reasons.push("video not in graph"); }
    if (disk.docGraphPath) { action.docGraph = true; action.reasons.push("video not in graph"); }
    return { action, outcome: action.comments || action.docGraph ? "repair" : "inSync" };
  }

  const commentsUnreadable = disk.commentsPath && disk.comments === null;
  if (!commentsUnreadable && disk.comments !== null && disk.comments > graph.comments) {
    action.comments = true;
    action.reasons.push(`comments disk=${disk.comments} > graph=${graph.comments}`);
  }
  if (disk.docGraphPath && graph.chapters === 0) {
    action.docGraph = true;
    action.reasons.push("document graph on disk but not in graph");
  }
  if (action.comments || action.docGraph) return { action, outcome: "repair" };

  const graphAhead = disk.comments !== null && disk.comments < graph.comments;
  if (graphAhead) return { action, outcome: "ahead", ahead: { videoId: disk.id, disk: disk.comments, graph: graph.comments } };
  if (commentsUnreadable) return { action, outcome: "unreadable" };
  return { action, outcome: "inSync" };
}

// Build the reconciliation plan from a disk scan and a graph-state map (id -> {inGraph,
// comments, chapters}). Returns the actions to run plus a non-overlapping summary.
export function buildSyncPlan(diskVideos, graphById) {
  const actions = [];
  const aheadDetails = [];
  const counts = { inSync: 0, ahead: 0, unreadable: 0, needComments: 0, needDocGraph: 0 };

  for (const disk of diskVideos) {
    const graph = graphById.get(disk.id) || emptyGraphState();
    const { action, outcome, ahead } = classifyVideo(disk, graph);
    if (outcome === "repair") {
      if (action.comments) counts.needComments += 1;
      if (action.docGraph) counts.needDocGraph += 1;
      actions.push(action);
    } else if (outcome === "ahead") {
      counts.ahead += 1;
      aheadDetails.push(ahead);
    } else if (outcome === "unreadable") {
      counts.unreadable += 1;
    } else {
      counts.inSync += 1;
    }
  }

  return {
    actions,
    summary: {
      scanned: diskVideos.length,
      toRepair: actions.length,
      needComments: counts.needComments,
      needDocGraph: counts.needDocGraph,
      inSync: counts.inSync,
      ahead: counts.ahead,
      unreadable: counts.unreadable,
      aheadDetails: aheadDetails.slice(0, 50),
    },
  };
}

function spawnJson(args, timeoutMs = CHILD_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: PROJECT_DIR, env: process.env });
    let stdout = "", stderr = "", settled = false;
    const finish = (code, extraErr) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr: extraErr ? `${stderr}${stderr ? "\n" : ""}${extraErr}` : stderr });
    };
    const timer = setTimeout(() => {
      try { child.kill("SIGTERM"); } catch { /* already exited */ }
      finish(-2, `import timed out after ${timeoutMs}ms`);
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("error", (err) => finish(-1, err.message));
    child.on("close", (code) => finish(code));
  });
}

function parseImporterJson(stdout) {
  const trimmed = (stdout || "").trim();
  if (!trimmed) return null;
  try { return JSON.parse(trimmed); } catch { return null; }
}

// Default importer runner: re-uses the exact tested CLI importers as child processes,
// same invocation as the /api/add pipeline. Comments always pass --update (a no-op on a
// missing video, a refresh on an existing one); the document importer resets and rebuilds.
function makeDefaultExec() {
  return async (kind, disk) => {
    const args = kind === "comments"
      ? [COMMENTS_IMPORTER, disk.commentsPath, "--update"]
      : [DOCUMENT_IMPORTER, disk.docGraphPath];
    const { code, stdout, stderr } = await spawnJson(args);
    const parsed = parseImporterJson(stdout);
    if (code === 0 && parsed?.ok) {
      return { ok: true, action: parsed.action || "imported", summary: parsed.summary };
    }
    return { ok: false, error: (parsed?.error || stderr.trim() || `exit ${code}`).slice(0, 300) };
  };
}

// Reconcile the graph with disk. Read-only unless { write: true }. `exec` and
// `cypherRowsImpl` are injectable for tests.
export async function runNeo4jSync(config, {
  outDir = OUT_DIR,
  write = false,
  onPlan,
  onProgress,
  exec,
  cypherRowsImpl = cypherRows,
} = {}) {
  const diskVideos = scanDiskVideos(outDir);
  const diskById = new Map(diskVideos.map((video) => [video.id, video]));
  const ids = diskVideos.map((video) => video.id);

  const graphById = new Map();
  if (ids.length) {
    const rows = await cypherRowsImpl(config, SYNC_GRAPH_QUERY, { ids });
    for (const [id, inGraph, comments, chapters] of rows) {
      graphById.set(id, {
        inGraph: Boolean(inGraph),
        comments: Number(comments) || 0,
        chapters: Number(chapters) || 0,
      });
    }
  }

  const plan = buildSyncPlan(diskVideos, graphById);
  onPlan?.(plan.summary);
  if (!write) {
    return { dryRun: true, repaired: [], failures: [], actions: plan.actions, ...plan.summary };
  }

  const runImport = exec || makeDefaultExec();
  const repaired = [];
  const failures = [];
  for (const action of plan.actions) {
    const disk = diskById.get(action.videoId);
    const result = { videoId: action.videoId };
    onProgress?.({ videoId: action.videoId, status: "running", reasons: action.reasons });
    if (action.comments) {
      const outcome = await runImport("comments", disk);
      result.comments = outcome;
      if (!outcome.ok) failures.push({ videoId: action.videoId, kind: "comments", error: outcome.error });
    }
    if (action.docGraph) {
      const outcome = await runImport("docGraph", disk);
      result.docGraph = outcome;
      if (!outcome.ok) failures.push({ videoId: action.videoId, kind: "docGraph", error: outcome.error });
    }
    repaired.push(result);
    onProgress?.({ videoId: action.videoId, status: "done", result });
  }

  return { dryRun: false, repaired, failures, actions: plan.actions, ...plan.summary };
}

function printHelp() {
  console.log(`Usage:
  node scripts/neo4j-sync.mjs [options]

Reconcile the Neo4j graph with the extraction artifacts in output/. Re-imports any
video whose comments or document mindmap are missing from (or behind) the graph.

Options:
  --write             Apply the imports (default is a read-only preview of the plan)
  --url <url>         Neo4j HTTP URL (default ${DEFAULT_NEO4J_URL})
  --database <name>   Neo4j database (default ${DEFAULT_DATABASE})
  -h, --help          Show this help

Never deletes: a video whose graph copy holds more comments than the local file is
reported as "ahead" and left untouched.
`);
}

function requireValue(args, flag) {
  const value = args.shift();
  if (!value) throw new Error(`Missing value for ${flag}.`);
  return value;
}

function parseArgs(argv) {
  const args = [...argv];
  if (args.includes("--help") || args.includes("-h")) return { help: true };
  const parsed = {
    write: false,
    url: process.env.NEO4J_URL || DEFAULT_NEO4J_URL,
    database: process.env.NEO4J_DATABASE || DEFAULT_DATABASE,
  };
  while (args.length) {
    const arg = args.shift();
    if (arg === "--write") parsed.write = true;
    else if (arg === "--url") parsed.url = requireValue(args, arg);
    else if (arg === "--database") parsed.database = requireValue(args, arg);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return parsed;
}

function requireCredentials() {
  if (!process.env.NEO4J_USER || !process.env.NEO4J_PASSWORD) {
    throw new Error("Set NEO4J_USER and NEO4J_PASSWORD to reconcile the local graph.");
  }
}

async function main() {
  try {
    loadDotEnv(PROJECT_DIR);
    const args = parseArgs(process.argv.slice(2));
    if (args.help) { printHelp(); return; }
    requireCredentials();
    const config = resolveConfig(args);
    const result = await runNeo4jSync(config, { write: args.write });
    console.log(JSON.stringify({ ok: true, neo4jUrl: config.url, database: config.database, ...result }, null, 2));
    if (result.failures.length) process.exitCode = 1;
  } catch (error) {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
