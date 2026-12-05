#!/bin/sh
# iii keeps each worker's output in a file; repeat the app's on the container output, where logs are read.
logs=.iii/compose/default/logs
mkdir -p "$logs"
: >"$logs/app.log"
tail -n 0 -F "$logs/app.log" &
exec iii compose --up --frozen --file worker-compose.yaml
