# Solace mail VPSs

| Kubernetes worker | Public MX and outbound EHLO | Priority | Stalwart node |
| --- | --- | --- | --- |
| `webdock-mail` | `mx.solace.onl` | 10 | `mail-a.solace.internal` |
| `servury-1` | `mx2.solace.onl` | 20 | `mail-b.solace.internal` |

After DNS or certificate changes, run `bun scripts/probe-solace-edge.ts` from the repository root to verify public HTTPS and both MX hosts’ SMTP STARTTLS.

Each host runs `k3s-agent`, a Stalwart replica and the host SMTP listener. Internet MTAs connect to HAProxy on TCP port 25. HAProxy forwards the original client address in one PROXY v2 header and passes the SMTP session through to Stalwart, which presents the STARTTLS certificate. The MX listener prefers its local replica and can use the peer. The secondary HAProxy config is `/etc/haproxy/solace-mx2.cfg`; discover the active config from the host's systemd unit before editing. Backend pod addresses can change on rescheduling. Any stable replacement targets must preserve the local-first order and the PROXY v2 contract.

Both MXs check JMAP discovery on each gateway's PROXY v2 health listener at port 18080. The [Stalwart rollout hook](../../../.zeabur/solace-mail/gateway/rollout/kustomization.yaml) closes that listener 18 seconds before shutdown so each MX can move new sessions to the peer. Keep the host health-check interval and failure threshold short enough to mark the draining gateway down within that window.

## Direct delivery

The [Stalwart plan](../../../.zeabur/solace-mail/stalwart-config/plan.ndjson) selects the built-in `local` route for local recipients and `mx` for everyone else. Either replica can deliver queued mail. The connection strategy uses the delivering node's `STALWART_HOSTNAME` to select the public EHLO name above. Keep the node placement, public egress IP, forward and reverse DNS and SPF authorization aligned. The inbound MX priority does not select an outbound worker.

The [network policy](../../../.zeabur/prerequisites/networking/solace-mail.yaml) permits public IPv4 SMTP from the Stalwart pods. The isolated development stack retains its blackhole route. Only the disposable delivery probe replaces it, inside a private network with synthetic DNS.

### Moving an existing installation off host relays

1. Save the current outbound strategy, gateway revision and network policy. Check that the built-in `mx` route exists. Update the scoped configuration key to match [api-key.json](../../../.zeabur/solace-mail/stalwart-config/api-key.json) using the [operator procedure](../../../.zeabur/prerequisites/README.md#apply-the-stalwart-settings).
2. Before rolling the gateways, allow the new TCP/25 rule alongside the existing relay rules. Check each worker's public source IP and STARTTLS against a controlled MX. Apply the plan's connection and outbound strategies and reload both replicas. Keep the existing TLS and retry policies.
3. Check direct MX lookup, delivery and queue depth. A test to `probe@example.invalid` from an authorized mailbox should produce one local delivery report. Check successful delivery separately with a controlled receiving mailbox. Verify the old relay queues are empty before removing relay access and rolling the gateways. Never discard queued mail.
4. If direct delivery fails, restore the previous network access, gateway listeners and their certificate mounts first. Check relay readiness, restore the saved routing and connection settings, reload both replicas and verify the queue drains. Keep the deployed plan consistent with the restored settings.

## Verify

On each VPS, inspect `haproxy`, `k3s-agent` and the Stalwart replica. Independently verify public SMTP from outside the VPSs.

```sh
for mx in mx.solace.onl mx2.solace.onl; do
  openssl s_client -brief -starttls smtp -connect "$mx:25" \
    -servername "$mx" -verify_hostname "$mx" -verify_return_error </dev/null
done
```

Confirm both MX records and priorities. A successful handshake verifies the public listener and certificate. Test local-backend recovery and failover separately when making routing changes.

To audit hybrid capability, repeat each STARTTLS command with `-tls1_3 -groups X25519MLKEM768`, then `-tls1_3 -groups X25519`, bounding each probe with `timeout 20s`. Record the group, cipher, verification result and endpoint role; do not submit mail or retain payloads. Inbound STARTTLS does not establish the algorithms used for outbound SMTP. The remaining checks are tracked in [the cryptographic policy](../../../docs/crypto-policy.md#transport-evidence-2026-12-04).
