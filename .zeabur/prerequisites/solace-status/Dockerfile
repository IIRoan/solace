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
RUN for patch in security-dependencies discord-field-limit uptime-hourly-retention server-timing server-timing-storage retained-endpoint-history solace-page; do \
        git apply "/gatus/$patch.patch" || exit 1; \
    done \
    && cp /gatus/discord-field-limit_test.go alerting/provider/discord/solace_field_limit_test.go \
    && cp /gatus/uptime-hourly-retention_test.go storage/store/sql/solace_uptime_test.go \
    && cp /gatus/server-timing_test.go config/endpoint/solace_server_timing_test.go \
    && cp /gatus/retained-endpoint-history_test.go solace_history_test.go \
    && cp /gatus/solace-page_test.go solace_page_test.go \
    && mkdir solace && cp /gatus/solace.go solace/
COPY status.html confirmation.sql solace/
RUN go test ./alerting/provider/discord -count=1 && go test . ./storage/store/sql ./config/endpoint -run '^TestSolace' -count=1
COPY assets/ web/static/
# COPY --chmod would give the new folder the rights of the file, and only root could open it.
RUN CGO_ENABLED=0 go build -mod=readonly -ldflags="-s -w" -o /usr/local/bin/gatus . \
    && install -D -m 644 /gatus/config.yaml /out/config/config.yaml

FROM cgr.dev/chainguard/static:latest@sha256:9616212efb30553fb3426d2ce6dc82ff0c0199b209052683a76401331b654b80
COPY --from=build /usr/local/bin/gatus /usr/local/bin/gatus
COPY --from=build /out/ /
# One program that mostly waits: one core, and memory goes back early.
ENV PORT=8080 GOMAXPROCS=1 GOGC=50
EXPOSE 8080
# It starts as root to take over an empty volume, and goes on as user 10001.
USER 0
ENTRYPOINT ["/usr/local/bin/gatus"]
LABEL org.opencontainers.image.source=https://github.com/IIRoan/solace
