#!/bin/bash
set -eu
cd "$(dirname "$0")"
KT07_PROJECT="${KT07_PROJECT:-transport-kt0708-shards}"
docker compose -f compose.yaml -p "$KT07_PROJECT" exec -T router mongosh --quiet --file /lab/verify_routing.js
