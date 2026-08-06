#!/usr/bin/env bash
#
# start-yt.sh — bring up the YouTube Comments Analyzer dashboard.
#
# Runs the preflight the dashboard silently depends on (Node, .env, Neo4j,
# yt-dlp, Ollama), reuses an instance that is already healthy instead of
# fighting it for the port, then serves http://127.0.0.1:4478.
#
#   ./start-yt.sh              start in the foreground, open the browser
#   ./start-yt.sh --bg         start detached, log to logs/yca.log
#   ./start-yt.sh --restart    kill whatever holds the port, start fresh
#   ./start-yt.sh --status     report what is (and isn't) up, change nothing
#   ./start-yt.sh --stop       stop the server
#
set -euo pipefail

REPO_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "$REPO_DIR"

LOG_DIR="$REPO_DIR/logs"
LOG_FILE="$LOG_DIR/yca.log"
PID_FILE="$LOG_DIR/yca.pid"

HOST="127.0.0.1"
NEO4J_HTTP="http://127.0.0.1:7474"
NEO4J_CONTAINER="youtube-comments-neo4j"
OLLAMA_URL_DEFAULT="http://127.0.0.1:11434"

# --- output ------------------------------------------------------------------

if [ -t 1 ]; then
  B=$'\033[1m'; DIM=$'\033[2m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'; RED=$'\033[31m'; R=$'\033[0m'
else
  B=""; DIM=""; GREEN=""; YELLOW=""; RED=""; R=""
fi

ok()   { printf '  %s✓%s %s\n' "$GREEN" "$R" "$1"; }
warn() { printf '  %s!%s %s\n' "$YELLOW" "$R" "$1"; WARNINGS=$((WARNINGS + 1)); }
bad()  { printf '  %s✗%s %s\n' "$RED" "$R" "$1"; }
info() { printf '  %s%s%s\n' "$DIM" "$1" "$R"; }
head_() { printf '\n%s%s%s\n' "$B" "$1" "$R"; }
die()  { printf '\n%s✗ %s%s\n' "$RED" "$1" "$R" >&2; exit 1; }

WARNINGS=0

# --- args --------------------------------------------------------------------

RESTART=false
BACKGROUND=false
OPEN_BROWSER=true
START_NEO4J=true
ACTION=start
PORT_OVERRIDE=""

usage() {
  sed -n '3,13p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  cat <<'EOF'

Options:
  -f, --restart, --force   Stop whatever holds the port, then start fresh
      --bg, --detach       Run detached; logs to logs/yca.log
      --stop               Stop the running server and exit
      --status             Print status only; start nothing
      --no-open            Don't open a browser
      --no-neo4j           Skip the Neo4j container check (graph pages will fail)
      --port N             Override the port (default: SERVER_PORT/PORT from .env, else 4478)
  -h, --help               This text
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    -f|--restart|--force) RESTART=true ;;
    --bg|--detach)        BACKGROUND=true ;;
    --stop)               ACTION=stop ;;
    --status)             ACTION=status ;;
    --no-open)            OPEN_BROWSER=false ;;
    --no-neo4j)           START_NEO4J=false ;;
    --port)               PORT_OVERRIDE="${2:-}"; shift ;;
    --port=*)             PORT_OVERRIDE="${1#*=}" ;;
    -h|--help)            usage; exit 0 ;;
    *) printf '%sUnknown option: %s%s\n\n' "$RED" "$1" "$R" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

# --- .env --------------------------------------------------------------------

# Read one key out of .env without sourcing it — the file holds passwords and
# cookie paths that must not become shell words.
env_value() {
  [ -f "$REPO_DIR/.env" ] || return 0
  sed -n "s/^[[:space:]]*$1[[:space:]]*=[[:space:]]*//p" "$REPO_DIR/.env" \
    | tail -n 1 | sed -e 's/[[:space:]]*$//' -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/" || true
}

open_browser() {
  if [ "$OPEN_BROWSER" = true ] && command -v open >/dev/null 2>&1; then
    open "$URL" || true
  fi
}

warning_summary() {
  if [ "$WARNINGS" -gt 0 ]; then
    printf '\n  %s%s warning(s) above.%s\n' "$YELLOW" "$WARNINGS" "$R"
  fi
}

if [ -n "$PORT_OVERRIDE" ]; then
  PORT="$PORT_OVERRIDE"
else
  PORT="${SERVER_PORT:-${PORT:-}}"
  [ -n "$PORT" ] || PORT="$(env_value SERVER_PORT)"
  [ -n "$PORT" ] || PORT="$(env_value PORT)"
  [ -n "$PORT" ] || PORT=4478
fi
case "$PORT" in ''|*[!0-9]*) die "Invalid port: $PORT" ;; esac

URL="http://$HOST:$PORT"

# --- probes ------------------------------------------------------------------

# `|| true` matters: pipefail turns "lsof found nothing" into a failed pipeline,
# which under set -e would kill the script instead of meaning "port is free".
port_pid() { lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null | head -n 1 || true; }
port_owner() { ps -o comm= -p "$1" 2>/dev/null | sed 's#.*/##' || true; }

# 0 = an actual YCA dashboard answered /health on this port.
yca_healthy() { curl -fsS --max-time 3 "$URL/health" 2>/dev/null | grep -q '"ok":true'; }

neo4j_up() { curl -fsS --max-time 3 "$NEO4J_HTTP" >/dev/null 2>&1; }

docker_cli() {
  if docker compose version >/dev/null 2>&1; then echo "docker compose"
  elif command -v docker-compose >/dev/null 2>&1; then echo "docker-compose"
  else echo ""; fi
}

stop_server() {
  local pid="" src=""
  if [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
    pid="$(cat "$PID_FILE")"; src="logs/yca.pid"
  else
    pid="$(port_pid)"; src="port $PORT"
  fi
  [ -n "$pid" ] || { info "Nothing listening on port $PORT."; rm -f "$PID_FILE"; return 0; }

  printf '  Stopping pid %s (%s)...' "$pid" "$src"
  kill "$pid" 2>/dev/null || true
  for _ in $(seq 1 20); do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.25
  done
  if kill -0 "$pid" 2>/dev/null; then
    kill -9 "$pid" 2>/dev/null || true
    printf ' forced.\n'
  else
    printf ' stopped.\n'
  fi
  rm -f "$PID_FILE"
}

# --- --stop ------------------------------------------------------------------

if [ "$ACTION" = stop ]; then
  head_ "Stopping YouTube Comments Analyzer"
  stop_server
  exit 0
fi

# --- preflight ---------------------------------------------------------------

head_ "Preflight"

NODE_MAJOR="$(node -v 2>/dev/null | sed 's/^v\([0-9]*\).*/\1/')"
[ -n "$NODE_MAJOR" ] || die "node is not on PATH. Install Node 18+ (brew install node)."
[ "$NODE_MAJOR" -ge 18 ] || die "Node $(node -v) is too old; the analyzer needs >= 18."
ok "node $(node -v)"

if [ ! -f "$REPO_DIR/.env" ]; then
  bad ".env is missing"
  die "Create it first:  cp .env.example .env  then set NEO4J_PASSWORD."
fi
NEO4J_PASSWORD_VALUE="$(env_value NEO4J_PASSWORD)"
if [ -z "$NEO4J_PASSWORD_VALUE" ]; then
  bad ".env has no NEO4J_PASSWORD"
  die "Set NEO4J_PASSWORD in .env — Neo4j will not start without it."
elif [ "$NEO4J_PASSWORD_VALUE" = "change-me" ]; then
  warn ".env still has the placeholder NEO4J_PASSWORD (change-me)"
else
  ok ".env present, NEO4J_PASSWORD set"
fi

# Optional tooling. None of these block the dashboard from booting; each one
# breaks a specific feature, so name the feature rather than just the binary.
if command -v yt-dlp >/dev/null 2>&1; then
  ok "yt-dlp $(yt-dlp --version 2>/dev/null)"
else
  warn "yt-dlp not on PATH — comment/transcript extraction will fail (brew install yt-dlp)"
fi
command -v deno >/dev/null 2>&1 \
  && ok "deno (yt-dlp JS runtime)" \
  || warn "deno not on PATH — yt-dlp may get bot-gated by YouTube (brew install deno)"

OLLAMA_URL_EFF="${OLLAMA_URL:-$(env_value OLLAMA_URL)}"
[ -n "$OLLAMA_URL_EFF" ] || OLLAMA_URL_EFF="$OLLAMA_URL_DEFAULT"
if curl -fsS --max-time 2 "$OLLAMA_URL_EFF/api/tags" >/dev/null 2>&1; then
  MODEL="$(env_value YCA_OLLAMA_MODEL)"; [ -n "$MODEL" ] || MODEL="gemma4:latest"
  if curl -fsS --max-time 3 "$OLLAMA_URL_EFF/api/tags" 2>/dev/null | grep -q "\"${MODEL%%:*}"; then
    ok "ollama up, $MODEL available"
  else
    warn "ollama up but $MODEL not pulled — graph ask/concepts will fail (ollama pull $MODEL)"
  fi
else
  warn "ollama not reachable at $OLLAMA_URL_EFF — graph ask/concepts will fail"
fi

# --- neo4j -------------------------------------------------------------------

head_ "Neo4j"

if [ "$START_NEO4J" = false ]; then
  info "Skipped (--no-neo4j). Graph pages will error until it's up."
elif neo4j_up; then
  ok "already up on $NEO4J_HTTP"
elif [ "$ACTION" = status ]; then
  bad "not reachable on $NEO4J_HTTP"
else
  COMPOSE="$(docker_cli)"
  if [ -z "$COMPOSE" ]; then
    warn "docker compose not found — start Neo4j yourself, or run with --no-neo4j"
  elif ! docker info >/dev/null 2>&1; then
    warn "Docker daemon isn't running — start Docker Desktop, then re-run"
  else
    info "Starting container $NEO4J_CONTAINER..."
    if ! $COMPOSE up -d >/dev/null 2>&1; then
      warn "$COMPOSE up -d failed — run it directly to see why"
    else
      printf '  Waiting for Neo4j'
      for _ in $(seq 1 60); do
        if neo4j_up; then break; fi
        printf '.'
        sleep 1
      done
      printf '\n'
      if neo4j_up; then
        ok "up on $NEO4J_HTTP"
      else
        warn "still not answering after 60s — check: docker logs $NEO4J_CONTAINER"
      fi
    fi
  fi
fi

# --- port --------------------------------------------------------------------

head_ "Dashboard"

EXISTING_PID="$(port_pid)"

if [ "$ACTION" = status ]; then
  if yca_healthy; then
    ok "running and healthy at $URL (pid ${EXISTING_PID:-?})"
  elif [ -n "$EXISTING_PID" ]; then
    bad "port $PORT held by pid $EXISTING_PID ($(port_owner "$EXISTING_PID")) — not answering /health"
  else
    info "not running"
  fi
  printf '\n'
  exit 0
fi

if [ -n "$EXISTING_PID" ]; then
  if [ "$RESTART" = true ]; then
    stop_server
    EXISTING_PID=""
  elif yca_healthy; then
    ok "already running at $URL (pid $EXISTING_PID)"
    open_browser
    info "Use --restart to replace it, --stop to shut it down."
    printf '\n'
    exit 0
  else
    bad "port $PORT is held by pid $EXISTING_PID ($(port_owner "$EXISTING_PID")), and it is not the dashboard"
    die "Free the port, pick another with --port N, or force with --restart."
  fi
fi

# --- start -------------------------------------------------------------------

mkdir -p "$LOG_DIR"
export SERVER_PORT="$PORT"

if [ "$BACKGROUND" = true ]; then
  nohup node "$REPO_DIR/scripts/server.mjs" >>"$LOG_FILE" 2>&1 &
  SERVER_PID=$!
  echo "$SERVER_PID" >"$PID_FILE"

  printf '  Starting'
  for _ in $(seq 1 40); do
    if yca_healthy; then break; fi
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then
      printf '\n'
      bad "server exited immediately — last lines of logs/yca.log:"
      tail -n 15 "$LOG_FILE" | sed 's/^/    /'
      rm -f "$PID_FILE"
      exit 1
    fi
    printf '.'
    sleep 0.5
  done
  printf '\n'

  if yca_healthy; then
    ok "running at $URL (pid $SERVER_PID)"
    info "Logs: logs/yca.log   Stop: ./start-yt.sh --stop"
    open_browser
  else
    warn "started (pid $SERVER_PID) but /health hasn't answered yet — check logs/yca.log"
  fi

  warning_summary
  printf '\n'
  exit 0
fi

# Foreground: open the browser from a helper once /health answers, then hand the
# terminal to the server so Ctrl-C stops it directly.
if [ "$OPEN_BROWSER" = true ] && command -v open >/dev/null 2>&1; then
  (
    for _ in $(seq 1 40); do
      if yca_healthy; then open "$URL" || true; exit 0; fi
      sleep 0.5
    done
  ) &
fi

warning_summary
printf '\n  Serving %s%s%s — Ctrl-C to stop.\n\n' "$B" "$URL" "$R"

exec node "$REPO_DIR/scripts/server.mjs"
