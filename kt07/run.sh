#!/bin/bash
set -eu
cd "$(dirname "$0")"
KT07_PROJECT="${KT07_PROJECT:-transport-kt0708-shards}"
dc(){ docker compose -p "$KT07_PROJECT" "$@"; }
ready(){
 for i in {1..60}; do
   if dc exec -T "$1" mongosh --quiet --eval "$2" >/dev/null 2>&1; then return; fi
   sleep 1
 done
 dc logs --tail=10 "$1"; exit 1
}
dc up -d cfg east west
for s in cfg east west; do
 ready "$s" "if(!db.hello().setName) rs.initiate({_id:'$s',members:[{_id:0,host:'$s:27017'}]}); if(!db.hello().isWritablePrimary) quit(1)"
done
dc up -d router
ready router 'db.hello()'
dc exec -T router mongosh --quiet --file /lab/experiment.js
