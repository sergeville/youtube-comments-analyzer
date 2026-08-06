# YouTube Comments Analyzer

YouTube Comments Analyzer is a local-first tool that extracts and classifies YouTube comments, builds transcript documents, optionally creates Ollama-powered mind maps, and imports structured comments and contextual relationships into Neo4j.

## How To Start

```bash
./start-yt.sh
```

Then open [http://127.0.0.1:4478](http://127.0.0.1:4478) (the script opens it for you).

`start-yt.sh` runs from any directory and does the whole startup for you: it checks
Node, `.env`, `yt-dlp`, `deno` and Ollama, brings the Neo4j container up and waits
until it answers, then serves the dashboard. If an instance is already healthy on
the port it says so and reuses it instead of fighting for the port; if something
else holds the port it names the process rather than killing it blindly.

| Command | What it does |
| --- | --- |
| `./start-yt.sh` | Start in the foreground and open the browser. `Ctrl-C` stops it. |
| `./start-yt.sh --bg` | Start detached; logs go to `logs/yca.log`, pid to `logs/yca.pid`. |
| `./start-yt.sh --status` | Report what is and isn't up. Starts nothing. |
| `./start-yt.sh --stop` | Stop the running dashboard. |
| `./start-yt.sh --restart` | Stop whatever holds the port, then start fresh. |
| `./start-yt.sh --port 4479` | Use another port. |
| `./start-yt.sh --no-open` | Don't open a browser. |
| `./start-yt.sh --no-neo4j` | Skip the Neo4j check (graph pages will fail). |
| `./start-yt.sh --help` | Full option list. |

`npm start` is the same thing. Failed checks that only break one feature (missing
`yt-dlp`, Ollama down) print as warnings and the dashboard still starts; a missing
`.env` or a Node older than 18 stops the run with the exact command to fix it.

First time on this machine? Work through [Installation Procedure](#installation-procedure)
below first — `start-yt.sh` will tell you what's missing, but it won't install it.

## What Is Included

- `scripts/youtube-comments-tool.mjs`: validates a YouTube URL, runs `yt-dlp`, normalizes comments, classifies them, and generates JSON plus HTML.
- `scripts/neo4j-import-youtube-comments.mjs`: imports a generated comments JSON file into Neo4j using the HTTP transaction API.
- `scripts/neo4j-verify-youtube-comments.mjs`: verifies Neo4j graph counts after import.
- `scripts/neo4j-sync.mjs`: reconciles the graph with `output/`, re-importing any video whose comments or mind map are missing from or behind Neo4j.
- `output/`: generated files. Only the small curated sample fixtures are intended to be tracked; new extraction output is ignored by default.

## Requirements

- Node.js 18 or newer.
- `yt-dlp` on your `PATH` for fresh YouTube extraction.
- Docker for the included local Neo4j database, or another Neo4j instance when using custom connection settings.
- Ollama is optional and is only needed for the AI-generated mind-map feature.

## Installation Procedure

### 1. Install Required Tools

On macOS with Homebrew:

```bash
brew install node yt-dlp
```

Install and start Docker Desktop. Confirm the required tools are available:

```bash
node --version
yt-dlp --version
docker --version
docker compose version
```

Ollama is optional. Install it only if you want to generate LLM-powered mind maps:

```bash
brew install ollama
ollama serve
ollama pull llama3.2:latest
```

The default mind-map model is `llama3.2:latest`. Change it with `YCA_OLLAMA_MODEL` if another local model is installed.

To use Gemma 4 instead:

```bash
ollama pull gemma4:latest
```

Add this setting to `.env` and restart `npm run serve`:

```text
YCA_OLLAMA_MODEL=gemma4:latest
```

The model setting affects only optional mind-map generation. Comment extraction, classification, transcript documents, and Neo4j relationships do not require Ollama.

### 2. Configure The Project

Clone the repository and enter the project directory:

```bash
git clone https://github.com/sergeville/youtube-comments-analyzer.git
cd youtube-comments-analyzer
```

Then install the local tooling and create the ignored Neo4j settings file:

```bash
npm install
cp .env.example .env
```

Edit `.env` and set `NEO4J_PASSWORD`. The same password is used by Docker Neo4j and by the import/verification scripts. The local defaults are:

```text
NEO4J_URL=http://localhost:7474
NEO4J_DATABASE=neo4j
NEO4J_USER=neo4j
NEO4J_PASSWORD=your-local-password
```

`.env` is gitignored. Never commit real credentials. Remote Neo4j URLs must use `https://`.

### 3. Validate The Installation

Run the local checks before starting the application:

```bash
npm run check
npm test
```

Start the included Neo4j database and confirm its health:

```bash
npm run neo4j:up
docker compose ps
```

Neo4j Browser will be available at [http://localhost:7474](http://localhost:7474). Verify the graph connection without importing data:

```bash
npm run dry-run:neo4j
```

### 4. Start The Dashboard

Start the local dashboard in a separate terminal:

```bash
./start-yt.sh
```

This is the same command as [How To Start](#how-to-start) above; it also runs step 3
for you, so a cold machine needs only this one command. `npm run serve` still works if
you want the bare server with no preflight and no Neo4j handling.

Open [http://127.0.0.1:4478](http://127.0.0.1:4478). Keep the dashboard terminal open while using the site, or use `./start-yt.sh --bg` to detach. The dashboard binds to loopback only.

The included sample data is available immediately. When Neo4j credentials are configured
and the graph is reachable, the dashboard also reads channel/video inventory from Neo4j.
That means the home page can show graph-only videos even when no local
`output/<videoId>.comments.json` report exists for them yet.

To stop the dashboard, press `Ctrl-C` (or `./start-yt.sh --stop` if you started it with `--bg`). Stop Neo4j when finished:

```bash
npm run neo4j:down
```

## Dashboard Data Sources

The dashboard deliberately merges two local data sources:

- `output/` files are the source for generated artifacts: comments JSON/HTML,
  transcript pages, documents, mind maps, and other report files.
- Neo4j is the source for graph inventory when available: channels,
  `(:YouTubeVideo)` nodes, `(:YouTubeChannel)-[:PUBLISHED]->(:YouTubeVideo)`
  links, import status, and comment counts already present in the graph.

Rows labeled or represented as graph-only are present in Neo4j but do not yet have
local generated report files. They can still link to YouTube and appear under their
channel, but comments reports, transcript/document links, and mind maps only appear
after the corresponding `output/` artifact exists.

If the dashboard shows fewer videos than expected, check both sources before changing
Docker:

```bash
npm run neo4j:verify
find output -maxdepth 1 -name '*.comments.json'
```

If videos exist under `output/` but are missing from Neo4j (for example after the
database was down during an import), reconcile them without re-downloading:

```bash
npm run neo4j:sync         # preview what would be re-imported
npm run neo4j:sync:write   # apply
```

A healthy Neo4j container usually does not need a rebuild. Rebuild/restart Docker only
for database infrastructure problems; restart `npm run serve` when changing dashboard
code or environment settings.

### 5. Extract And Build A Report

Paste a YouTube URL into the dashboard, or run the extraction command directly:

```bash
npm run extract -- "https://www.youtube.com/watch?v=neUqTZiFKq4"
```

Generated comments JSON and HTML are written to `output/`. Create a transcript-based document with:

```bash
npm run document -- "https://www.youtube.com/watch?v=neUqTZiFKq4"
```

The document uses YouTube captions and optional video frames. It does not require an LLM.

Generate the optional LLM-powered mind map from an existing comments file:

```bash
npm run mindmap -- output/neUqTZiFKq4.comments.json
```

This requires Ollama to be running and the configured model to be pulled.

## First-Run Troubleshooting

- **`yt-dlp: command not found`**: install it with `brew install yt-dlp`, then open a new terminal or verify that Homebrew is on your `PATH`.
- **Neo4j authentication fails after changing `.env`**: the Docker volume keeps the password from its first initialization. Do not delete the volume if it contains data. For a disposable local database only, use `docker compose down -v` and run `npm run neo4j:up` again.
- **Port `4478` is already in use**: run `./start-yt.sh --status` to see whether the holder is this dashboard or another process. Reuse it, take the port with `./start-yt.sh --restart`, or move aside with `./start-yt.sh --port 4479`.
- **Ollama is unreachable**: confirm `ollama serve` is running, then check that `OLLAMA_URL` and `YCA_OLLAMA_MODEL` point to the running local model.
- **A fresh extraction fails**: confirm the URL is a public YouTube video and that the machine has network access. Existing JSON can still regenerate reports with `--from-json` without downloading again.

## Output Data Policy

Generated reports can contain public YouTube handles, author IDs, URLs, and full comment text. New files under `output/` are gitignored by default so fresh extractions do not get staged accidentally. If a sample is useful for tests or documentation, curate it deliberately and force-add only that fixture.

## Open The HTML Report

Open this file in a browser:

```text
output/neUqTZiFKq4.comments.html
```

The report includes:

- comment cards with replies
- classification mindmap
- theme lanes
- Neo4j graph database panel with counts, Browser link, and copyable Cypher queries

## Refresh HTML From Existing JSON

Use this when the report design changes but comments do not need to be downloaded again:

```bash
node scripts/youtube-comments-tool.mjs --from-json output/neUqTZiFKq4.comments.json
```

## Validate Neo4j Import Without Writing

```bash
npm run dry-run:neo4j
```

Or specify any generated comments JSON:

```bash
npm run neo4j:import -- output/neUqTZiFKq4.comments.json --dry-run
```

## Start Local Neo4j

```bash
npm run neo4j:up
```

Neo4j Browser will be available at:

```text
http://localhost:7474
```

## Import Into Neo4j

```bash
npm run neo4j:import -- output/neUqTZiFKq4.comments.json
```

Optional settings:

```bash
NEO4J_URL=http://localhost:7474
NEO4J_DATABASE=neo4j
```

Local defaults are stored in `.env`.

## Verify Neo4j Counts

```bash
npm run neo4j:verify
```

To stop the local database:

```bash
npm run neo4j:down
```

## Sync Neo4j With Disk

Reconcile the graph with the extraction artifacts in `output/`. For every video that has
a `<id>.comments.json` and/or `<id>.document-graph.json`, this re-imports anything missing
from or behind Neo4j — useful after the database has been down while videos were still
being added, or after any partial import.

Preview what would change (read-only, touches nothing):

```bash
npm run neo4j:sync
```

Apply the imports:

```bash
npm run neo4j:sync:write
```

The dashboard exposes the same action as a **Sync Neo4j** button in the Videos header.

This never deletes. A video whose graph copy is *ahead* of disk (more comments in Neo4j
than in the local file) is reported as `ahead` and left untouched, so re-syncing cannot
lose data.

## Graph Model

```text
(:YouTubeVideo)-[:HAS_COMMENT]->(:YouTubeComment)
(:YouTubeAuthor)-[:WROTE]->(:YouTubeComment)
(:YouTubeComment)-[:REPLY_TO]->(:YouTubeComment)
(:YouTubeComment)-[:IN_CATEGORY]->(:CommentCategory)
(:YouTubeVideo)-[:USES_CLASSIFICATION_PROFILE]->(:ClassificationProfile)
```

## Neo4j Documentation

Deeper Neo4j docs live in [`docs/neo4j/`](docs/neo4j/):

- [`README.md`](docs/neo4j/README.md) — setup, env vars, how it works, Aura/remote
- [`data-model.md`](docs/neo4j/data-model.md) — nodes, relationships, constraints, indexes
- [`security.md`](docs/neo4j/security.md) — credentials, TLS rule, query safety, how to disable writes

Copy `.env.example` to `.env` and set `NEO4J_PASSWORD` before importing. `.env` is
gitignored — never commit real credentials. A non-localhost `NEO4J_URL` must be `https://`.

## Tests

```bash
npm run check   # syntax
npm test        # unit tests (no live database needed)
```

## Notes

This folder is intentionally standalone. It is not registered as a Synapse runtime service.

Project operating rules and local runtime ownership are documented in
[`AGENTS.md`](AGENTS.md), with machine-readable service and integration metadata in
[`project-manifest.json`](project-manifest.json). The standalone migration tracker is
[`docs/YCA_plan_steps.md`](docs/YCA_plan_steps.md).

Neo4j here holds the **YouTube comment domain only**. Synapse's project/task knowledge
graph and agent memory live in Postgres/Supabase (Archon), by design — see
`docs/neo4j/README.md`.
