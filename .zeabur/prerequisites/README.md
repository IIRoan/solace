# Solace deployment prerequisites

These manifests define Solace's namespace, services, network policies, application Ingresses, native Builds and release-controller permissions. Administrators apply them separately from the workload stages. Global Helm configuration, Flux controllers/access, storage classes, shared ingress controllers, tunnel services and cluster admission policies are managed outside this repository.

Solace's public Ingress, its certificate and the ExternalName Services it routes to live in the `public-edge` namespace, because the shared proxy may read Secrets only there; keep every other Secret out of `public-edge`. The certificate's `solace-public` ClusterIssuer in `cert-manager` is managed outside this repository.

The HAProxy image of the gateways is a private Chainguard image. Its login is the Secret `chainguard` in `solace-mail`, which a job in the cluster renews every 20 minutes; it is managed outside this repository. A pod with that image needs `imagePullSecrets`; Flux leaves out `solace-api`, `notifications` and `solace-api-jobs`, so change the image and `imagePullSecrets` there together, by hand. Never delete that Secret: with a new one, the servers pull every image again. Every other base image is public. [`gateway-image.yml`](../../.github/workflows/gateway-image.yml) proposes a newer HAProxy every week.

Review server-side diffs and preserve the existing field owners, Secret references, volume bindings and resource names. Apply only the resources changed by the deployment. Never reinitialize the live release-image ConfigMap or retarget Stalwart's active Build while applying unrelated prerequisites.

Flux reads this repository's protected default branch. Shared Solace workloads reconcile first, then Stalwart A, then B, with peer-readiness protection between mail replicas. API and notification images are delegated to native Zeabur/Keel updates. The frontend release controller waits for complete API and notification rollouts of the same Git revision before changing the frontend image. It also creates each API build's migration Job, which needs the `batch/jobs` create rule in `production-releases.yaml`; without it the controller logs the refusal and the API keeps migrating at startup.

Frontend Build notifications and its `keel.sh/policy` annotation must be absent, and its Flux `ssa: Ignore` delegation must remain. The release-controller Deployment omits `spec.replicas` so an operator can pause it for recovery without Flux resuming it.

## Apply the Stalwart settings

The [`stalwart-config`](../solace-mail/stalwart-config/) Deployment applies `plan.ndjson`. When the plan changes, Flux replaces the Deployment's pod. The new pod applies the plan through the `stalwart-management` Service and asks one replica to reload its settings, which passes the reload on to the other, before it becomes ready. It has no rights in the cluster. Its Stalwart API key holds only the permissions in `api-key.json`, works only from the pod network and cannot read mail, accounts, roles or logs. The pod waits until the `stalwart-config` Secret exists, so nothing is applied before then.

For manual operations, use the same pinned CLI image as the deployment. Run the following from the repository root on an authorized operator host with private routing to the `stalwart-management` ClusterIP. Apply the Service from [networking](networking/) first. Keep the administrator token in the operator environment and the snapshot, which holds the Discord webhook address, outside the repository. The server image has no shell or CLI.

```bash
set -eo pipefail
umask 077
cli_image=$(awk '$1 == "image:" && $2 ~ /^ghcr.io\/stalwartlabs\/cli:/ {print $2; exit}' .zeabur/solace-mail/stalwart-config/deployment.yaml)
management_ip=$(kubectl -n solace-mail get service stalwart-management -o jsonpath='{.spec.clusterIP}')
solace_stalwart_cli() {
  STALWART_TOKEN="${STALWART_ADMIN_TOKEN:?}" podman run --rm -i --read-only --cap-drop=ALL \
    --security-opt=no-new-privileges --http-proxy=false --tmpfs=/tmp:mode=1777 \
    -e HOME=/tmp -e STALWART_TOKEN -e STALWART_URL="http://${management_ip:?}:8080" \
    "${cli_image:?}" "$@"
}
```

Verify that the operator container can take this snapshot before switching server images. If its private route is unavailable, keep the current images until the operator host has access. Compare the live settings with the plan before the first run. Each property in the plan replaces the live one completely, and listeners, webhooks and alerts that the plan does not list are deleted.

```bash
snapshot=$(mktemp)
mapfile -t objects < <(jq -r .object .zeabur/solace-mail/stalwart-config/plan.ndjson | sort -u)
solace_stalwart_cli snapshot --allow-unresolved Tenant,Directory,SymmetricKey,Certificate,MessagingGateway "${objects[@]}" > "$snapshot"
```

After reviewing the snapshot, remove it and create the scoped key.

```bash
rm -- "$snapshot"
key=$(solace_stalwart_cli create ApiKey --stdin < .zeabur/solace-mail/stalwart-config/api-key.json |
  sed -n 's/^ *Secret: //p')
test -n "$key"
printf %s "$key" |
  kubectl -n solace-mail create secret generic stalwart-config --from-file=STALWART_TOKEN=/dev/stdin --dry-run=client -o yaml |
  kubectl apply --server-side -f -
unset key STALWART_ADMIN_TOKEN
```

The same commands rotate the key; afterwards apply the plan again and delete the previous key from the administrator's API keys in Stalwart, which allows five per account. A plan with a new object type needs more permissions: add them to `api-key.json` and rotate the key before merging.

```sh
# See whether the plan has been applied
kubectl -n solace-mail rollout status deployment/stalwart-config
kubectl -n solace-mail logs deployment/stalwart-config -c apply
# Apply it again
kubectl -n solace-mail delete pod -l app.kubernetes.io/name=stalwart-config
# Pause; with one replica again it applies what was merged meanwhile
kubectl -n solace-mail scale deployment stalwart-config --replicas=0
```

The Discord alerts read their webhook address from `WEBHOOK_URL` in the optional `stalwart-discord` Secret, which takes effect when the plan is applied again. Without that Secret the plan holds only the email alerts, so deleting it restores the earlier routing. A value that is not a Discord webhook address stops the whole plan before anything is applied.

Stalwart writes its DNS records for `solace.onl` (MX, SPF, DKIM, DMARC, SRV, CAA, TLS reports and the ACME challenges) into the zone at bunny.net. Its key there is `API_KEY` in the `stalwart-dns` Secret, and the plan stops without it. It may only read and change DNS zones, works only from the addresses of the two Solace servers, and has to cover all zones because Stalwart searches for the zone by name. It lasts one year. For a new one, create the key at bunny.net under Account settings, API keys, with `DNS Zones: Read, Update` and those addresses, then:

```sh
kubectl -n solace-mail create secret generic stalwart-dns --from-file=API_KEY=/dev/stdin --dry-run=client -o yaml | kubectl apply --server-side --force-conflicts -f -
kubectl -n solace-mail delete pod -l app.kubernetes.io/name=stalwart-config
```

A reload answers for one replica. If the replicas differ, point `management_ip` at the pod address of the one that kept its old settings and repeat the Deployment's `reload` step there: the answer names what that replica could not load. Once the cause is fixed, the same reload repairs it. So does a restart while its peer is ready, which is the only way to give it a missing variable. Replicas that serve different certificates are repaired the same way with `Action/ReloadTlsCertificates`, which needs an administrator token.

A plan that fails is retried, and after three minutes it counts as a failed deployment. It is never followed by a reload, but the settings before the failing one are already stored and take effect at the next reload or restart, so fix or revert the plan. A setting changed by hand stays until the plan is applied again. Removing a property from the plan keeps its last value. Changed listeners and trusted proxy networks take effect after a restart of each replica.

## Report production rollouts to GitHub

The [production status reporter](production-status/) uses the cluster's existing GitHub App in `builder-system`. Its installation needs Commit statuses write access to this repository. The reporter completes pending `zeabur/production` statuses opened by the [production workflow](../../.github/workflows/solace-production.yml). A confirmed rollout also gets a success status if the workflow was skipped. Reconnecting leaves terminal statuses intact. Kubernetes retries failed migration attempts. Only a terminal Job failure closes the status for a failed migration.

After merging the workflow, review the reporter's server-side diff and apply this prerequisite separately from Flux. The existing reporter can still confirm success during the upgrade. Early failure reporting requires the new script and Role. The Role adds reads of the three named Builds. BuildRun and Job names are generated, so their watch permissions cover the namespace. The reporter filters the streams by label and checks the build owner or migration name and image before reporting. It has no write access to Kubernetes.

```sh
kubectl diff --server-side --field-manager=zeabur-kubernetes-agent -k .zeabur/prerequisites/production-status
kubectl apply --server-side --field-manager=zeabur-kubernetes-agent -k .zeabur/prerequisites/production-status
kubectl -n builder-system rollout status deployment/solace-production-status
```

## Recover an image rollout

Scale `solace-mail/solace-release-controller` to zero and wait for its pod to terminate before rolling back the frontend or Stalwart:

```sh
kubectl -n solace-mail scale deployment solace-release-controller --replicas=0
```

API and notifications use Keel independently; disable their auto-deployment before restoring an earlier image. For Stalwart, restore the failing replica's pin first and verify it before changing its peer.

Verify the website, API health, authentication CORS preflight, JMAP and both MX STARTTLS listeners. Correct the pending source revision before scaling the release-controller Deployment back to one replica, so it cannot immediately redeploy the failed image.

The [status page](solace-status/) runs at bunny.net, outside the cluster.
