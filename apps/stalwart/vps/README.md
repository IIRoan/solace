# Solace mail VPSs

| Kubernetes worker | Public MX | Priority | Outbound relay units |
| --- | --- | --- | --- |
| `webdock-mail` | `mx.solace.onl` | 10 | `postfix`, `solace-primary-relay` |
| `webdock-1` | `mx2.solace.onl` | 20 | `solace-exim-relay`, `solace-standby-relay` |

After DNS or certificate changes, run `bun scripts/probe-solace-edge.ts` from the repository root to verify public HTTPS and both MX hosts’ SMTP STARTTLS.

Each host runs `k3s-agent`, a Stalwart replica and the host SMTP listener. Internet MTAs connect to HAProxy on TCP port 25. HAProxy forwards the original client address in one PROXY v2 header and passes the SMTP session through to Stalwart, which presents the STARTTLS certificate. The MX listener prefers its local replica and can use the peer. The secondary HAProxy config is `/etc/haproxy/solace-mx2.cfg`; discover the active config from the host's systemd unit before editing. Backend pod addresses can change on rescheduling. Any stable replacement targets must preserve the local-first order and the PROXY v2 contract.

Both MXs check JMAP discovery on each gateway's PROXY v2 health listener at port 18080. The [Stalwart rollout hook](../../../.zeabur/solace-mail/gateway/rollout/kustomization.yaml) closes that listener 18 seconds before shutdown so each MX can move new sessions to the peer. Keep the host health-check interval and failure threshold short enough to mark the draining gateway down within that window.

The outbound relay units deliver from the Webdock hosts. Keep relay listeners private. HTTPS for API, JMAP, admin and discovery follows the [public Traefik ingress](../README.md#request-paths).

## Primary relay delivery reports

The [Postfix return route](postfix-return-route.patch) is an operator-applied change on `webdock-mail`. The secondary uses Exim. Merging this patch does not change either host.

- The authenticated submission service on port 2525 checks the recipient domain before accepting responsibility for the message. An unknown domain gets a permanent SMTP error, so Stalwart generates the delivery report for the sender. A temporary DNS failure still defers delivery.
- For failures **after** acceptance, Postfix sends reports for `solace.onl` to HAProxy on `127.0.0.1:10025`. An ordinary MX lookup points back to Postfix's host and loses the report with `5.4.6`. The private listener uses the same backend as public SMTP. Its PROXY v2 destination port must be 25 because Stalwart treats port 10025 as submission and requires authentication. Stalwart still checks authentication and spam. An unsigned relay report can land in Junk.

### Apply and verify

On the primary, check the active HAProxy file and the Postfix service overrides. Stop if port 10025 is occupied, `transport_maps` is set or `parent_domain_matches_subdomains` includes `transport_maps`. Review any drift before applying. Stage copies of the three active files in a root-only directory. Run as root with the reviewed patch at an absolute path in `PATCH`.

```sh
set -eu
umask 077
stage=$(mktemp -d /var/backups/solace-postfix-return-XXXXXXXX)
cd "$stage"
mkdir original
(cd / && cp -a --parents etc/haproxy/haproxy.cfg etc/postfix/main.cf etc/postfix/master.cf "$stage/original/")
cp -a original candidate
cd candidate
git apply --no-index "$PATCH"
haproxy -c -f etc/haproxy/haproxy.cfg
postconf -c "$PWD/etc/postfix" -Ph 127.0.0.1:2525/inet/smtpd_recipient_restrictions
postmap -q solace.onl "$(postconf -c "$PWD/etc/postfix" -h transport_maps)"
git apply --no-index --reverse "$PATCH"
diff -qr ../original/etc etc
git apply --no-index "$PATCH"
```

Confirm the map returns `smtp:[127.0.0.1]:10025` for `solace.onl` and no entry for `mx.solace.onl` or `example.invalid`. Check the live files still match the originals. Preserve their ownership and modes when installing the candidate files. Install the HAProxy file first, reload HAProxy and verify that only loopback listens on 10025. Check STARTTLS before installing the two Postfix files.

```sh
ss -H -ltn 'sport = :10025'
curl --noproxy '*' --max-time 10 --ssl-reqd --connect-to '::127.0.0.1:10025' --request NOOP smtp://mx.solace.onl/probe.solace.onl
```

After installing the Postfix files, run `postfix check`, then `systemctl reload postfix`. Check the public edge as described below. From an authorized test mailbox, send to `logo-test@example.invalid`. Confirm a permanent recipient rejection, a Stalwart delivery report and local Inbox delivery. A relay acceptance alone does not establish delivery. Avoid logging message contents or mailbox addresses.

To roll back, restore the two original Postfix files, check and reload Postfix, then restore the original HAProxy file, check it with `haproxy -c -f /etc/haproxy/haproxy.cfg` and reload HAProxy. Compare all three files to the backup and repeat the edge checks. Reports already discarded by Postfix cannot be replayed.


## Verify

On the respective VPS, inspect `haproxy`, `k3s-agent` and the relay units in the table. Independently verify public SMTP from outside the VPSs:

```sh
for mx in mx.solace.onl mx2.solace.onl; do
  openssl s_client -brief -starttls smtp -connect "$mx:25" \
    -servername "$mx" -verify_hostname "$mx" -verify_return_error </dev/null
done
```

Confirm both MX records and priorities. A successful handshake verifies the public listener and certificate. Test local-backend recovery and failover separately when making routing changes.

To audit hybrid capability, repeat each STARTTLS command with `-tls1_3 -groups X25519MLKEM768`, then `-tls1_3 -groups X25519`, bounding each probe with `timeout 20s`. Record the group, cipher, verification result and endpoint role; do not submit mail or retain payloads. Inbound STARTTLS does not establish the algorithms used by Stalwart-to-relay mTLS or Internet SMTP egress. Their remaining verification gates are tracked in [the cryptographic policy](../../../docs/crypto-policy.md#transport-evidence-2026-12-04).
