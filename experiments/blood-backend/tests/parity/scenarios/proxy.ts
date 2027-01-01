// The JMAP relay's own answers and the notification preview. Answers of a mailbox are compared by the suite and `tests/integration/proxy.test.ts`.
import type { Scenario } from "../harness"

const RELAY = "/api/mail/jmap"
const json = { "content-type": "application/json" }

export const relay: Scenario = {
  name: "relay",
  async run(world) {
    const guest = world.guest()
    const bearer = { authorization: "Bearer unknown" }
    for (const path of ["/.well-known/jmap", "/jmap/session", "/jmap/", "/jmap/eventsource/?types=*&closeafter=no&ping=30", "/jmap/download/a/b/name.txt?accept=text%2Fplain"]) {
      await guest.get(`${RELAY}${path}`, { label: `${path}: no token` })
      await guest.get(`${RELAY}${path}`, { headers: bearer, label: `${path}: a token nobody has` })
      await guest.call("HEAD", `${RELAY}${path}`, { headers: bearer, label: `${path}: only the headers` })
    }
    for (const path of ["", "/", "/admin", "/api/principal", "/jmapx", "/jmap/ws", "/jmap/unknown", "/.well-known/oauth-authorization-server", "/jmap/upload", "/jmap/download/a", "/jmap/%2e%2e/api", "/jmap//session", "/jmap/session/"]) {
      await guest.get(`${RELAY}${path}`, { headers: bearer, label: `the path ${path}` })
      await guest.post(`${RELAY}${path}`, { headers: { ...bearer, ...json }, raw: "{}", label: `a call to ${path}` })
    }
    for (const authorization of ["Basic YTpi", "bearer unknown", "Bearer", "Bearer ", "Token x"]) await guest.post(`${RELAY}/jmap/`, { headers: { ...json, authorization }, raw: "{}", label: `authorization ${authorization}` })
    const call = JSON.stringify({ using: ["urn:ietf:params:jmap:core"], methodCalls: [["Core/echo", {}, "e"]] })
    await guest.post(`${RELAY}/jmap/`, { headers: { ...json, ...bearer }, raw: call, label: "a call with a token nobody has" })
    await guest.post(`${RELAY}/jmap/`, { headers: { ...json, ...bearer }, raw: "x".repeat(4_600_000), label: "a call over the limit" })
    await guest.post(`${RELAY}/jmap/upload/a/`, { headers: bearer, raw: new Uint8Array(64), label: "an upload with a token nobody has" })
    await guest.post(`${RELAY}/jmap/`, { headers: { ...json, ...bearer, "x-solace-encryption-version": "1" }, raw: call, label: "a client of an older encryption format" })
    for (const method of ["PUT", "PATCH", "DELETE"]) await guest.call(method, `${RELAY}/jmap/`, { headers: { ...json, ...bearer }, raw: "{}", label: `${method} on the API` })
    for (const origin of ["http://localhost:4100", "https://evil.example"]) {
      await guest.call("OPTIONS", `${RELAY}/jmap/`, { headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": "authorization, content-type" }, label: `preflight from ${origin}` })
      await guest.post(`${RELAY}/jmap/`, { headers: { ...json, ...bearer, origin }, raw: call, label: `a call from ${origin}` })
    }
    // Signed in, the session's cookie must open nothing that the token does not.
    const ada = await world.account("ada")
    await ada.get(`${RELAY}/jmap/session`, { label: "a session without a token" })
    await ada.get(`${RELAY}/jmap/session`, { headers: bearer, label: "a session with a token nobody has" })
  },
}

export const preview: Scenario = {
  name: "preview",
  async run(world) {
    const [ada, bob] = [await world.account("ada"), await world.account("bob")]
    const token = "ef".repeat(32)
    const device = { bundleId: "onl.solace.mail", environment: "production", platform: "ios", token }
    const grantOf = async (label: string) => String((await ada.post("/api/push/mail-preview-authorization", { body: { token }, label })).body?.token ?? "")
    await grantOf("before the device registers")
    await ada.put("/api/push/devices", { body: device })
    const grant = await grantOf("a credential")

    const job = async (name: string, owner = ada, changes: Record<string, unknown> = {}) => {
      const row = { id: world.id(name), user_id: owner.userId, kind: "new_mail", channel: "push", payload: { kind: "new_mail", emailId: name, accountId: "a1" }, status: "pending", attempts: 1, updated_at: new Date(), ...changes }
      await world.sql`INSERT INTO notification_job ${world.sql(row)}`
      return row.id
    }
    const read = (label: string, notificationJobId: string, credential = grant, body: object = {}) =>
      world.guest().post("/api/push/mail-preview", { headers: { authorization: `Bearer ${credential}` }, body: { notificationJobId, ...body }, label })
    const plain = await job("plain")
    await read("an account without a mailbox", plain)
    await read("an unknown job", world.id("unknown"))
    await read("someone else's job", await job("theirs", bob))
    await read("a job never attempted", await job("fresh", ada, { attempts: 0 }))
    await read("an old job", await job("old", ada, { created_at: new Date(Date.now() - 25 * 3_600_000) }))
    await read("a reminder", await job("reminder", ada, { kind: "event_reminder" }))
    await read("an email", await job("email", ada, { channel: "email" }))
    await read("a job with a broken payload", await job("broken", ada, { payload: { kind: "new_mail" } }))
    await read("an unknown member", plain, grant, { emailId: "e1" })
    await read("a malformed id", "no id")
    for (const [name, credential] of [["tampered", `${grant}x`], ["cut", grant.slice(0, -4)], ["foreign", "sample"], ["empty", ""], ["another version", grant.replace("np1.", "np2.")]] as const) await read(`a credential that is ${name}`, plain, credential)
    await ada.post("/api/push/mail-preview", { body: { notificationJobId: plain }, label: "a session instead of a credential" })
    await world.guest().get("/api/settings", { headers: { authorization: `Bearer ${grant}` }, label: "the credential on another route" })
    await world.guest().post(`${RELAY}/jmap/`, { headers: { ...json, authorization: `Bearer ${grant}` }, raw: "{}", label: "the credential on the relay" })

    await world.sql`UPDATE push_device SET is_enabled = false`
    await read("a disabled device", plain)
    await world.sql`UPDATE push_device SET is_enabled = true`
    await bob.put("/api/push/devices", { body: device, label: "the device changes hands" })
    await read("a device that changed hands", plain)
    await ada.put("/api/push/devices", { body: device, label: "and back" })
    await ada.post("/api/auth/sign-out", { body: {} })
    await read("a session that ended", plain)
  },
}
