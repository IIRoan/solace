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

## Releases

Flux reads the protected default branch. The shared workload stage reconciles first, followed by Stalwart A and then B. The mail rollout requires a healthy peer and a full readiness window before the next replica advances. The [release workflow](../.github/workflows/solace-production.yml) records affected image requests; the release controller selects immutable images built by Zeabur.

Zeabur watches the default branch for API, notifications and frontend builds. Two builds can run concurrently on a node labelled `builder.zeabur.com/builds=true`, with 4 CPUs and 8 GiB per build. The Solace namespace's shared builder is capped at 8 CPUs and 16 GiB in total.

Keel deploys successful API and notifications builds. Frontend builds have no Keel notification or policy: the release controller deploys their immutable image only after both backend deployments finish the same Git revision, including every replica's readiness window. A failed, superseded or incomplete backend build keeps the previous frontend serving. Flux ignores these delegated application workloads; preserve that ownership when changing their configuration. Backend changes must remain compatible with older clients during rollouts and with shipped native apps.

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
