#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
cargo tree --locked --target x86_64-unknown-linux-gnu -p solace-server -p solace-notifications --edges normal --prefix none --format '{p}|{l}'
