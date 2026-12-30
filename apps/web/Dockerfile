FROM docker.io/library/rust:1.98.1-slim-bookworm@sha256:ff521445a372125ed4f76e1453a1f8098f2d05332d1601d30db1c1f62757e730 AS notices
WORKDIR /source
COPY Cargo.toml Cargo.lock ./
COPY apps/backend apps/backend
COPY apps/notifications apps/notifications
COPY crates crates
COPY xtask xtask
COPY scripts/licenses/server.sh scripts/licenses/
RUN sh scripts/licenses/server.sh > /server-tree

FROM docker.io/oven/bun:1.4.5-distroless@sha256:3a210956422ad81cf7532e1fc1f2eb9275d6ef4c2337a9d25d530f798e80726a AS bun

FROM cgr.dev/chainguard/node:latest@sha256:d33f3c8d96a230358551e4fe707ea41aad4869cee6d139315e888daa455cda05 AS build
USER 0
COPY --from=bun /usr/local/bin/bun /usr/bin/bun
WORKDIR /source
COPY package.json bun.lock bunfig.toml ./
COPY patches/ patches/
COPY apps/native-calendar/package.json apps/native-calendar/
COPY apps/native-mail/package.json apps/native-mail/
COPY apps/web/package.json apps/web/
COPY packages/api-contracts/package.json packages/api-contracts/
COPY packages/calendar-client/package.json packages/calendar-client/
COPY packages/calendar-core/package.json packages/calendar-core/
COPY packages/calendar-ics/package.json packages/calendar-ics/
COPY packages/design-tokens/package.json packages/design-tokens/
COPY packages/e2ee/package.json packages/e2ee/
COPY packages/eslint-config/package.json packages/eslint-config/
COPY packages/logger/package.json packages/logger/
COPY packages/mail-editor/package.json packages/mail-editor/
COPY packages/mail-reader/package.json packages/mail-reader/
COPY packages/native-core/package.json packages/native-core/
COPY packages/runtime/package.json packages/runtime/
COPY packages/typescript-config/package.json packages/typescript-config/
COPY packages/ui/package.json packages/ui/
RUN bun install --frozen-lockfile
COPY . .
COPY --from=notices /server-tree /server-tree
ENV SOLACE_SERVER_TREE=/server-tree
ENV NEXT_TELEMETRY_DISABLED=1 SOLACE_SELF_HOSTED=1
WORKDIR /source/apps/web
RUN bun run build

ADD --checksum=sha256:7169edc0409323a16640413a9130252e14f464267d118ca6ac2b89c53dcf1c2e https://github.com/nextrs-sh/nextrs/releases/download/v0.1.0-rc.6/nextrs-v0.1.0-rc.6-linux-x86_64.tar.gz /tmp/nextrs.tar.gz
RUN mkdir -p /usr/local/bin && tar -xzf /tmp/nextrs.tar.gz -C /usr/local/bin --strip-components=1 nextrs-v0.1.0-rc.6-linux-x86_64/nextrs && rm /tmp/nextrs.tar.gz
WORKDIR /source/apps/web/.next/standalone/apps/web
RUN mkdir -p node_modules && ln -sf ../../../node_modules/next node_modules/next

FROM cgr.dev/chainguard/glibc-dynamic:latest@sha256:a6de5304f0918018c49bb04bc21f39e6ca8495b5dca2db3a4afe2ae85b466763 AS runtime
COPY --from=build /usr/local/bin/nextrs /usr/local/bin/nextrs
WORKDIR /app/apps/web
COPY --from=build --chown=65534:65534 /source/apps/web/.next/standalone/ /app/
COPY --from=build --chown=65534:65534 /source/apps/web/.next/static/ .next/static/
COPY --from=build --chown=65534:65534 /source/apps/web/public/ public/
USER 65534:65534
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
# The StatefulSet's startup and readiness probes check the server (.zeabur/solace-mail/frontend.yaml).
HEALTHCHECK NONE
ENTRYPOINT ["/usr/local/bin/nextrs"]
CMD ["start", "/app/apps/web", "--js-runtime", "embedded-v8", "--isolates", "2", "--host", "0.0.0.0", "--port", "3000", "--trusted-proxy", "10.42.0.0/16", "--js-env", "SOLACE_API_URL", "--js-env", "SOLACE_APP_URL", "--js-env", "SOLACE_APPLE_TEAM_ID", "--js-env", "STALWART_ADMIN_URL"]
