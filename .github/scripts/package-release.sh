#!/bin/sh
# Package exactly the public committed source and the compiled server.
set -eu
out=$1
test -f dist/index.js
test -f package-lock.json
git diff --exit-code
git diff --cached --exit-code

# A fresh output directory prevents old artifacts from entering this release.
mkdir "$out"
mkdir "$out/stage"
git -c core.autocrlf=false -c core.eol=lf archive --format=tar --prefix=whoop-mcp/ -o "$out/source.tar" HEAD
tar -xf "$out/source.tar" -C "$out/stage"
cp -R dist "$out/stage/whoop-mcp/dist"
tar -czf "$out/whoop-mcp-release.tar.gz" -C "$out/stage" whoop-mcp
