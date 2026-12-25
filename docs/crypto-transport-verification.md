# Repeatable transport verification

Supports [#288](https://github.com/IIRoan/solace/issues/288) and [#292](https://github.com/IIRoan/solace/issues/292). Read [crypto-policy.md](crypto-policy.md) for the existing inventory and dated observations. The probe supplies repeatable **endpoint-capability** evidence only; it does not close either issue, deploy a policy, measure an application connection or establish PQ-only security. The [closure evidence](#closure-evidence-for-292) lists what has been measured on real clients and what has not.

## Authorized endpoint probes

Use `bun scripts/crypto-transport-cli.ts` from the repository root, with a trusted OpenSSL 3.5+ installation supporting `X25519MLKEM768` on `PATH`. OpenSSL brief-output formats vary: an unrecognized format fails closed. Pin and record the actual client version privately with the evidence; a version number alone is not evidence of negotiation. No dependencies or root package scripts are added.

The following are templates using reserved example domains, **not commands to run against production without authorization**:

```sh
bun scripts/crypto-transport-cli.ts --role api --service https \
  --host api.example.com --port 443 --server-name api.example.com

bun scripts/crypto-transport-cli.ts --role mx --service smtp \
  --host mx.example.com --port 25 --server-name mx.example.com --timeout-ms 10000

bun scripts/crypto-transport-cli.ts --role database --service postgres \
  --host database-rw.example.com --port 5432 \
  --server-name database-rw.example.com --ca-file /operator/ca.crt
```

Inputs are required role, service, DNS connection host, port and certificate DNS identity. Supported roles are `web`, `api`, `mail-https`, `mx`, `database`, `apns`, `storage`, `backup`; `mx` requires SMTP, `database` requires PostgreSQL, and other roles require HTTPS. Connection host and certificate identity can differ for a private Service but must both be explicit. IP literals, URLs, paths, credentials, query strings, option-like hosts, malformed DNS labels and unknown options/properties are rejected. Only an absolute path to a **public CA certificate** is accepted as `--ca-file`; never supply a client key or Secret bundle. No endpoints are discovered or scanned automatically.

Every invocation attempts two independent TLS 1.3 handshakes, sequentially: one offering only `X25519MLKEM768`, then one offering only `X25519`. Each requires chain and hostname verification with SNI. Without `--ca-file`, OpenSSL uses its compiled default trust locations; inherited trust environment overrides and custom OpenSSL configuration are not used. With `--ca-file`, default CA directories/stores are disabled, restricting trust to that file. Inspect the public CA and identity through the authorized operator process, never by bypassing verification or copying server private keys.

`https` performs only the TLS handshake, with no HTTP request or authorization. `smtp` uses OpenSSL's SMTP greeting/EHLO/STARTTLS negotiation, without AUTH, MAIL or message submission. `postgres` sends the PostgreSQL SSLRequest and performs TLS, without a startup/authentication message or SQL. These are protocol-specific network interactions, not zero-impact operations: peers may log connection metadata. The PostgreSQL mode measures STARTTLS-style SSLRequest, **not PostgreSQL 18 direct TLS/ALPN or an HAProxy application's upstream route**. A denied network path or authentication-independent server policy can prevent a measurement.

There is no shell, user-supplied OpenSSL option, client credential, TLS key log, HTTP payload, packet capture or raw diagnostic output. Child environment contains only the executable path, fixed locale and disabled OpenSSL config. Standard input is closed. Each child has a 10-second default deadline (`--timeout-ms` 100–20000), a 32 KiB combined stdout/stderr ceiling, and is killed on timeout/overflow; captured data is discarded in those cases. The CLI runs at most two children, so the configured handshake budget is at most 40 seconds in total, plus local process startup/termination. Do not wrap it in retries or unbounded endpoint loops.

Use a trusted local OpenSSL binary and CA installation. This is not a sandbox for malicious executables or a server-side user-URL fetcher; do not expose it as an unauthenticated service. Run it from an authorized host with access to the intended service, without production credentials in its shell environment.

## Output and interpretation

Only the caller-selected role/service, fixed offers, negotiated allowlisted algorithms and generic outcomes are emitted as one JSON object. No endpoint, certificate subject/issuer, CA path, session identifier/ticket, banner, raw error or user data is printed. The envelope contains `schemaVersion: 1`, `evidence: "endpoint-capability"` and `applicationMeasurement: false`. Each verified result contains the actual group, TLS version, cipher and handshake signature type; the latter is **not** a certificate-chain signature inventory. TLS AES-256 alone proves neither a hybrid exchange nor PQ authentication.

| Outcome                                       | Meaning / next step                                                                                                                                                                                                                 |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `verified`                                    | Exit status zero, explicit `Verification: OK`, TLS 1.3, the offered group actually selected, and recognized cipher/signature fields. This specific probe completed.                                                                 |
| `probe-failed`                                | Nonzero child exit, including certificate rejection, unavailable local group/provider, protocol rejection or network failure. Does not distinguish or prove remote lack of support. Investigate privately; never attach raw output. |
| `verification-unconfirmed`                    | Missing/failed verification evidence. Never count as a successful handshake.                                                                                                                                                        |
| `unrecognized-negotiation`                    | Missing, duplicate, contradictory or unsupported negotiation fields, wrong group, version or algorithm. Review the pinned client's format using synthetic offline fixtures.                                                         |
| `timeout`, `output-limit`, `execution-failed` | Bounded execution did not yield usable evidence. No support conclusion.                                                                                                                                                             |
| `invalid-configuration-or-execution`          | CLI configuration/setup failed before a report was available. No inputs or underlying exception are printed.                                                                                                                        |

CLI exit is zero only when **both** probes verify; otherwise it is nonzero. Read the individual results: a hybrid success plus classical failure is not proof of a universal PQ-only policy, and a hybrid failure is not proof of classical-only service. Both succeeding demonstrates classical acceptance for this listener/client at this observation, not an actual application fallback event. In particular this forced-offer test does not measure default group preference, downgrade resistance, the worker, browser, MTA, database pool, installed app or storage SDK. An OpenSSL endpoint probe cannot be relabelled as any of those measurements.

Keep an access-controlled evidence ledger mapping the generic report to its real endpoint, role, observation time, vantage point, trust/hostname-verification method and exact trusted probe version. A public issue can retain role, algorithms and generic outcome, with a private evidence reference and owner. Do not infer identity or coverage from the role alone. Repeat after relevant listener/client/trust changes; point-in-time evidence expires as configurations change.

## Closure evidence for #292

State on 2026-12-23. The endpoint probe above supplies none of it, even when it verifies. "Measured" means a real client on a real connection; everything measured so far ran in disposable environments. In production only the TLS version and cipher of database sessions were counted, on 2026-12-04; no group has been.

| Gate / owner | Measured so far | Still required |
| --- | --- | --- |
| Application transport / application and platform owners | The groups of Stalwart to PostgreSQL through the gateway, the API and the worker to PostgreSQL, and a standby's replication connection, and the first TLS flight of the HTTPS clients: see [application TLS clients](crypto-policy.md#application-tls-clients) and [the CloudNativePG measurement](crypto-policy.md#direct-postgresql-tls-from-stalwart-2026-12-23). | One capture per deployed path: browser, API, worker, Stalwart and backup uploader. For the HTTPS clients also a rejected CA and hostname and the classical fallback, with synthetic traffic in an isolated environment. Record artifact, source and destination roles, negotiated group, TLS version, cipher and trust policy. The plaintext hops in the [internal paths table](crypto-policy.md#controlled-internal-paths) stay open until they carry TLS. |
| Installed native / release owner | Nothing. | For Calendar and Mail: signed version and build, native runtime, physical device and iOS version, and the group for API, JMAP, attachment and notification-extension requests, with invented accounts. Include an iOS version before 26, a rejected CA and the classical fallback. iOS documentation, a Mac diagnostic, Hermes tests or an OpenSSL probe do not count. |
| Storage / platform owner | Nothing. The disks are not encrypted, and K3s's documented default is in the [storage section](crypto-policy.md#storage-wrapping-and-backups). | Cipher and key size of every active and retained volume (XTS halves the stated key), where the wrapping key lives, and K3s Secret encryption with existing Secrets rewritten. Class names, `encrypted: true` or a mounted volume are not proof. |
| Backups / platform and storage-provider owners | Nothing. | Group negotiated by the real uploader, recovery-key custody, deletion and retention for every backup path, and an isolated restore of synthetic data with separately kept keys. |
| Provider authentication / provider and security owners | Published support with sources and dates: [provider table](crypto-policy.md#provider-and-native-closure-gates). | The event named in each row, then a sandbox or external-verifier test. No invented algorithms or protocol forks. |
| External delivery and management routes / mail and platform owners | Published support of the large mail providers, same table. | Outbound SMTP negotiation with synthetic mail to controlled recipients. Actual mechanism, preshared-key custody and recovery of every WireGuard and Cloudflare route. |

Do not store credentials, content, packet captures, TLS session keys, private keys or raw process output in Git or issue comments. Do not close #292 or claim a repo-wide PQ-only transport, authentication, disk or backup guarantee until these gates are verified.

## Read-only production checks

**Nothing here has been run in production.** The database commands were tried against a disposable server. Each command needs the owner's authorization first. They change no setting and print no keys or content; keep the output private and publish only roles, algorithm names and outcomes.

Current database sessions, for `app-database` and `mail-database`. Proves whether any client is connected without TLS right now; it does not show the group. A session that is still starting is left out, because PostgreSQL does not know yet whether it uses TLS.

```sh
primary=$(kubectl -n solace-mail get cluster mail-database -o jsonpath='{.status.currentPrimary}')
kubectl -n solace-mail exec "$primary" -c postgres -- psql -U postgres -Atc \
  "SELECT coalesce(s.ssl, false), s.version, s.cipher, count(*) FROM pg_stat_activity a LEFT JOIN pg_stat_ssl s USING (pid) WHERE a.client_addr IS NOT NULL AND a.state IS DISTINCT FROM 'starting' GROUP BY 1, 2, 3"
```

Whether the API and worker are configured to verify the database's identity. Prints only the mode. It looks only for `sslmode` in lower case, because the worker replaces any other spelling with `require`. "not set" means the driver's default (`prefer` for the API, `require` for the worker), which checks no certificate; no output means the Secret could not be read. A running pod keeps the value it started with, so check that it is newer than the Secret's last change.

```sh
kubectl -n solace-mail get secret app-postgres-url -o jsonpath='{.data.DATABASE_URL}' | base64 -d |
  awk '{ sub(/^[^?]*/, "") } match($0, /[?&]sslmode=[a-z-]+/) { print substr($0, RSTART + 1, RLENGTH - 1); next } { print "not set" }'
```

The group one client negotiates with the database. Run it as root on the primary's node, once for each client: API, worker, both Stalwart pods and the standby. `client` is that pod's address and `server` the primary's (`kubectl -n solace-mail get pods -o wide`). `0x11ec` or 4588 is X25519MLKEM768 and `0x001d` or 29 is X25519. Version `0x0304` without a group is a retry request, whose answer follows on the next line. No line proves nothing: pooled connections show up only when they reconnect, and the filter reads IPv4 only.

```sh
hello='tcp[(tcp[12] >> 4) * 4] = 22 and tcp[(tcp[12] >> 4) * 4 + 5] = 2'
timeout 3600 tcpdump -i any -U -w - "src host $server and dst host $client and $hello" |
  tshark -r - -l -d tcp.port==1-65535,tls -Y 'tls.handshake.type == 2' -T fields \
    -e tls.handshake.extensions_key_share_group -e tls.handshake.extensions.supported_version -e tls.handshake.ciphersuite
```

The `hello` filter passes only the packet with the server's side of the handshake, so no query reaches the tools, and the pipe keeps it off the disk. Do not point `tshark` at the interface itself: it writes everything it captures to a temporary file.

The same command proves two other clients, each on its own node: APNs with the worker's address as `client` and `src net 17.0.0.0/8 and src port 443` instead of `src host $server`, while the worker sends a push; and backups with the Storj gateway's address as `client` and no source, during a backup. For backups add `-e ip.src` and count only addresses that belong to Storj. If no line appears during a whole backup, ask Storj what protects the upload; it may not be TLS over TCP.

Volume encryption, as root on each node. Proves cipher and key size without printing a key; 256 bits with `xts` is AES-128, 512 bits is AES-256.

```sh
for map in $(dmsetup ls --target crypt | cut -f1); do cryptsetup status "$map" | grep -E 'type|cipher|keysize'; done
```

Secrets at rest, as root on the control plane. Proves whether K3s encrypts them and whether key rotation finished.

```sh
k3s secrets-encrypt status
```

Preshared keys on every WireGuard peer, as root on each node. Prints only the interface and whether a key is set.

```sh
wg show all preshared-keys | awk '{print $1, ($NF == "(none)" ? "no preshared key" : "preshared key")}'
```

Visitors to proxied hostnames: the `ClientTLSKeyExchangeGroup` field of the zone's HTTP request logs in Cloudflare. It says nothing about the hosts with DNS-only records, which [the mail README](../apps/stalwart/README.md) lists.

Installed iPhone apps, on a Mac with the device attached, with a TestFlight build and an invented account. Close every other app and test Calendar and Mail one after the other: start the app cold, and in Mail open a message with an attachment. For the notification extension, close Mail from the app switcher, wait until its connections are gone and then send it a message; only the extension can answer that push.

```sh
rvictl -s <device UDID>
sudo tcpdump -i rvi0 -U -w - 'port 443 and host api.solace.onl' |
  tshark -r - -l -Y 'tls.handshake.type == 1 || tls.handshake.type == 2' \
    -T fields -e tcp.stream -e udp.stream -e tls.handshake.type -e tls.handshake.extensions_server_name \
    -e tls.handshake.extensions_key_share_group
rvictl -x <device UDID>
```

Lines with the same first number belong to one connection; the number is in the second column for HTTP/3. Type 1 is what the phone offers, type 2 what the server chose. The capture does not name the app, so write down the action that opened each connection and repeat any that did not follow directly from one.
