# The installer uses the official binary as the version reference for our patched release.
FROM stalwartlabs/stalwart:v1.3.2@sha256:387e8b7a1ff8b51356c67b7f9df2e4832d6f9015ed17237324a5d0207619028a AS installer
USER root
COPY scripts/install-stalwart.sh /tmp/install-stalwart.sh
# No file capabilities: the pods drop every capability and forbid privilege escalation, so the kernel would refuse to exec it.
RUN sh /tmp/install-stalwart.sh
# Keep the eight jemalloc arenas independent of the host CPU count.
RUN mkdir -p /runtime/etc/stalwart /runtime/var/lib/stalwart /runtime/var/log/stalwart \
    && chown 10001:10001 /runtime/etc/stalwart /runtime/var/lib/stalwart /runtime/var/log/stalwart \
    && ln -s 'background_thread:true,narenas:8' /runtime/etc/malloc.conf

FROM cgr.dev/chainguard/rust:latest-dev@sha256:8cf1eaaf47b69b860f7497252b0446551375cdb850d3dd8b75708a10af457081 AS probe
WORKDIR /work
COPY --chmod=644 scripts/healthcheck.rs .
RUN rustc --edition=2024 -Dwarnings -O -C strip=symbols healthcheck.rs -o stalwart-healthcheck

FROM cgr.dev/chainguard/glibc-dynamic:latest@sha256:a6de5304f0918018c49bb04bc21f39e6ca8495b5dca2db3a4afe2ae85b466763
COPY --from=installer /runtime/ /
COPY --from=installer /usr/local/bin/stalwart /usr/local/bin/stalwart
COPY --from=probe /work/stalwart-healthcheck /usr/local/bin/stalwart-healthcheck
USER 10001:10001
WORKDIR /var/lib/stalwart
RUN ["/usr/local/bin/stalwart", "--version"]
VOLUME ["/etc/stalwart", "/var/lib/stalwart"]
EXPOSE 25 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD ["/usr/local/bin/stalwart-healthcheck"]
ENTRYPOINT ["/usr/local/bin/stalwart"]
