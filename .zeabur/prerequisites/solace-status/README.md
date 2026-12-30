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

Review the rendered ConfigMap and create it in `solace-mail`. Change only the `config` volume's ConfigMap name on `deployment/solace-status` to the generated name. Keep the previous name for rollback. Wait for rollout and verify the overview, endpoint history and fresh checks. No change to public routes or Secrets is required.

The SQLite trigger records the original event on a second consecutive failure. It leaves Gatus results and events intact. A failed check still counts against uptime. To roll back, restore the previous ConfigMap name. After rollback, the extra table is unused and the trigger can be removed with `DROP TRIGGER IF EXISTS solace_confirm_second_failure`.

Gatus checks one server over SSH, `webdock-1` (`vps-secondary-health`). `solace01` runs Kairos and has no account for this check, so `deployment/solace-status` sets `VPS_MONITOR_SSH_HOST` to an empty value, which leaves `vps-health` out.
