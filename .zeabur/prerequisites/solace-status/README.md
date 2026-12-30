# Solace status page

`status.solace.onl` is Gatus with Solace's own page. It runs at bunny.net as the app `solace-status`, so it still answers when both servers are away.

`build.sh IMAGE [docker|podman]` builds the image from the last commit which had `apps/gatus`, with `runtime.patch` and `confirmation.sql` from here. The workflow "Solace status image" does this, starts the image with an empty volume, publishes `ghcr.io/iiroan/solace-status` from `master` and brings it to bunny.net. Test the page with `bun test ./.zeabur/prerequisites/solace-status/status.test.mts` in a directory where the patch is applied.

The image is public and holds no keys: `DISCORD_WEBHOOK_URL`, `prometheus_user` and `prometheus_password` are set where it runs. The private `IIRoan/zeabur` repository sets up the app, its name and its history volume. An empty volume gets its tables at the first start.

A trigger in SQLite confirms an outage on the second failed check in a row, and the page shows only confirmed ones. A single failed check still counts against the uptime.
