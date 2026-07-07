#!/usr/bin/env bash
set -euo pipefail

MODE="${1:-local}"

case "$MODE" in
  local)
    npm install
    npm run init-db
    npm start
    ;;
  background)
    npm install
    npm run init-db
    npm start > app.log 2>&1 &
    echo "应用已启动，PID: $!"
    echo "日志: app.log"
    ;;
  docker)
    docker build -t server-monitor .
    docker run --rm -p "${HOST_PORT:-3000}:3000" -v "$PWD/db:/app/db" server-monitor
    ;;
  docker-compose|compose)
    docker compose up --build
    ;;
  *)
    echo "Usage: ./deploy.sh [local|background|docker|docker-compose]" >&2
    exit 1
    ;;
esac
