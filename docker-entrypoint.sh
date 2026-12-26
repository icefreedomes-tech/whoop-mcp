#!/bin/sh
# Railway and Docker mount volumes owned by root, but the server runs as the
# unprivileged `node` user, so writing tokens.json into a fresh mount fails
# with EACCES. Take ownership and shut everybody else out while we still have
# root, then drop privileges so the server itself never runs as root.
set -e

# Pin HOME to the node user rather than inheriting root's /root: the token
# volume is mounted under /home/node, and os.homedir() in the server has to
# resolve to the same directory this script takes ownership of.
export HOME=/home/node
TOKEN_DIR="$HOME/.whoop-mcp"

# A JSON line as the server writes them: a hosting platform such as Railway
# shows a plain line on stderr as an error.
say() {
  printf '{"ts":"%s","level":"info","msg":"entrypoint: %s, tokens at %s"}\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$TOKEN_DIR" >&2
}

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$TOKEN_DIR"
  chown -R node:node "$TOKEN_DIR"
  chmod 700 "$TOKEN_DIR"
  say "dropping root, running as node"
  exec su-exec node "$@"
fi

say "already unprivileged (uid $(id -u))"
exec "$@"
