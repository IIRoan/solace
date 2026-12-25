// Routes for operators and monitors: the gate in front of Stalwart's admin pages and the health of mail maintenance.
import { ADMIN_OWNER, SECRETS } from "../../../scripts/lib"
import type { Client, Scenario } from "../harness"

const ACCESS = "/api/internal/stalwart/admin-access"

export const operators: Scenario = {
  name: "operators",
  async run(world) {
    const ask = (client: Client, label: string, headers: Record<string, string> = {}) => client.get(ACCESS, { headers: { "x-solace-admin-gate": SECRETS.adminGate, "x-real-ip": "203.0.113.11", ...headers }, label })
    const [owner, other, guest] = [await world.account("owner"), await world.account("other"), world.guest()]
    // The allowlist names a fixed id, and every reference to a user follows it.
    await world.sql`UPDATE "user" SET id = ${ADMIN_OWNER} WHERE id = ${owner.userId}`
    await ask(guest, "gate: signed out")
    await ask(other, "gate: not on the list")
    await ask(owner, "gate: the owner")
    await ask(owner, "gate: a wrong key", { "x-solace-admin-gate": "wrong" })
    await ask(owner, "gate: no key", { "x-solace-admin-gate": "" })
    await ask(owner, "gate: no usable address", { "x-real-ip": "invalid" })
    await world.sql`INSERT INTO passkey (id, name, "publicKey", "userId", "credentialID", counter, "deviceType", "backedUp", "createdAt") VALUES (${world.id("passkey")}, 'Key', 'key', ${ADMIN_OWNER}, ${world.id("credential")}, 0, 'singleDevice', false, now())`
    await ask(owner, "gate: a passkey account without step-up")
    await world.sql`DELETE FROM passkey WHERE "userId" = ${ADMIN_OWNER}`
    await owner.post("/api/auth/sign-out", { body: {} })
    await ask(owner, "gate: after signing out")
    for (let i = 0; i < 240; i++) await fetch(`${world.url}${ACCESS}`, { headers: { "x-solace-admin-gate": SECRETS.adminGate, "x-real-ip": "2001:db8:1::1" } })
    await ask(guest, "gate: over the limit", { "x-real-ip": "2001:db8:1::1" })
    await ask(guest, "gate: another address", { "x-real-ip": "2001:db8:ffff::1" })

    const now = "floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint"
    const states: [string, string][] = [
      ["nothing checked yet", "incomplete = true, drift = false, near_expiry = false, last_pass_at = NULL, last_cycle_at = NULL"],
      ["fresh", `incomplete = false, last_pass_at = ${now}, last_cycle_at = ${now}`],
      ["a key expires soon", "near_expiry = true"],
      ["an unfinished pass", "incomplete = true"],
      ["drift", "incomplete = false, near_expiry = false, drift = true"],
      ["no recent pass", "drift = false, last_pass_at = 0"],
      ["no recent cycle", `last_pass_at = ${now}, last_cycle_at = 0`],
    ]
    for (const [state, change] of states) {
      await world.sql.unsafe(`UPDATE mail_policy_monitor SET ${change}`)
      for (const route of ["mail-policy", "mail-key-expiry"]) await guest.get(`/api/health/${route}`, { label: `${route}: ${state}` })
    }
    for (let i = states.length; i < 30; i++) await fetch(`${world.url}/api/health/mail-policy`)
    await guest.get("/api/health/mail-policy", { label: "mail-policy: over the limit" })
    await guest.get("/api/health/mail-key-expiry", { label: "mail-key-expiry: its own limit" })
    // The instants above are this scenario's own, not something a backend stored.
    await world.sql`UPDATE mail_policy_monitor SET last_pass_at = NULL, last_cycle_at = NULL`
  },
}
