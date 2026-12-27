#!/bin/sh
# Starts an image of the server with invented tokens, waits for its own health check, looks
# at who it runs as and stops it. It asks nothing of WHOOP and needs no secret.
set -eu
image=$1
name="whoop-mcp-check-$$"
trap 'docker rm --force --volumes "$name" > /dev/null 2>&1 || true' EXIT

fail() {
  echo "$1" >&2
  docker logs "$name" >&2
  exit 1
}

tokens='{"access_token":"invented","refresh_token":"invented","expires_at":4102444800000,"token_type":"bearer","scope":"offline"}'
docker create --name "$name" --volume /home/node/.whoop-mcp \
  --env MCP_AUTH_TOKEN=an-invented-token-of-32-characters \
  --env WHOOP_CLIENT_ID=invented --env WHOOP_CLIENT_SECRET=invented "$image" > /dev/null
folder=$(mktemp -d ./check-image.XXXXXX)
printf '%s' "$tokens" > "$folder/tokens.json"
docker cp "$folder/tokens.json" "$name:/home/node/.whoop-mcp/tokens.json"
rm -r "$folder"
docker start "$name" > /dev/null

for _ in $(seq 45); do
  state=$(docker inspect --format '{{.State.Status}} {{with .State.Health}}{{.Status}}{{end}}' "$name")
  case $state in "running healthy" | exited*) break ;; esac
  sleep 2
done
[ "$state" = "running healthy" ] || fail "The server did not become healthy: $state"

owner=$(docker exec "$name" sh -c 'ps -o user,args | grep "[n]ode dist/index.js" | grep -v tini | cut -d" " -f1')
[ "$owner" = "node" ] || fail "The server runs as: $owner"

docker stop --time 20 "$name" > /dev/null
code=$(docker inspect --format '{{.State.ExitCode}}' "$name")
[ "$code" = "0" ] || fail "The server ended with code $code"
echo "The image starts, is healthy, runs as node and stops cleanly."
