# Solace mail in production

Solace runs the web app, API, notifications worker and two Stalwart replicas on Zeabur OSS on K3s. The current cluster and host layout is documented here and in the [mail VPS runbook](vps/README.md).

## Workloads and data

| Namespace | Resource | Role |
| --- | --- | --- |
| `solace-mail` | `stalwart-a`, `stalwart-b` | Stalwart and a HAProxy gateway per pod. A runs on `solace01`; B runs on `solace02`. The `mail-live` Service selects the ready replicas. |
| `solace-mail` | `solace-api`, `notifications` | One replica of each on both servers. Each has a local HAProxy route to the private mail gate. |
| `solace-mail` | `mail-database` | Two-instance CloudNativePG cluster for Stalwart metadata, queues, message bodies and attachments (`Default` blob store). The write Service is `mail-database-rw`; `mail-pg` is a compatibility alias to its primary. |
| `solace-mail` | `mail-redis`, `mail-redis-replica`, Sentinel | Shared ephemeral state and coordination. A Sentinel runs on each server, with a third as witness on `roan-server`. Stalwart's Redis store reads both passwords from its `REDIS_PASSWORD` and `REDIS_SENTINEL_PASSWORD` environment (`mail-object-auth`, `mail-redis-sentinel-auth`), so a rotation changes only the Secret and restarts Redis, the Sentinels and both Stalwart pods. The two Redis servers take a new image or password only when their pod is deleted. After a new image, do this at once, because an older Redis may not be able to copy from a newer one: delete the replica, wait until it is in sync, run `SENTINEL FAILOVER solace` on a Sentinel, then delete the other one. |
| `solace-mail` | `app-database` | Two-instance CloudNativePG application database. Resolve `status.currentPrimary` before inspecting client connections. |

Every Solace workload except the Sentinel witness runs on `solace01` and `solace02` ([placement](../../.zeabur/README.md#placement)). `roan-server` is the control plane and runs the Builder and its builds, with at most 4 CPUs and 8 GiB each.

## Request paths

- **Public HTTPS.** Two bunny.net containers pass the encrypted connections to `solace-edge` on both servers, and that hands them to Traefik, which holds the certificate. bunny.net does not decrypt the traffic. Port 443 of the servers is closed to the internet. This entrance is managed outside this repository. Traefik routes `api.solace.onl` to `solace-api-direct:8085`. It routes `mail.solace.onl`, MTA-STS and discovery hosts to `mail-public-direct:8085`, the public mail gateway. That gateway accepts only a single Bearer token for JMAP and discovery and answers 401 to any other `Authorization`; only `/metrics/prometheus` takes a password, its own. The MX hostnames serve SMTP only. Web and native clients use the Solace API's JMAP proxy.
- **Private JMAP.** The API and worker send the shared `STALWART_GATE_KEY` through the origin-restricted `StalwartGate`. Their pods map the compatibility hostname `stalwart-gate.railway.internal` to the local HAProxy sidecar on port 8081. The sidecars forward to `mail-live.solace-mail.svc.cluster.local:8081`. The hostname keeps the client origin check compatible.
- **SMTP.** Public port 25 of each server goes to its `solace-edge` pod and then over TCP to Stalwart on the same server with PROXY v2, or to the other Stalwart if that one is down. Stalwart presents the STARTTLS certificate. For outbound mail Stalwart looks up the recipient's MX, delivers directly and handles retries and delivery reports in its shared queue. The [VPS runbook](vps/README.md) covers sender hostnames and verification.
- **Mail database.** The desired bootstrap targets only `127.0.0.1:15432`. The existing gateway requires TLS 1.3 and PostgreSQL ALPN to `mail-database-rw`, verifies its hostname and trusts the projected CNPG `ca.crt` for that hop. Both CNPG clusters and the mail gateway prefer X25519MLKEM768 with classical fallback. This source policy requires a separately authorized A-then-B rollout; see the [measured state, tests and remaining transport gates](../../docs/crypto-policy.md#transport-evidence-2026-12-04). The gateway starts before Stalwart. Projected CA changes trigger a graceful HAProxy worker reload through its local master socket; existing connections drain without restarting Stalwart. Keep Stalwart's plaintext PostgreSQL connection on pod loopback. Its own `useTls` option accepts a server without TLS, needs a restart after the CA is replaced and, when its connections are busy, takes two minutes to notice a dead primary; see the [comparison](../../docs/crypto-policy.md#direct-postgresql-tls-from-stalwart-2026-12-23), which `bun apps/stalwart/tests/probe-direct-postgres-tls.mts` partly repeats against the built test image.

The DATA stage runs the [SimpleLogin Sieve script](stalwart/sieve/solace-simplelogin.sieve). It strips `X-Solace-*` markers and `X-Original-To` from mail that comes from outside, and annotates DKIM-verified SimpleLogin forwards. `tests/simplelogin-sieve.test.mts` keeps the script and the MTA plan in sync.

## Internal sender checks

Stalwart signs JMAP submissions as they enter the queue. For each batch of local recipients, [the delivery patch](stalwart-local-dmarc.patch) checks the signed bytes with Stalwart’s DKIM verifier and evaluates DMARC against the published policy. The sole From address must match the authenticated envelope identity. With no inbound SMTP peer, SPF contributes no pass. DNS lookups use Stalwart’s cache and have a three-second deadline.

The receiving server puts its Authentication-Results above any submitted results in local metadata. A timeout, author mismatch, or Sieve rewrite leaves the recipient without a pass. Delivery continues. The signed queue blob, external deliveries, inbound SMTP checks and previously delivered mail stay unchanged. Solace Mail uses its own artwork only for a verified noreply message.

Run `bun apps/stalwart/tests/probe-local-dmarc.mts` against the built test image. It uses a disposable server, local DNS with the server’s public test keys and an isolated PostgreSQL database.

Run `bun apps/stalwart/tests/probe-mail-filters.mts` the same way before changing the Stalwart version. It delivers mail with no client connected and checks where blocked and allowed senders, Solace's mail rules, the auto-reply, SimpleLogin forwards and encryption at rest put it. It also checks that the server refuses a change to these lists and rules made from an outdated state, which both clients rely on.

## Masked addresses

Masked addresses are ordinary aliases of the owner's account, which the API sets with the provisioner role (`aliases` in `x:Account/set`). Stalwart refuses mail to one that is off, expired or deleted, because the API removed the alias, and it refuses an alias another account already has. Deleting the account deletes its aliases. An auto-reply to mail at a masked address comes from that address. The API manages every alias on the mail domain shaped like `k7qd.maple` and keeps the others. It writes an account's whole alias list back, and `x:Account/set` ignores `ifInState`, so an alias you add by hand in that same moment can be lost. Do not give a mail domain a catch-all address: mail to an expired masked address would reach it. `bun apps/stalwart/tests/probe-mail-addresses.mts --assert` checks this, and sending from plus addresses, against the built test image.

## Configuration and rollout

The production [Dockerfile](Dockerfile) uses the pinned official image to verify the patched release. Only the server, its runtime directories, jemalloc configuration and a small Rust [readiness probe](scripts/healthcheck.rs) go into the Chainguard glibc runtime. The test image keeps the tools it needs for bootstrapping. To build locally with the Docker health check, run `podman build --format docker -t localhost/solace-stalwart-production -f apps/stalwart/Dockerfile apps/stalwart`.

- [`plan.ndjson`](../../.zeabur/solace-mail/stalwart-config/plan.ndjson) is the desired state of the listeners, DNS and certificates, OAuth, encryption, MTA rules, alerts and webhooks. The `stalwart-config` Deployment beside it applies every merged change to production with the official CLI, without restarting the mail servers. See [how to set it up and operate it](../../.zeabur/prerequisites/README.md#apply-the-stalwart-settings). It limits every message to 50 MiB, whether another server delivers it or a client uploads, imports or sends it, because Stalwart's larger defaults let a single message exhaust a replica's memory. An upload and an attachment may be as large as a message, because a sealed Sent copy is one attachment that fills nearly all of it; that leaves about 26.7 MiB for the files someone attaches (`mail-server-limits.ts` in `calendar-core`). The data, blob and Redis stores, the DNS token, accounts and roles stay outside the plan.
- An administrator applies [`stalwart/provisioner-role.ndjson`](stalwart/provisioner-role.ndjson) with the [operator CLI container](../../.zeabur/prerequisites/README.md#apply-the-stalwart-settings) using `solace_stalwart_cli apply --stdin < apps/stalwart/stalwart/provisioner-role.ndjson`, because a key that may change roles could grant itself any permission. [`stalwart/user-role.ndjson`](stalwart/user-role.ndjson) is applied the same way to a server first set up before Stalwart 1.2, whose User role lacks the right to the owner's own blocked and allowed senders and mail rules; it leaves the other permissions of the role alone.
- The [Zeabur gateway directory](../../.zeabur/solace-mail/gateway/) is the production gateway source. Each replica mounts an immutable ConfigMap and gets runtime credentials from Kubernetes Secrets. Review the rendered config alongside changes to the Stalwart deployment.
- The [Solace Zeabur configuration](../../.zeabur/README.md) versions the existing Kubernetes resources and Secret references. Review its server-side diff before applying changes to workload placement, image digests, selectors, health probes or PVCs. Keep platform Helm values, host configuration, and backup data in their operational stores.
- Flux rolls A while B serves, then promotes B after A has stayed Ready for 60 seconds. During rollout, check that the serving peer stays ready and its pod UID stays fixed. Verify public JMAP, the API's private JMAP probe and certificate-validated STARTTLS on both MXs while each old pod is gone and again once both replicas are available.

The [build recipe](Dockerfile.binary) applies the [PostgreSQL subject search patch](stalwart-subject-search.patch) and the [local DMARC patch](stalwart-local-dmarc.patch). See the [regression and reindex instructions](tests/SUBJECT-SEARCH.md) before replacing the binary. The [mail VPS guide](vps/README.md) covers the current deployment. The retired relay sources, Railway configuration and migration runbook remain in Git history.

### Reloads

| Change | What applies it |
| --- | --- |
| Settings in the plan | `Action/ReloadSettings` on one replica, which reloads itself and tells its peer through Redis. The `stalwart-config` Deployment sends it after every applied plan. |
| A certificate added by hand | `Action/ReloadTlsCertificates`, which reaches the peer the same way. A settings reload leaves certificates as they are. ACME renewals reload both replicas on their own. |
| Listeners, trusted proxy networks, stores, the coordinator, cache sizes, or a new environment variable | A restart of each replica, A before B. Add the variable and restart before merging a plan that reads it. |

No change needs a reload of one replica alone. Stalwart does one on `SIGHUP`, for certificates and settings, without telling its peer; the production image has nothing to send that signal with.

The answer to a reload covers only the replica that received it:

- If that replica cannot load the settings, it keeps the old ones, its peer hears nothing and the Deployment's `reload` step fails.
- If only the peer cannot load them, the step succeeds and the replicas differ. [Ask each replica](../../.zeabur/prerequisites/README.md#apply-the-stalwart-settings) for its own error. The usual cause is a variable its pod started without: restart that replica, which loads the stored settings, or fix the plan.
- A peer that was cut off from Redis catches up by itself once it is connected again.

Stalwart checks a new certificate but not its private key. Compare the two before storing them: `openssl x509 -in cert.pem -noout -pubkey` and `openssl pkey -in key.pem -pubout` must print the same key. Add the replacement as a new `Certificate` object, because of several valid ones for a name Stalwart serves the one that expires last. An unusable key makes the reload fail: the replica that received it loads every other certificate without this one, and its peer keeps what it had. Beside a working certificate clients notice nothing; in place of the working key, that replica stops serving the name. A key of another certificate is accepted. If that certificate is the one served, both replicas fail new TLS connections to its names until that object is deleted and the certificates are reloaded. Connections that are already open survive all of this.

`bun apps/stalwart/tests/probe-stalwart-reload.mts` checks this on two disposable replicas with the test image.

### Alerts

Each replica checks the plan's alerts every five minutes and reports a condition once, until it has cleared. A restart reports it again. The queue and memory values are up to five minutes old, so those alerts can take ten minutes. The store, calendar and encryption alerts count since the replica started and never clear: each reports once per run and nothing after it. They report the first error, except for PostgreSQL: a takeover to the other database copy gives up to a few hundred errors and a lost database at least 300 a minute, so that alert starts above 2000. Stalwart runs alerts only with an Enterprise licence.

Email alerts wait in the queue they report on. The queue, delivery, store and memory alerts therefore also go straight to Discord over HTTPS, with the affected component, the metric's value and its threshold. Every Discord alert belongs to one replica and names it. Both count the same queue, which rarely holds more than one message; scheduled mail counts too. A reports it above 10 messages and B above 20, so that a growing backlog is also reported while A is down. A replica sends at most four messages per check. If Discord is unreachable or refuses a message for its rate limit, the next check sends it again as long as the condition holds; any other refusal, such as a deleted webhook, is only logged as `telemetry.alert-error`. Discord gets no message when a condition clears, and a stall that comes and goes is reported each time. Alerts come from Stalwart itself, so a complete outage sends none and needs monitoring from outside.

Write conditions as `metric('queue.count') > 10`. Stalwart also accepts `"queue.count" > 10`, but reads the quoted name as zero. A replica that delivers mail its peer queued can take its own `queue.count` below zero until the next count, which reads as an enormous number, so queue conditions also have an upper limit. The replica that queued it keeps counting it just as long, so a burst of more than ten messages that its peer delivers can raise a false alert. The delivery alert counts every delivery in progress, local ones included, against Stalwart's default of 50 slots for remote mail per replica.

Stalwart takes a webhook address only as text. The Deployment's `render` step fills it in from the [`stalwart-discord` Secret](../../.zeabur/prerequisites/README.md#apply-the-stalwart-settings); without that Secret the Discord alerts are left out and the email alerts stay. The address is then stored in Stalwart's database, where administrators and the plan's key can read it. `bun apps/stalwart/tests/probe-stalwart-alerts.mts` checks delivery to a local mock while mail is down and needs a trial licence.

## Mailbox provisioning and operator access

The API's `/api/health/mail-policy` and `/api/health/mail-key-expiry` probes report the shared hourly mailbox metadata scan, not key renewal or mail delivery availability. An interrupted scan retries after five minutes while retaining the last successful pass for at most three hours; failed retries never extend that window. A complete directory cycle must also be less than seven days old. Observed policy drift and expired or soon-expiring keys fail their respective probes immediately, even during an incomplete scan. Use `/api/health/mail-jmap` for API-to-mail-server reachability.

Mailbox JMAP uses the account owner's OAuth bearer. The plan's first-party `solace-mail-bridge` client retains the account's permissions, including encryption setup. The API uses a separate `STALWART_PROVISION_TOKEN` bound to the scoped `solace-provisioner` role for provisioning.

Stalwart signs `message-ingest.ham` deliveries with `STALWART_WEBHOOK_SECRET`. After verifying the signature, the API links `data.accountId` to the mailbox owner and uses `data.id` as the JMAP Email ID for push notifications. The outer `id` identifies the telemetry event and `data.documentId` identifies a storage record. Neither can open the message.

For connected clients, deliveries and live JMAP events share one sync queue per mailbox. Multiple events arriving together trigger one sync, even when push is muted. Without a local subscriber the webhook only checks push headers by default.

With `MAIL_RECEIPT_POLLING=true`, the API also files invitations from offline deliveries. Filing from the webhook leaves the shared sync cursor untouched, while the check below advances it. Clients count from their own JMAP states, so neither hides a change from them. Stalwart drops undelivered webhook batches after five minutes. To recover missed changes, the same opt-in enables a check on startup and every five minutes. Each mailbox with saved state gets one request containing both `Email/changes` and `Mailbox/changes` under the owner's token.

Open the Stalwart UI through the web `/admin` page. The Solace session cookie stays on the API host, so the mail host gets its own proof:

1. `/admin` redirects to the API's `/api/mail/admin`. It checks for a live Solace session, the existing passkey requirements and an opaque user ID in `STALWART_ADMIN_USER_IDS`, and sends the browser to the login page when a sign-in or passkey is missing.
2. The API redirects to `STALWART_ADMIN_URL` with a random hand-off. It works once, for 60 seconds, and only its digest is stored.
3. The public gateway trades the hand-off at the private authorizer for `__Host-solace-mail-admin`, a signed cookie for the mail host that lasts an hour, and redirects to `/admin/` without the hand-off.
4. The gateway asks the authorizer about that cookie on every request. It stops working as soon as the Solace session ends, the user leaves the list or the account gains a passkey this session has not proved. Stalwart never receives it.

Opening `/admin/` on the mail host without the cookie starts at step 1. Other paths answer 404, also once the hour is over: reload `/admin/` for a new cookie. Stalwart still requires its own admin login.

Configure the private authorizer with `SOLACE_ADMIN_AUTH_URL`, set the same server-only `STALWART_ADMIN_GATE_KEY` on the API and gateway, set `STALWART_ADMIN_URL` on the API, and set `SOLACE_ADMIN_LOGIN_URL` on the gateway to the website's `/login`, beside which it finds `/admin`. The gateway fails closed when authorization is unavailable. Public JMAP and monitoring have their own paths.
