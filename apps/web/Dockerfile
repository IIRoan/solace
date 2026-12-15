FROM cgr.dev/lunary.roan.zip/bun:1.4.4@sha256:20f673bf76089b5ca842d09601cfba0b274046bc13ac4a193d838837b64c66db AS bun

FROM cgr.dev/chainguard/node:latest@sha256:d33f3c8d96a230358551e4fe707ea41aad4869cee6d139315e888daa455cda05 AS build
USER 0
COPY --from=bun /usr/bin/bun /usr/bin/bun
WORKDIR /source
COPY . .
RUN bun install --frozen-lockfile
ENV NEXT_TELEMETRY_DISABLED=1 SOLACE_SELF_HOSTED=1
WORKDIR /source/apps/web
RUN bun run build

ADD --checksum=sha256:5e531967a8585233b37a989dad584b3cd2484bfdf6ecf1558a7c0c840469ada0 https://github.com/nextrs-sh/nextrs/releases/download/v0.1.0-rc.2/nextrs-v0.1.0-rc.2-linux-x86_64.tar.gz /tmp/nextrs.tar.gz
RUN mkdir -p /usr/local/bin && tar -xzf /tmp/nextrs.tar.gz -C /usr/local/bin --strip-components=1 nextrs-v0.1.0-rc.2-linux-x86_64/nextrs && rm /tmp/nextrs.tar.gz
WORKDIR /source/apps/web/.next/standalone/apps/web
RUN mkdir -p node_modules && ln -sf ../../../node_modules/next node_modules/next

FROM bun AS runtime
COPY --from=build /usr/local/bin/nextrs /usr/local/bin/nextrs
WORKDIR /app/apps/web
COPY --from=build --chown=65534:65534 /source/apps/web/.next/standalone/ /app/
COPY --from=build --chown=65534:65534 /source/apps/web/.next/static/ .next/static/
COPY --from=build --chown=65534:65534 /source/apps/web/public/ public/
USER 65534:65534
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
ENTRYPOINT ["/usr/local/bin/nextrs"]
CMD ["start", "/app/apps/web", "--js-runtime", "embedded-v8", "--isolates", "2", "--host", "0.0.0.0", "--port", "3000", "--trusted-proxy", "10.42.0.0/16", "--js-env", "SOLACE_API_URL", "--js-env", "SOLACE_APP_URL", "--js-env", "SOLACE_APPLE_TEAM_ID", "--js-env", "STALWART_ADMIN_URL"]
