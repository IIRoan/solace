#!/bin/sh
set -eu

upstream_version="$(/usr/local/bin/stalwart --version)"
stalwart_download="$(mktemp)"
trap 'rm -f "$stalwart_download"' EXIT

curl -fsSL --retry 3 --max-time 180 \
    -o "$stalwart_download" \
    https://github.com/IIRoan/solace/releases/download/stalwart-v1.3.2-solace.1/stalwart-x86_64-linux-gnu
printf '135bcd9a334a8d3ac60595a41a7faaa98cee39f04b5fc6cb9e10bb68cc4a3202  %s\n' "$stalwart_download" | sha256sum -c -
install -m755 "$stalwart_download" /usr/local/bin/stalwart
test "$(/usr/local/bin/stalwart --version)" = "$upstream_version"
