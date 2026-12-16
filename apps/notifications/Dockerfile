# The notifications worker; build with the repository root as the context.
FROM docker.io/library/rust:1.98.1-slim-bookworm@sha256:ff521445a372125ed4f76e1453a1f8098f2d05332d1601d30db1c1f62757e730 AS build
# jemalloc builds with make.
RUN apt-get update \
 && apt-get install -y --no-install-recommends make \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY apps/backend apps/backend
COPY apps/notifications apps/notifications
COPY crates crates
COPY xtask xtask
COPY packages/calendar-ics/src/windows-zones.json packages/calendar-ics/src/windows-zones.json
COPY packages/calendar-core/src/crypto-policy.json packages/calendar-core/src/crypto-policy.json
ENV RUSTFLAGS="-C target-cpu=x86-64-v3"
RUN cargo build --release --locked -p solace-notifications \
 && cp target/release/solace-notifications /solace-notifications

FROM cgr.dev/chainguard/glibc-dynamic:latest@sha256:a6de5304f0918018c49bb04bc21f39e6ca8495b5dca2db3a4afe2ae85b466763
LABEL org.opencontainers.image.source="https://github.com/IIRoan/solace"
COPY --from=build /solace-notifications /usr/local/bin/solace-notifications
USER 10001:10001
ENTRYPOINT ["/usr/local/bin/solace-notifications"]
