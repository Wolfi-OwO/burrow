#!/usr/bin/env bash
# Forced command for the Burrow persistent-staging key (installed as /opt/burrow-staging-live/deploy.sh):
#   command="/opt/burrow-staging-live/deploy.sh",restrict ssh-ed25519 AAAA...
# Contract: `deploy api=<web-12hex> version=<label> revision=<sha>`. Pulls that API image, recreates the staging app
# (database and uploads persist), waits for readiness and smoke-tests it. Never touches the production stack.
set -euo pipefail
cd /opt/burrow-staging-live
CMD="${SSH_ORIGINAL_COMMAND:-${*:-}}"

# `stop` frees the RAM once production runs the release; `start` brings the same build back. Data volumes stay.
case "$CMD" in
    stop|start)
        ids=$(docker ps -a -q --filter "label=com.docker.compose.project=burrow-staging-live")
        [ -n "$ids" ] && docker "$CMD" $ids >/dev/null
        echo "STAGING ${CMD^^} OK"
        exit 0 ;;
esac
[[ "$CMD" == deploy\ * ]] || { echo "refusing: '${CMD}' is not a deploy command" >&2; exit 64; }
API="" VERSION="" REVISION=""
for part in ${CMD#deploy }; do
    case "$part" in
        api=*) API="${part#api=}" ;;
        version=*) VERSION="${part#version=}" ;;
        revision=*) REVISION="${part#revision=}" ;;
        *) echo "refusing: unknown field '${part%%=*}'" >&2; exit 64 ;;
    esac
done
[[ "$API" =~ ^web-[0-9a-f]{12}$ && "$VERSION" =~ ^main-[0-9a-f]{7}$ && "$REVISION" =~ ^[0-9a-f]{7,40}$ ]] \
    || { echo "refusing: bad api/version/revision" >&2; exit 64; }

# Same lock production uses: two stacks pulling images at once collide in containerd.
exec 7>/run/lock/vps-deploy.lock
flock -w 1200 7 || { echo "another deploy held the VPS lock for 20 minutes" >&2; exit 1; }

set -a; . ./.env; set +a
export API_TAG="$API" VERSION REVISION
P=(docker compose -p burrow-staging-live -f docker-compose.yml)
for attempt in 1 2 3 4 5; do "${P[@]}" pull staging-app && break; echo "pull failed (${attempt}/5)" >&2; sleep $((attempt * 8)); done
"${P[@]}" up -d --force-recreate staging-app

probe() { "${P[@]}" exec -T staging-app node -e "$1"; }
ok=0
for _ in $(seq 1 60); do
    if probe "fetch('http://127.0.0.1:8080/readyz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null; then ok=$((ok + 1)); [ "$ok" -ge 3 ] && break; else ok=0; fi
    sleep 2
done
[ "$ok" -ge 3 ] || { echo "staging: ${VERSION} never became ready" >&2; "${P[@]}" logs --tail 60 staging-app >&2; exit 1; }

probe "
const b='http://127.0.0.1:8080', bad=[];
const get=async p=>{const r=await fetch(b+p);return {r,t:await r.text()}};
(async()=>{
  let x=await get('/'); if(x.r.status!==200||!x.t.includes('id=\"root\"')) bad.push('/ is not the app shell');
  x=await get('/api/info'); if(x.r.status!==200||!x.t.includes('\"version\":\"${VERSION}\"')) bad.push('/api/info does not report ${VERSION}: '+x.t.slice(0,90));
  x=await get('/api/files'); if(![401,403].includes(x.r.status)) bad.push('/api/files answered '+x.r.status+' to an anonymous caller');
  if(bad.length){console.error('SMOKE FAILED\n'+bad.join('\n'));process.exit(1)}
  console.log('smoke ok');
})().catch(e=>{console.error(e);process.exit(1)});
"
echo "STAGING OK ${VERSION} (api ${API})"
