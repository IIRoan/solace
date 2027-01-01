# Gatus with uptime over 90 days (upstream pull request 1651, in the fork of CarmJos) and Solace's own changes.
FROM cgr.dev/chainguard/go:latest@sha256:6f5816885d51695ea2bc2713a1bee2d411071267c8f9d5375900974a4124cda2 AS build
ENV GOTOOLCHAIN=auto
ARG GATUS_COMMIT=25e3e6fadba5a2fdbda99f24a6738025412defc2
WORKDIR /src
RUN git init \
    && git remote add origin https://github.com/CarmJos/gatus.git \
    && git fetch --depth 1 origin "$GATUS_COMMIT" \
    && git checkout FETCH_HEAD
COPY gatus/ /gatus/
RUN for patch in security-dependencies discord-field-limit uptime-hourly-retention server-timing server-timing-storage retained-endpoint-history; do \
        git apply "/gatus/$patch.patch" || exit 1; \
    done \
    && cp /gatus/discord-field-limit_test.go alerting/provider/discord/solace_field_limit_test.go \
    && cp /gatus/uptime-hourly-retention_test.go storage/store/sql/solace_uptime_test.go \
    && cp /gatus/server-timing_test.go config/endpoint/solace_server_timing_test.go \
    && cp /gatus/retained-endpoint-history_test.go solace_history_test.go
RUN go test ./alerting/provider/discord -count=1 && go test . ./storage/store/sql ./config/endpoint -run '^TestSolace' -count=1
COPY assets/ web/static/
RUN CGO_ENABLED=0 go build -mod=readonly -ldflags="-s -w" -o /usr/local/bin/gatus .

FROM cgr.dev/chainguard/wolfi-base:latest@sha256:b21adfae7b9dbb0d111b082ad484b38ec007d86b3bdc5b67b2bdeafbeebb82d1
RUN apk upgrade --no-cache \
    && apk add --no-cache ca-certificates tzdata python3 su-exec \
    && addgroup -S -g 10001 gatus && adduser -S -D -H -u 10001 -G gatus gatus \
    && install -d -o gatus -g gatus /run/gatus /data
COPY --from=build /usr/local/bin/gatus /usr/local/bin/gatus
COPY --chmod=755 entrypoint.sh /config/
COPY --chmod=644 gatus/config.yaml status.html stalwart-discord-bridge.py confirmation.sql /config/
ENV PORT=8080
EXPOSE 8080
CMD ["/config/entrypoint.sh"]
LABEL org.opencontainers.image.source=https://github.com/IIRoan/solace
