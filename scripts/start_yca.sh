#!/bin/bash

PORT=4478
FORCE_RESTART=false

# Check if "restart" or "force" is provided as an argument
for arg in "$@"; do
  if [[ "$arg" == "--restart" ]] || [[ "$arg" == "-f" ]] || [[ "$arg" == "--force" ]]; then
    FORCE_RESTART=true
  fi
done

# Check if port $PORT is occupied
IF_OCCUPIED=$(lsof -Pi :$PORT -sTCP:LISTEN -t)

if [ -n "$IF_OCCUPIED" ]; then
  PID=$IF_OCCUPIED
  if [ "$FORCE_RESTART" = true ]; then
    echo "Port $PORT is occupied. Restarting application..."
    kill -9 $PID
    sleep 1
  else
    echo "YCA is already running on port $PORT."
    exit 0
  fi
fi

echo "Starting YouTube Comments Analyzer..."
npm run serve
