#!/bin/sh
set -eu

upstream_version="$(/usr/local/bin/stalwart --version)"
stalwart_download="$(mktemp)"
trap 'rm -f "$stalwart_download"' EXIT

curl -fsSL --retry 3 --max-time 180 \
    -o "$stalwart_download" \
    https://github.com/IIRoan/solace/releases/download/stalwart-v1.3.0-solace.1/stalwart-x86_64-linux-gnu
printf '9dade422452638dc92d3d4b565f88bf902ba56076299718115da5bfe7278c012  %s\n' "$stalwart_download" | sha256sum -c -
install -m755 "$stalwart_download" /usr/local/bin/stalwart
test "$(/usr/local/bin/stalwart --version)" = "$upstream_version"
