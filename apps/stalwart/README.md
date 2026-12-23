# Solace mail in production

Solace runs the web app, API, notifications worker and two Stalwart replicas on Zeabur OSS on K3s. The current cluster and host layout is documented here and in the [mail VPS runbook](vps/README.md).

## Workloads and data

| Namespace | Resource | Role |
| --- | --- | --- |
| `solace-mail` | `stalwart-a`, `stalwart-b` | Stalwart and a HAProxy gateway per pod. A runs on `webdock-mail`; B runs on `webdock-1`. The `mail-live` Service selects the ready replicas. |
| `solace-mail` | `solace-api`, `notifications` | One replica of each on both Webdock workers. Each has a local HAProxy route to the private mail gate. |
| `solace-mail` | `mail-database` | Two-instance CloudNativePG cluster for Stalwart metadata, queues, message bodies and attachments (`Default` blob store). The write Service is `mail-database-rw`; `mail-pg` is a compatibility alias to its primary. |
| `solace-mail` | `mail-redis`, `mail-redis-replica`, Sentinel | Shared ephemeral state and coordination. A Sentinel runs on each Webdock worker, with a third witness on `webdock-mail`. Stalwart's Redis store reads both passwords from its `REDIS_PASSWORD` and `REDIS_SENTINEL_PASSWORD` environment (`mail-object-auth`, `mail-redis-sentinel-auth`), so a rotation changes only the Secret and restarts Redis, the Sentinels and both Stalwart pods. |
| `solace-mail` | `app-database` | Two-instance CloudNativePG application database. Resolve `status.currentPrimary` before inspecting client connections. |

Every Solace workload runs on the two Webdock workers and none on `roan-server` ([placement](../../.zeabur/README.md#placement)). It is the control plane and runs the Builder controller. BuildKit limits are 4 CPU and 8 GiB. Build placement is currently unpinned. Verify the Job and BuildKit pod placement separately from the controller.

## Request paths

- **Public HTTPS.** DNS-only records send traffic to Traefik on the two Webdock workers. Traefik routes `api.solace.onl` to `solace-api-direct:8085`. It routes `mail.solace.onl`, MTA-STS and discovery hosts to `mail-public-direct:8085`, the public mail gateway. That gateway accepts only a single Bearer token for JMAP and discovery and answers 401 to any other `Authorization`; only `/metrics/prometheus` takes a password, its own. Traefik passes `mx.solace.onl:443` through to Stalwart's `https` listener, which serves no JMAP. Web and native clients use the Solace API's JMAP proxy.
- **Private JMAP.** The API and worker send the shared `STALWART_GATE_KEY` through the origin-restricted `StalwartGate`. Their pods map the compatibility hostname `stalwart-gate.railway.internal` to the local HAProxy sidecar on port 8081. The sidecars forward to `mail-live.solace-mail.svc.cluster.local:8081`. The hostname keeps the client origin check compatible.
- **SMTP.** Public port 25 goes to HAProxy on each MX host and then directly over TCP to Stalwart with PROXY v2. Stalwart presents the STARTTLS certificate. For outbound mail Stalwart looks up the recipient's MX, delivers directly and handles retries and delivery reports in its shared queue. The [VPS runbook](vps/README.md) covers sender hostnames and verification.
- **Mail database.** The desired bootstrap targets only `127.0.0.1:15432`. The existing gateway requires TLS 1.3 and PostgreSQL ALPN to `mail-database-rw`, verifies its hostname and trusts the projected CNPG `ca.crt` for that hop. Both CNPG clusters and the mail gateway prefer X25519MLKEM768 with classical fallback. This source policy requires a separately authorized A-then-B rollout; see the [measured state, tests and remaining transport gates](../../docs/crypto-policy.md#transport-evidence-2026-12-04). The gateway starts before Stalwart. Projected CA changes trigger a graceful HAProxy worker reload through its local master socket; existing connections drain without restarting Stalwart. Keep Stalwart's plaintext PostgreSQL connection on pod loopback; its own `useTls` option permits plaintext fallback.

The DATA stage runs the [SimpleLogin Sieve script](stalwart/sieve/solace-simplelogin.sieve). It strips incoming `X-Solace-*` markers and annotates DKIM-verified SimpleLogin forwards. `tests/simplelogin-sieve.test.mts` keeps the script and the MTA plan in sync.

## Internal sender checks

Stalwart signs JMAP submissions as they enter the queue. For each batch of local recipients, [the delivery patch](stalwart-local-dmarc.patch) checks the signed bytes with Stalwart’s DKIM verifier and evaluates DMARC against the published policy. The sole From address must match the authenticated envelope identity. With no inbound SMTP peer, SPF contributes no pass. DNS lookups use Stalwart’s cache and have a three-second deadline.

The receiving server puts its Authentication-Results above any submitted results in local metadata. A timeout, author mismatch, or Sieve rewrite leaves the recipient without a pass. Delivery continues. The signed queue blob, external deliveries, inbound SMTP checks and previously delivered mail stay unchanged. Solace Mail uses its own artwork only for a verified noreply message.

Run `bun apps/stalwart/tests/probe-local-dmarc.mts` against the built test image. It uses a disposable server, local DNS with the server’s public test keys and an isolated PostgreSQL database.

## Masked addresses

Every account makes and manages its own masked addresses (`x:MaskedEmail`), without administrator or provisioner rights. Stalwart allows five per account unless `maxMaskedAddresses` on the `Email` settings object says otherwise. It refuses mail to an address that is off, expired or deleted, and deleting the account deletes its addresses. An auto-reply to mail at a masked address comes from that address. Do not give a mail domain a catch-all address: mail to an expired masked address would reach it. `bun apps/stalwart/tests/probe-mail-addresses.mts --assert` checks this, and sending from plus addresses, against the built test image.

## Configuration and rollout

The production [Dockerfile](Dockerfile) uses the pinned official image to verify the patched release. Only the server, its runtime directories, jemalloc configuration and a small Rust [readiness probe](scripts/healthcheck.rs) go into the Chainguard glibc runtime. The test image keeps the tools it needs for bootstrapping. To build locally with the Docker health check, run `podman build --format docker -t localhost/solace-stalwart-production -f apps/stalwart/Dockerfile apps/stalwart`.

- [`plan.ndjson`](../../.zeabur/solace-mail/stalwart-config/plan.ndjson) is the desired state of the listeners, DNS and certificates, OAuth, encryption, MTA rules, alerts and webhooks. The `stalwart-config` Deployment beside it applies every merged change to production with the official CLI, without restarting the mail servers. See [how to set it up and operate it](../../.zeabur/prerequisites/README.md#apply-the-stalwart-settings). The data, blob and Redis stores, the DNS token, accounts and roles stay outside the plan.
- An administrator applies [`stalwart/provisioner-role.ndjson`](stalwart/provisioner-role.ndjson) with the [operator CLI container](../../.zeabur/prerequisites/README.md#apply-the-stalwart-settings) using `solace_stalwart_cli apply --stdin < apps/stalwart/stalwart/provisioner-role.ndjson`, because a key that may change roles could grant itself any permission.
- The [Zeabur gateway directory](../../.zeabur/solace-mail/gateway/) is the production gateway source. Each replica mounts an immutable ConfigMap and gets runtime credentials from Kubernetes Secrets. Review the rendered config alongside changes to the Stalwart deployment.
- The [Solace Zeabur configuration](../../.zeabur/README.md) versions the existing Kubernetes resources and Secret references. Review its server-side diff before applying changes to workload placement, image digests, selectors, health probes or PVCs. Keep platform Helm values, host configuration, and backup data in their operational stores.
- Flux rolls A while B serves, then promotes B after A has stayed Ready for 60 seconds. During rollout, check that the serving peer stays ready and its pod UID stays fixed. Verify public JMAP, the API's private JMAP probe and certificate-validated STARTTLS on both MXs while each old pod is gone and again once both replicas are available.

The [build recipe](Dockerfile.binary) applies the [PostgreSQL subject search patch](stalwart-subject-search.patch) and the [local DMARC patch](stalwart-local-dmarc.patch). See the [regression and reindex instructions](tests/SUBJECT-SEARCH.md) before replacing the binary. The [mail VPS guide](vps/README.md) covers the current deployment. The retired relay sources, Railway configuration and migration runbook remain in Git history.

## Mailbox provisioning and operator access

The API's `/api/health/mail-policy` and `/api/health/mail-key-expiry` probes report the shared hourly mailbox metadata scan, not key renewal or mail delivery availability. An interrupted scan retries after five minutes while retaining the last successful pass for at most three hours; failed retries never extend that window. A complete directory cycle must also be less than seven days old. Observed policy drift and expired or soon-expiring keys fail their respective probes immediately, even during an incomplete scan. Use `/api/health/mail-jmap` for API-to-mail-server reachability.

Mailbox JMAP uses the account owner's OAuth bearer. The plan's first-party `solace-mail-bridge` client retains the account's permissions, including encryption setup. The API uses a separate `STALWART_PROVISION_TOKEN` bound to the scoped `solace-provisioner` role for provisioning.

Stalwart signs `message-ingest.ham` deliveries with `STALWART_WEBHOOK_SECRET`. After verifying the signature, the API links `data.accountId` to the mailbox owner and uses `data.id` as the JMAP Email ID for push notifications. The outer `id` identifies the telemetry event and `data.documentId` identifies a storage record. Neither can open the message.

For connected clients, deliveries and live JMAP events share one sync queue per mailbox. Multiple events arriving together trigger one sync, even when push is muted. Without a local subscriber the webhook only checks push headers by default.

With `MAIL_RECEIPT_POLLING=true`, the API also files invitations from offline deliveries. It leaves the sync cursor untouched so a client connected to another API replica can still receive the changes. Stalwart drops undelivered webhook batches after five minutes. To recover missed changes, the same opt-in enables a check on startup and every five minutes. Each mailbox with saved state gets one request containing both `Email/changes` and `Mailbox/changes` under the owner's token.

The web `/admin` entry requires an environment-specific `STALWART_ADMIN_URL`. The public gateway checks for a live Solace session, the existing passkey requirements and an opaque user ID in the API's `STALWART_ADMIN_USER_IDS`. Stalwart still requires its own admin login. Configure the private authorizer with `SOLACE_ADMIN_AUTH_URL`, set the same server-only `STALWART_ADMIN_GATE_KEY` on the API and gateway, and set `SOLACE_ADMIN_LOGIN_URL` for the browser redirect. The gateway fails closed when authorization is unavailable. Public JMAP and monitoring have their own paths.
