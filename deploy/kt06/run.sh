#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."

compose() { docker compose -f deploy/kt06/compose.yaml "$@"; }

case "${1:-}" in
  up)
    compose up -d --wait --build
    compose exec -T mongo1 mongosh --quiet /init-kt06.js
    ;;
  benchmark|transaction)
    compose exec -T demo node "/app/scenarios/$1.js"
    ;;
  replica)
    shift
    compose exec -T demo node /app/scenarios/failover.js "$@"
    ;;
  down)
    compose down
    ;;
  *)
    echo "Использование: $0 up|benchmark|transaction|replica|down" >&2
    exit 2
    ;;
esac
