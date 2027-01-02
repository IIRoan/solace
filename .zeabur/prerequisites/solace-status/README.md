# Solace status page

`status.solace.onl` is Gatus with Solace's own page. It runs at bunny.net as the app `solace-status`, so it still answers when both servers are away.

The [Dockerfile](Dockerfile) builds Gatus from a fixed commit with the changes in [gatus/](gatus/), and runs their tests. [gatus/solace.go](gatus/solace.go) serves the page and the timeline from inside Gatus, so the image holds one program and no shell. [gatus/config.yaml](gatus/config.yaml) lists the checks. The workflow "Solace status image" builds the image, starts it with an empty volume, publishes `ghcr.io/iiroan/solace-status` from `master` and brings it to bunny.net. Test the page with `bun test ./.zeabur/prerequisites/solace-status/status.test.mts`.

The image is public and holds no keys: `DISCORD_WEBHOOK_URL`, `prometheus_user` and `prometheus_password` are set where it runs. The app, its name and its history volume are set up outside this repository. An empty volume gets its tables at the first start.

A trigger in SQLite confirms an outage on the second failed check in a row, and the page shows only confirmed ones. A single failed check still counts against the uptime.
