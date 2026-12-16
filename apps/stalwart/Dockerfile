FROM stalwartlabs/stalwart:v1.3.0@sha256:cacbe5805cbf152002b1824421062b068e3940f5a55f329545f6caf078190f65

ARG STALWART_CLI_VERSION=2.0.1
ARG BUILD_TIMESTAMP=2026-12-16-v1.3.0

USER root

COPY scripts/install-stalwart.sh /tmp/install-stalwart.sh
# No file capabilities: the pods drop every capability and forbid privilege escalation, so the kernel would refuse to exec it.
RUN sh /tmp/install-stalwart.sh && rm /tmp/install-stalwart.sh

RUN apt-get -o Acquire::Retries=0 update \
    && apt-get -o Acquire::Retries=0 upgrade -yq \
    && apt-get install -yq --no-install-recommends curl xz-utils \
    && for package in passwd login.defs; do \
        dpkg --compare-versions "$(dpkg-query -W -f='${Version}' "$package")" ge '1:4.17.5-0+deb13u1' || exit 1; \
    done \
    && curl -fsSL "https://github.com/stalwartlabs/cli/releases/download/v${STALWART_CLI_VERSION}/stalwart-cli-x86_64-unknown-linux-gnu.tar.xz" \
        | tar xJ -C /tmp \
    && mv /tmp/stalwart-cli-x86_64-unknown-linux-gnu/stalwart-cli /usr/local/bin/stalwart-cli \
    && rm -rf /tmp/stalwart-cli-x86_64-unknown-linux-gnu \
    && chmod 755 /usr/local/bin/stalwart-cli \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /var/log/stalwart /etc/stalwart

COPY --chmod=755 scripts/healthcheck.sh /usr/local/bin/stalwart-healthcheck
RUN chown -R stalwart:stalwart /var/log/stalwart /etc/stalwart

# Eight jemalloc arenas match the CPU quota, not the 48 host CPUs.
RUN ln -sfn 'background_thread:true,narenas:8' /etc/malloc.conf

USER stalwart

EXPOSE 25 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD ["/usr/local/bin/stalwart-healthcheck"]

ENTRYPOINT ["/usr/local/bin/stalwart"]
