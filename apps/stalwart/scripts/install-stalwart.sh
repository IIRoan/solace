#!/bin/sh
set -eu

upstream_version="$(/usr/local/bin/stalwart --version)"
stalwart_download="$(mktemp)"
trap 'rm -f "$stalwart_download"' EXIT

curl -fsSL --retry 3 --max-time 180 \
    -o "$stalwart_download" \
    https://github.com/IIRoan/solace/releases/download/stalwart-v1.3.0-solace.2/stalwart-x86_64-linux-gnu
printf 'df2bb592a138a1128b35799d176dd9c4a3870dc3025f66382b12a0c6ebd91ed3  %s\n' "$stalwart_download" | sha256sum -c -
install -m755 "$stalwart_download" /usr/local/bin/stalwart
test "$(/usr/local/bin/stalwart --version)" = "$upstream_version"
