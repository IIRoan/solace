# Solace on Zeabur

This directory contains Solace's Kubernetes configuration for Zeabur OSS. It includes workload manifests, staged deployments and Solace-specific prerequisites. Shared platform configuration is managed outside this repository.

```mermaid
flowchart LR
  visitors["Browsers and apps"] -- 443 --> bunny["bunny.net, 2 x HAProxy"]
  mta["Other mail servers"] -- 25 --> edge
  bunny -- "9444, inside TLS" --> edge
  subgraph server ["solace01 and solace02"]
    edge["solace-edge"] --> traefik["Traefik, holds the certificate"]
    edge --> stalwart["Stalwart"]
    traefik --> web["Website"]
    traefik --> api["API"]
    traefik --> stalwart
    api --> stalwart
    api --> databases["Databases"]
    stalwart --> databases
  end
```

| What | Where |
| --- | --- |
| Way in for the website, the API and public JMAP | bunny.net, which chooses a server that works and doesn't decrypt anything |
| Way in for mail | Port 25 of both servers, `mx.solace.onl` and `mx2.solace.onl`. Their port 443 is closed |
| DNS of `solace.onl` and the [status page](prerequisites/solace-status/README.md) | bunny.net. Stalwart writes the mail records there itself |
| Backups | Storj, encrypted before the upload |
| Builds, image registry and control plane | `roan-server`, see [Placement](#placement) |

| Path | Purpose |
| --- | --- |
| [solace-mail/](solace-mail/) | Application workloads, databases, mail gateways, Stalwart settings and storage |
| [prerequisites/](prerequisites/) | Solace namespace, networking, Build definitions and application RBAC |

## Placement

Solace runs only on servers with the label `roan.dev/solace=true`: never on `roan-server`, a home machine. The Redis Sentinel witness is the only exception. Those are `solace01` and `solace02`, two Kairos servers at Servury in Amsterdam with encrypted disks and encrypted memory, half a millisecond apart. The workloads tolerate `roan.dev/apps-only` and `roan.dev/mail-only`. This covers the release controller, the Stalwart settings applier, the production status reporter, the Flux controllers in `solace-gitops`, the CloudNativePG operator and the Solace database backup gateway. `scripts/check-zeabur.ts` refuses any pod spec placed elsewhere.

The witness runs on `roan-server`. It votes on which Redis is the master and stores no Solace data. With one Sentinel on each of three servers, losing any one of them leaves two of three votes, and a VPS that is cut off from the others cannot elect its own master. While `roan-server` is down, mail keeps running, but Redis fails over only if both servers are up.

Kubernetes normally deletes pods five minutes after it loses contact with their node. Most Solace pods have nowhere else to run, so deleting them only makes an outage longer. They tolerate `node.kubernetes.io/not-ready` and `node.kubernetes.io/unreachable` without a time limit and carry on when contact returns. `solace-api-jobs`, the release controller and the Stalwart settings applier can run on either VPS, so they keep the default and move.

Only deployment tooling stays on `roan-server`: the K3s control plane, the zot registry and the Builder with its 8 GiB builds. While it is down, nothing new deploys; running Solace pods keep serving mail, but scheduling changes, database failover decisions and new image pulls wait for it.

## Configuration and recovery

Credential values, private keys, tunnel credentials and backup encryption keys belong in external operational storage and Kubernetes Secrets. The manifests reference them; they do not supply their contents. CA certificates in ConfigMaps are public trust anchors.

Backups use only Zeabur's catalog components and reach Storj encrypted by the Solace database backup gateway before upload. CloudNativePG's barman-cloud plugin archives WAL continuously and takes a nightly base backup of both databases ([solace-mail/backups.yaml](solace-mail/backups.yaml), 14 days). Messages, attachments and profile pictures are in these databases too, so there is no other storage to back up. The databases sit on node-local disks (`local-path`), each with a copy on both VPSs. Velero saves the objects of every namespace, Secrets included, except `app-pg-crypto`, `mail-pg-crypto` and `mail-s3-crypto`, the keys of the former encrypted volumes and their backups. Those carry the label `velero.io/exclude-from-backup=true`, so no cluster backup holds them. Their only other copy belongs in external operational storage, label included, and any replacement needs the same label. The gateways, Velero and the alerts are managed outside this repository.

Use the manifests to determine configuration dependencies. Keep installation-specific credential inventories, host setup and recovery procedures in the private operator runbook. Restore persistent data and its required keys before directing traffic to a replacement installation. Preserve existing volume bindings and retained recovery resources.

The [application prerequisites](prerequisites/README.md) are administrator-applied separately from workload releases. Flux installation and access, shared Helm settings, storage classes, cluster admission policies, shared ingress controllers, tunnels, namespace-wide network isolation and routing for other projects are managed outside this repository. Solace keeps only its application Ingresses and ingress-access rules; the shared proxy and its supporting resources are not part of it. Flux reads this repository's protected default branch. Changes to host networking or database recovery remain separate operations.

Application data runs on the two-replica CloudNativePG cluster. Deployments keep up to five previous revisions for rollback. Each Stalwart log retention schedule removes successful Jobs automatically and keeps up to two failed Jobs for up to seven days. Migration Jobs expire five minutes after completion or final failure.

## Releases

Flux reads the protected default branch. The shared workload stage reconciles first, followed by Stalwart A and then B. The mail rollout requires a healthy peer and a full readiness window before the next replica advances. The [release workflow](../.github/workflows/solace-production.yml) records Stalwart image requests and creates build tags only for Stalwart changes; the release controller selects immutable images built by Zeabur.

Zeabur watches the default branch for API, notifications and frontend builds. Two builds can run concurrently on a node labelled `builder.zeabur.com/builds=true`, with 4 CPUs and 8 GiB per build. The Solace namespace's shared builder is capped at 8 CPUs and 16 GiB in total.

Keel deploys successful API and notifications builds. Frontend builds have no Keel notification or policy: the release controller deploys their immutable image only after both backend deployments finish the same Git revision, including every replica's readiness window. A failed, superseded or incomplete backend build keeps the previous frontend serving. Flux ignores these delegated application workloads; preserve that ownership when changing their configuration. Validate frontend/backend overlap when changing the API during a staged rollout.

On each push to `master`, the **Zeabur production rollout** job posts a pending `zeabur/production` status on that commit. It runs alongside the separate Stalwart image request. The [cluster reporter](prerequisites/README.md#report-production-rollouts-to-github) watches Kubernetes events for the API, notifications and frontend. It posts success once all three approved images finish rolling out, even if Actions never started. It closes pending checks on failed or cancelled builds and terminal migration failures.

To give the original push workflow a result, its running job reads that commit's status once a minute. A later push or a temporary GitHub outage can occur while the same release is still rolling out. The job waits for the reporter or fails after 60 minutes without confirmation. This gives migrations time to retry beyond the backend's 10-minute progress deadline. After resolving a failure, rerun the rollout job on the current commit to check it again without triggering another build.

The API image has three process types: `serve` (the `solace-api` replicas), `jobs` (`solace-api-jobs`, one replica: mail maintenance, masked addresses and account deletions) and `migrate`. When an API build finishes, the release controller runs `migrate` from that image as the Job `solace-migrate-<revision>` in the API's environment; `serve`, `jobs` and the worker's `run` wait until every migration of their build is applied. The frontend image holds no deployment values: the release controller attaches the `solace-web-runtime` ConfigMap whenever it deploys a frontend image.

The controller records the last submitted API revision in the `solace.onl/migration-submitted` annotation on `solace-gitops/solace-release-images`. This survives Job cleanup and controller restarts. It records submission only. The database migration ledger still gates startup. After a terminal failure, fix the cause and deploy a new revision. To retry the same revision, wait for the failed Job to expire, remove that annotation and restart the release controller.

The release controller watches Kubernetes build, source and rollout changes instead of starting a Job every minute. It checks current state on startup, resumes watches with an initial snapshot after disconnections and retries failed release checks. The API server must support WatchList streaming snapshots. Polling timestamps alone do not trigger a release check. GitHub pushes notify Zeabur's native `/hooks/github` receiver; build polling runs hourly as a recovery path. Kubernetes watches handle promotion once images and replicas are ready. Flux retains its normal Git reconciliation intervals.

Provision `solace-mail/solace-build-webhook` with a `secret` key through the operator process and configure a push-only GitHub repository webhook at `https://builds.solace.onl/hooks/github` using the same HMAC secret. The platform already exposes this upstream receiver. Apply the Build trigger changes only after validating the signed webhook; keep secrets outside Git.

When replacing the former `solace-release-controller` CronJob, first suspend it and let its active Job finish, then apply the named `watch` permissions in `prerequisites/production-releases.yaml` before deploying the watcher. Remove the obsolete CronJob patch from the platform's Flux configuration. After the new Deployment is Ready, delete the suspended CronJob explicitly: Flux uses `prune: false` and will retain it otherwise. Keep the old CronJob snapshot and generated code for rollback; scale the watcher Deployment to zero and wait for its pod to terminate before restoring the old schedule.

Third-party images are pinned in the manifests. Changes require compatibility checks for entrypoints, security contexts, persistent data and readiness probes. Registry credentials must be available to both cluster pulls and CI. The login at Chainguard renews itself, see [the prerequisites](prerequisites/README.md).

The production Stalwart image has its own Docker healthcheck against data-store readiness, including the PROXY header required by its loopback listener. Kubernetes uses the separately declared readiness probes to control routing. The gateway CI image runs a finite test suite and explicitly disables a periodic Docker healthcheck.

During termination the `database-ca` container uses its existing HAProxy socket to stop the rollout and MX health listeners. Stalwart waits 24 seconds in parallel, allowing six seconds for the hook and 18 for MX failover. The gateway stays up through mail shutdown. Both the old and new server images work with these hooks, so keep the hooks when rolling back an image pin.

If you also need to revert the hooks, first restore the previous Debian image on one replica at a time and verify readiness on both. The old hook requires `/bin/sh` and `curl`, which the minimal runtime omits.

## Validate changes

Review the selected Git revision and server-side diff using the live Flux substitutions before applying changes. Check the current cluster context and preserve existing field ownership.

```sh
kubectl config current-context
kubectl -n solace-gitops get gitrepository,kustomizations
kubectl -n solace-mail get deployments
kubectl -n solace-mail get endpointslices -l kubernetes.io/service-name=mail-live
```

After a rollout, verify both mail replicas, public API health, JMAP discovery and STARTTLS on both MX endpoints. A successful build alone does not establish that a deployment is healthy.

For database transport changes, run `scripts/check-zeabur.ts` and the Stalwart gateway tests, including `postgres-tls.test.mts` with `HAPROXY_TEST_BINARY`. Preserve the existing replica readiness gate. Resolve each CNPG cluster's current primary before reading aggregate TLS statistics; verify new connections and primary failover separately. [Cryptographic policy](../docs/crypto-policy.md#transport-evidence-2026-12-04) records measured groups, classical fallback, CA dependencies and unresolved internal/storage/provider paths. TLS 1.3 alone is not evidence of hybrid exchange.

If a mail rollout fails, retain the healthy peer and follow the [image recovery procedure](prerequisites/README.md#recover-an-image-rollout). Keep backup credentials, data and private recovery records outside this repository.
