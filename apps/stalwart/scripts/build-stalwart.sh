#!/bin/sh
set -eu

STALWART_COMMIT=0457bd74453630e61a9ade49e5587e3aa889119c

git init /src
cd /src
git remote add origin https://github.com/stalwartlabs/stalwart.git
git fetch --depth 1 origin "$STALWART_COMMIT"
git checkout --detach FETCH_HEAD
git apply --check /build/stalwart-subject-search.patch /build/stalwart-local-dmarc.patch
git apply /build/stalwart-subject-search.patch /build/stalwart-local-dmarc.patch
# Avoid the SLP-vectorizer blow-up during fat LTO with Rust 1.99.1.
cargo rustc --locked --release -p stalwart --bin stalwart --no-default-features \
    --features 'sqlite postgres mysql rocks s3 redis keep azure nats enterprise' -- -Cno-vectorize-slp
install -Dm755 target/release/stalwart /output/stalwart
