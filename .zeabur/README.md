# Solace on Zeabur

This directory contains Solace's Kubernetes configuration for Zeabur OSS. It includes workload manifests, staged deployments and Solace-specific prerequisites. Shared platform configuration lives in the private [IIRoan/zeabur](https://github.com/IIRoan/zeabur) repository.

| Path | Purpose |
| --- | --- |
| [solace-mail/](solace-mail/) | Application workloads, databases, mail gateways, Stalwart settings and storage |
| [prerequisites/](prerequisites/) | Solace namespace, networking, Build definitions and application RBAC |

## Configuration and recovery

Credential values, private keys, tunnel credentials and backup encryption keys belong in external operational storage and Kubernetes Secrets. The manifests reference them; they do not supply their contents. CA certificates in ConfigMaps are public trust anchors.

Use the manifests to determine configuration dependencies. Keep installation-specific credential inventories, host setup and recovery procedures in the private operator runbook. Restore persistent data and its required keys before directing traffic to a replacement installation. Preserve existing volume bindings and retained recovery resources.

The [application prerequisites](prerequisites/README.md) are administrator-applied separately from workload releases. The private infrastructure repository owns Flux installation and access, shared Helm settings, storage classes, cluster admission policies, shared ingress controllers, tunnels, namespace-wide network isolation and routing for other projects. Solace keeps only its application Ingresses and ingress-access rules; the shared proxy and its supporting resources are reconciled from the private repository. It configures Flux to read this repository's protected default branch. Changes to host networking or database recovery remain separate operations.

Application data runs on the two-replica CloudNativePG cluster. The older standalone application PostgreSQL stays scaled to zero with its encrypted volume retained for recovery. Maintenance Jobs expire seven days after finishing.

## Releases

Flux reads the protected default branch. The shared workload stage reconciles first, followed by Stalwart A and then B. The mail rollout requires a healthy peer and a full readiness window before the next replica advances. The [release workflow](../.github/workflows/solace-production.yml) records Stalwart image requests and creates build tags only for Stalwart changes; the release controller selects immutable images built by Zeabur.

Zeabur watches the default branch for API, notifications and frontend builds. Two builds can run concurrently on a node labelled `builder.zeabur.com/builds=true`, with 4 CPUs and 8 GiB per build. The Solace namespace's shared builder is capped at 8 CPUs and 16 GiB in total.

Keel deploys successful API and notifications builds. Frontend builds have no Keel notification or policy: the release controller deploys their immutable image only after both backend deployments finish the same Git revision, including every replica's readiness window. A failed, superseded or incomplete backend build keeps the previous frontend serving. Flux ignores these delegated application workloads; preserve that ownership when changing their configuration. Validate frontend/backend overlap when changing the API during a staged rollout.

The API image has three process types: `serve` (the `solace-api` replicas), `jobs` (`solace-api-jobs`, one replica: feed sync, mail maintenance and account deletions) and `migrate`. When an API build finishes, the release controller runs `migrate` from that image as the Job `solace-migrate-<revision>` in the API's environment; `serve`, `jobs` and the worker's `run` wait until the schema matches their build. The frontend image holds no deployment values: the release controller attaches the `solace-web-runtime` ConfigMap whenever it deploys a frontend image.

The release controller watches Kubernetes build, source and rollout changes instead of starting a Job every minute. It checks current state on startup, resumes watches with an initial snapshot after disconnections and retries failed release checks. The API server must support WatchList streaming snapshots. Polling timestamps alone do not trigger a release check. GitHub pushes notify Zeabur's native `/hooks/github` receiver; build polling runs hourly as a recovery path. Kubernetes watches handle promotion once images and replicas are ready. Flux retains its normal Git reconciliation intervals.

Provision `solace-mail/solace-build-webhook` with a `secret` key through the operator process and configure a push-only GitHub repository webhook at `https://builds.roan.dev/hooks/github` using the same HMAC secret. The private infrastructure repository already exposes this upstream receiver. Apply the Build trigger changes only after validating the signed webhook; keep secrets outside Git.

When replacing the former `solace-release-controller` CronJob, first suspend it and let its active Job finish, then apply the named `watch` permissions in `prerequisites/production-releases.yaml` before deploying the watcher. Remove the obsolete CronJob patch from the private Flux configuration. After the new Deployment is Ready, delete the suspended CronJob explicitly: Flux uses `prune: false` and will retain it otherwise. Keep the old CronJob snapshot and generated code for rollback; scale the watcher Deployment to zero and wait for its pod to terminate before restoring the old schedule.

To move a running installation to separate process types, apply the Job permission in `prerequisites/production-releases.yaml` and the policies in `prerequisites/networking/`, then wait for the next API build's `solace-migrate-*` Job to complete. Flux creates `solace-api-jobs` once, at zero replicas and from the last pinned image; give it the API's current image so Keel tracks it, start it, then set the process types on the delegated workloads, which Flux ignores:

```sh
image=$(kubectl -n solace-mail get deployment solace-api -o jsonpath='{.spec.template.spec.containers[?(@.name=="api")].image}')
kubectl -n solace-mail set image deployment/solace-api-jobs api="$image"
kubectl -n solace-mail scale deployment solace-api-jobs --replicas=1
kubectl -n solace-mail patch deployment solace-api -p '{"spec":{"template":{"spec":{"containers":[{"name":"api","args":["serve"]}]}}}}'
kubectl -n solace-mail patch deployment notifications -p '{"spec":{"template":{"spec":{"containers":[{"name":"worker","args":["run"]}]}}}}'
```

Until then the API migrates at startup and every replica runs the jobs, as before. To roll back, remove those `args` and scale `solace-api-jobs` to zero.

A migration Job that fails ten times stays failed and new API and worker pods keep waiting: fix the cause, delete the Job and restart the release controller (`kubectl -n solace-mail rollout restart deployment/solace-release-controller`), which starts it again.

Third-party images are pinned in the manifests. Changes require compatibility checks for entrypoints, security contexts, persistent data and readiness probes. Registry credentials must be available to both cluster pulls and CI. Monitor their expiry and rotate them through the private operator process.

The production Stalwart image has its own Docker healthcheck against data-store readiness, including the PROXY header required by its loopback listener. Kubernetes uses the separately declared readiness probes to control routing. The gateway CI image runs a finite test suite and explicitly disables a periodic Docker healthcheck.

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
