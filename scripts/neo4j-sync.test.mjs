// Unit tests for the Neo4j sync/reconcile tool. buildSyncPlan is pure; runNeo4jSync is
// exercised with an injected graph reader (cypherRowsImpl) and importer (exec) against a
// temp output/ dir, so no live database or real child process is needed.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  scanDiskVideos,
  buildSyncPlan,
  runNeo4jSync,
} from "./neo4j-sync.mjs";

function disk(id, { comments = null, commentsPath = null, docGraphPath = null } = {}) {
  return { id, comments, commentsPath, docGraphPath };
}

function graphMap(entries) {
  return new Map(Object.entries(entries).map(([id, g]) => [id, {
    inGraph: g.inGraph ?? true, comments: g.comments ?? 0, chapters: g.chapters ?? 0,
  }]));
}

test("buildSyncPlan: video missing from graph is a full repair", () => {
  const videos = [disk("aaa", { comments: 13, commentsPath: "/x/aaa.comments.json", docGraphPath: "/x/aaa.document-graph.json" })];
  const plan = buildSyncPlan(videos, graphMap({ aaa: { inGraph: false } }));
  assert.equal(plan.actions.length, 1);
  assert.equal(plan.actions[0].comments, true);
  assert.equal(plan.actions[0].docGraph, true);
  assert.equal(plan.summary.toRepair, 1);
  assert.equal(plan.summary.needComments, 1);
  assert.equal(plan.summary.needDocGraph, 1);
});

test("buildSyncPlan: graph behind disk re-imports comments (the outage case)", () => {
  const videos = [disk("bbb", { comments: 13, commentsPath: "/x/bbb.comments.json", docGraphPath: "/x/bbb.document-graph.json" })];
  const plan = buildSyncPlan(videos, graphMap({ bbb: { inGraph: true, comments: 0, chapters: 0 } }));
  assert.equal(plan.actions.length, 1);
  assert.equal(plan.actions[0].comments, true);
  assert.equal(plan.actions[0].docGraph, true);
  assert.match(plan.actions[0].reasons.join(" "), /disk=13 > graph=0/);
});

test("buildSyncPlan: graph ahead of disk is reported, never actioned (no data loss)", () => {
  const videos = [disk("ccc", { comments: 633, commentsPath: "/x/ccc.comments.json" })];
  const plan = buildSyncPlan(videos, graphMap({ ccc: { inGraph: true, comments: 1155, chapters: 1 } }));
  assert.equal(plan.actions.length, 0);
  assert.equal(plan.summary.ahead, 1);
  assert.deepEqual(plan.summary.aheadDetails[0], { videoId: "ccc", disk: 633, graph: 1155 });
});

test("buildSyncPlan: fully-synced video needs nothing", () => {
  const videos = [disk("ddd", { comments: 5, commentsPath: "/x/ddd.comments.json", docGraphPath: "/x/ddd.document-graph.json" })];
  const plan = buildSyncPlan(videos, graphMap({ ddd: { inGraph: true, comments: 5, chapters: 3 } }));
  assert.equal(plan.actions.length, 0);
  assert.equal(plan.summary.inSync, 1);
});

test("buildSyncPlan: document graph present on disk but no chapters re-imports docGraph only", () => {
  const videos = [disk("eee", { comments: 5, commentsPath: "/x/eee.comments.json", docGraphPath: "/x/eee.document-graph.json" })];
  const plan = buildSyncPlan(videos, graphMap({ eee: { inGraph: true, comments: 5, chapters: 0 } }));
  assert.equal(plan.actions.length, 1);
  assert.equal(plan.actions[0].comments, false);
  assert.equal(plan.actions[0].docGraph, true);
  assert.equal(plan.summary.needDocGraph, 1);
  assert.equal(plan.summary.needComments, 0);
});

test("buildSyncPlan: unreadable comments file (in graph) is neither repair nor inSync", () => {
  const videos = [disk("fff", { comments: null, commentsPath: "/x/fff.comments.json" })];
  const plan = buildSyncPlan(videos, graphMap({ fff: { inGraph: true, comments: 4, chapters: 0 } }));
  assert.equal(plan.actions.length, 0);
  assert.equal(plan.summary.unreadable, 1);
});

test("buildSyncPlan: summary buckets are non-overlapping and cover every scanned video", () => {
  const videos = [
    disk("miss", { comments: 2, commentsPath: "/x/miss.comments.json" }),
    disk("sync", { comments: 2, commentsPath: "/x/sync.comments.json" }),
    disk("ahed", { comments: 1, commentsPath: "/x/ahed.comments.json" }),
  ];
  const plan = buildSyncPlan(videos, graphMap({
    miss: { inGraph: false },
    sync: { inGraph: true, comments: 2 },
    ahed: { inGraph: true, comments: 9 },
  }));
  const s = plan.summary;
  assert.equal(s.scanned, 3);
  assert.equal(s.toRepair + s.inSync + s.ahead + s.unreadable, s.scanned);
});

function tmpOutput() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yca-sync-"));
  const write = (name, obj) => fs.writeFileSync(path.join(dir, name), JSON.stringify(obj));
  return { dir, write };
}

test("runNeo4jSync: dry run reports the plan and never calls the importer", async () => {
  const { dir, write } = tmpOutput();
  write("v1.comments.json", { comments: [{ id: "c1" }, { id: "c2" }] });
  write("v1.document-graph.json", { video: { id: "v1" } });

  let execCalls = 0;
  const result = await runNeo4jSync({}, {
    outDir: dir,
    write: false,
    exec: async () => { execCalls += 1; return { ok: true }; },
    cypherRowsImpl: async () => [["v1", false, 0, 0]],
  });

  assert.equal(result.dryRun, true);
  assert.equal(execCalls, 0);
  assert.equal(result.toRepair, 1);
  assert.equal(result.actions[0].videoId, "v1");
});

test("runNeo4jSync: write imports missing videos and records results", async () => {
  const { dir, write } = tmpOutput();
  write("v1.comments.json", { comments: [{ id: "c1" }, { id: "c2" }] });
  write("v1.document-graph.json", { video: { id: "v1" } });
  write("v2.comments.json", { comments: [{ id: "c3" }] });

  const calls = [];
  const result = await runNeo4jSync({}, {
    outDir: dir,
    write: true,
    exec: async (kind, d) => { calls.push([kind, d.id]); return { ok: true, action: "imported" }; },
    cypherRowsImpl: async () => [
      ["v1", false, 0, 0],       // missing → import comments + docGraph
      ["v2", true, 1, 0],        // in sync (no docGraph on disk) → nothing
    ],
  });

  assert.equal(result.dryRun, false);
  assert.equal(result.toRepair, 1);
  assert.deepEqual(calls.sort(), [["comments", "v1"], ["docGraph", "v1"]]);
  assert.equal(result.failures.length, 0);
  assert.equal(result.repaired[0].comments.ok, true);
  assert.equal(result.repaired[0].docGraph.ok, true);
});

test("runNeo4jSync: an importer failure lands in failures without aborting the run", async () => {
  const { dir, write } = tmpOutput();
  write("v1.comments.json", { comments: [{ id: "c1" }] });
  write("v1.document-graph.json", { video: { id: "v1" } });

  const result = await runNeo4jSync({}, {
    outDir: dir,
    write: true,
    exec: async (kind) => (kind === "docGraph"
      ? { ok: false, error: "boom" }
      : { ok: true, action: "imported" }),
    cypherRowsImpl: async () => [["v1", false, 0, 0]],
  });

  assert.equal(result.failures.length, 1);
  assert.deepEqual(result.failures[0], { videoId: "v1", kind: "docGraph", error: "boom" });
  assert.equal(result.repaired[0].comments.ok, true);
});

test("scanDiskVideos: pairs comments + document-graph artifacts and counts comments", () => {
  const { dir, write } = tmpOutput();
  write("vid1.comments.json", { comments: [{ id: "a" }, { id: "b" }, { id: "c" }] });
  write("vid1.document-graph.json", { video: { id: "vid1" } });
  write("vid2.comments.json", { comments: [] });
  fs.writeFileSync(path.join(dir, "vid3.comments.json"), "{ not json");

  const scanned = scanDiskVideos(dir);
  const byId = Object.fromEntries(scanned.map((v) => [v.id, v]));
  assert.equal(byId.vid1.comments, 3);
  assert.ok(byId.vid1.docGraphPath);
  assert.equal(byId.vid2.comments, 0);
  assert.equal(byId.vid3.comments, null); // unreadable
});
