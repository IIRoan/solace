# Solace status page

The deployed Gatus image contains the page and bridge from Solace commit `6528a607`. Render the overlay from that commit in a full checkout. The entrypoint keeps generated configuration and SSH files on the existing memory volume. Only the monitor's existing SQLite history volume is supported.

```sh
set -eu
src="$PWD/.zeabur/prerequisites/solace-status"
out=$(mktemp -d)
git archive 6528a60735112ce3ca4e2515896228954ac2c5d1 apps/gatus/entrypoint.sh apps/gatus/status.html apps/gatus/stalwart-discord-bridge.py | tar -x -C "$out" --strip-components=2
cp "$src"/confirmation.sql "$src"/kustomization.yaml "$out/"
(cd "$out" && git apply -p2 "$src/runtime.patch" && bun test "$src/status.test.mts")
kubectl kustomize "$out"
```

## Image for Bunny

`build.sh IMAGE [docker|podman]` puts the same files into the image, so it runs without the ConfigMap. The workflow "Solace status image" builds it, starts it with an empty volume, and publishes `ghcr.io/iiroan/solace-status` from `master`. The image is public and holds no keys: `DISCORD_WEBHOOK_URL`, `prometheus_user` and `prometheus_password` are set where it runs. An empty `/data` gets its tables at the first start.

## In the cluster

Review the rendered ConfigMap and create it in `solace-mail`. Change only the `config` volume's ConfigMap name on `deployment/solace-status` to the generated name. Keep the previous name for rollback. Wait for rollout and verify the overview, endpoint history and fresh checks. No change to public routes or Secrets is required.

The SQLite trigger records the original event on a second consecutive failure. It leaves Gatus results and events intact. A failed check still counts against uptime. To roll back, restore the previous ConfigMap name. After rollback, the extra table is unused and the trigger can be removed with `DROP TRIGGER IF EXISTS solace_confirm_second_failure`.

Gatus checks no server over SSH: the servers of Solace run Kairos and have no account for it. `deployment/solace-status` sets `VPS_MONITOR_SSH_USERNAME` to an empty value, which leaves these checks out.
