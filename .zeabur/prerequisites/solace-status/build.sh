#!/bin/sh
# Builds the status page: build.sh IMAGE [docker|podman]
set -eu
src=$(cd "$(dirname "$0")" && pwd)
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
git -C "$src/../../.." archive 6528a60735112ce3ca4e2515896228954ac2c5d1 apps/gatus | tar -x -C "$out" --strip-components=2
cp "$src/confirmation.sql" "$out/"
cd "$out"
GIT_CEILING_DIRECTORIES=$(dirname "$out") git apply -p2 "$src/runtime.patch"
cat >>Dockerfile <<'DOCKERFILE'
COPY entrypoint.sh status.html stalwart-discord-bridge.py confirmation.sql /config/
RUN chmod -R a+rX /config && install -d -o gatus -g gatus /run/gatus
ENV GATUS_CONFIG_PATH=/run/gatus/config.yaml
CMD ["/bin/sh", "/config/entrypoint.sh"]
LABEL org.opencontainers.image.source=https://github.com/IIRoan/solace
DOCKERFILE
"${2:-docker}" build -t "$1" .
