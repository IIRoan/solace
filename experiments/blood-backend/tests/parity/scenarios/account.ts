import { type Scenario, type World, authKey } from "../harness"
import { planner, sealed } from "./calendars"

export const settings: Scenario = {
  name: "settings",
  async run(world) {
    const ada = await world.account("ada")
    const bob = await world.account("bob")
    await ada.get("/api/settings", { label: "defaults" })
    await ada.put("/api/settings", { body: { timezone: "America/New_York", timeFormat: "12h", emailNotifications: false }, label: "the readable settings" })
    await ada.put("/api/settings", { body: { timezone: "Mars/Olympus" }, label: "an unknown time zone" })
    await ada.put("/api/settings", { body: { encryptedPreferences: sealed("one"), expectedEncryptedPreferences: null }, label: "first sealed preferences" })
    await ada.put("/api/settings", { body: { encryptedPreferences: sealed("two"), expectedEncryptedPreferences: sealed("stale") }, label: "over a stale copy" })
    await ada.put("/api/settings", { body: { encryptedPreferences: sealed("two"), expectedEncryptedPreferences: sealed("one") }, label: "over the right copy" })
    await ada.put("/api/settings", { body: { defaultCalendarId: "unknown" }, label: "an unknown default calendar" })
    await ada.put("/api/settings", { body: { theme: "dark", weekStartDay: 1 }, label: "settings clients now seal" })
    await ada.get("/api/settings", { label: "after changing" })
    await bob.get("/api/settings", { label: "another account's" })
    await ada.delete("/api/settings", { label: "reset" })
    await ada.get("/api/settings", { label: "after the reset" })
    for (const path of ["/api/recent-contacts", "/api/mail-settings"]) {
      await ada.get(path, { label: `${path} empty` })
      await ada.put(path, { body: { encryptedContent: sealed("a"), encryptionKeyVersion: 1 }, label: `${path} first` })
      await ada.put(path, { body: { encryptedContent: sealed("b"), encryptionKeyVersion: 2 }, label: `${path} second` })
      await ada.get(path, { label: `${path} stored` })
      await bob.get(path, { label: `${path} of another account` })
    }
  },
}

export const push: Scenario = {
  name: "push",
  async run(world) {
    const ada = await world.account("ada")
    const bob = await world.account("bob")
    const token = "ab".repeat(32)
    const device = { bundleId: "onl.solace.calendar", environment: "production", platform: "ios", token }
    await ada.get("/api/push/devices", { label: "none" })
    await ada.put("/api/push/devices", { body: device, label: "register" })
    await ada.put("/api/push/devices", { body: { ...device, bundleId: "com.example.other" }, label: "an unknown app" })
    await ada.put("/api/push/devices", { body: { ...device, token: "short" }, label: "a malformed token" })
    await ada.get("/api/push/devices", { label: "one" })
    await bob.put("/api/push/devices", { body: device, label: "the device changes hands" })
    await ada.get("/api/push/devices", { label: "gone" })
    await ada.post("/api/push/test", { label: "test without a device" })
    await bob.post("/api/push/test", { label: "test" })
    await bob.post("/api/push/mail-preview-authorization", { body: { token }, label: "preview credential for a calendar device" })
    await bob.put("/api/push/devices", { body: { ...device, bundleId: "onl.solace.mail", token: "cd".repeat(32) }, label: "a mail device" })
    await bob.delete("/api/push/devices", { body: { token }, label: "unregister" })
    await bob.delete("/api/push/devices", { body: {}, label: "unregister all" })
    await bob.get("/api/push/devices", { label: "after unregistering" })
  },
}

export const account: Scenario = {
  name: "account",
  async run(world) {
    const guest = world.guest()
    await guest.get("/api/account/signup-config")
    await guest.get("/api/account/auth-status")
    const ada = await world.account("ada")
    await ada.get("/api/account/auth-status", { label: "auth status signed in" })
    await guest.get(`/api/account/email-availability?email=${encodeURIComponent(ada.email)}`, { label: "a taken address" })
    await guest.get(`/api/account/email-availability?email=${encodeURIComponent(world.email("free"))}`, { label: "a free address" })
    await guest.get("/api/account/email-availability?email=admin@solace.test", { label: "a reserved address" })
    await guest.get(`/api/account/email-availability?email=${encodeURIComponent("\t\u00a0\u2003")}`, { label: "an address of Unicode spaces" })
    await guest.get(`/api/account/email-availability?email=${encodeURIComponent(`\u0085\u3000${world.email("free")}\u00a0`)}`, { label: "a free address between Unicode spaces" })
    await guest.get("/api/account/invite/validate?token=unknown", { label: "an unknown invite" })
    const token = `open-${world.id("open")}`
    await world.sql`INSERT INTO invite(id, token, email, status, invited_by_id, expires_at, created_at, updated_at) VALUES (${world.id("open")}, ${token}, 'new@example.com', 'pending', ${ada.userId}, now() + interval '1 day', now(), now())`
    await guest.get(`/api/account/invite/validate?token=${token}`, { label: "an open invite" })
    await guest.post("/api/account/invite/claim", { body: { token, chosenEmail: ada.email }, label: "claim a taken address" })
    await guest.post("/api/account/invite/claim", { body: { token, chosenEmail: world.email("new") }, label: "claim" })
    await guest.post("/api/account/invite/claim", { body: { token, chosenEmail: world.email("new") }, label: "claim again" })
    await guest.get(`/api/account/invite/validate?token=${token}`, { label: "the claimed invite" })
    await ada.get("/api/invites", { label: "invites sent" })
    await ada.post("/api/profiles/lookup", { body: { emails: [ada.email, "stranger@example.com"] }, label: "profiles" })
    await ada.get("/api/profiles/avatars/unknown", { label: "an unknown picture" })
    await ada.put("/api/profiles/me/avatar", { body: { image: "bm90IGFuIGltYWdl" }, label: "a picture that is none" })
    await ada.delete("/api/profiles/me/avatar", { label: "remove no picture" })
  },
}

/** One pixel of PNG, so the upload path decodes, scales, encodes and stores a real image. */
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

export const avatars: Scenario = {
  name: "avatars",
  async run(world) {
    const ada = await world.account("ada")
    const bob = await world.account("bob")
    await ada.put("/api/profiles/me/avatar", { body: { image: `data:image/png;base64,${PIXEL}` }, label: "upload a data URL" })
    const uploaded = await ada.put("/api/profiles/me/avatar", { body: { image: PIXEL }, label: "upload" })
    const id = String(uploaded.body?.avatarId ?? uploaded.body?.avatarUrl ?? "").split("/").pop()?.split("?")[0]
    if (id) {
      await bob.get(`/api/profiles/avatars/${id}`, { label: "the picture" })
      await bob.get(`/api/profiles/avatars/${id}?size=64`, { label: "the small picture" })
      await world.guest().get(`/api/profiles/avatars/${id}`, { label: "the picture signed out" })
    }
    await bob.post("/api/profiles/lookup", { body: { emails: [ada.email] }, label: "someone with a picture" })
    await ada.delete("/api/profiles/me/avatar", { label: "remove the picture" })
    if (id) await bob.get(`/api/profiles/avatars/${id}`, { label: "the removed picture" })
  },
}

/** The size of an AES-GCM wrapped 256-bit key: IV, key and tag. */
export const wrapped = (name: string) => Buffer.from(name.padEnd(60, ".")).toString("base64")
export const envelope = (salt: string, name: string) => ({
  kdfAlgorithm: "Argon2id", kdfIterations: 3, kdfMemoryKiB: 65536, kdfParallelism: 1, kdfSalt: Buffer.from(salt.padEnd(16, "0").slice(0, 16)).toString("base64"), keyVersion: 2, wrapAlgorithm: "AES-GCM-256",
  wrappedAccountKey: wrapped(`${name}-account`), wrappedSearchKey: wrapped(`${name}-search`),
})

export async function enrolled(world: World, name: string) {
  const user = await world.account(name)
  await user.put("/api/e2ee/password", { body: { ...envelope("salt-one", name), createOnly: true, enrollmentAuthKey: authKey(name) }, label: `first envelope of ${name}` })
  return user
}

export const e2ee: Scenario = {
  name: "e2ee",
  async run(world) {
    const ada = await enrolled(world, "ada")
    const bob = await world.account("bob")
    await ada.put("/api/e2ee/password", { body: { ...envelope("salt-two", "ada"), createOnly: true, enrollmentAuthKey: authKey("ada") }, label: "a second first envelope" })
    await ada.put("/api/e2ee/password", { body: { ...envelope("salt-two", "ada"), expectedKdfSalt: "stale", expectedWrappedAccountKey: "stale" }, label: "over a stale envelope" })
    await ada.get("/api/e2ee/bootstrap")
    await bob.get("/api/e2ee/bootstrap", { label: "bootstrap without an envelope" })
    await ada.get("/api/me", { headers: { "x-solace-account-key-version": "1" }, label: "an outdated client" })
    const device = { deviceId: world.id("phone"), deviceLabel: "Phone", keyVersion: 2, publicKey: "local-device-key-v2", publicKeyAlgorithm: "AES-GCM-256-LOCAL-v2", wrapAlgorithm: "AES-GCM-256-LOCAL-v2" }
    await ada.put("/api/e2ee/device", { body: device, label: "register a device" })
    await bob.delete(`/api/e2ee/devices/${device.deviceId}`, { label: "someone else's device" })
    await ada.delete(`/api/e2ee/devices/${device.deviceId}`, { label: "forget the device" })
    await ada.delete(`/api/e2ee/devices/${device.deviceId}`, { label: "forget it again" })
    await ada.get("/api/e2ee/recovery-kit", { label: "no recovery kit" })
    const kit = { currentPassword: authKey("ada"), keyVersion: 2, recoveryAuthKey: authKey("kit").replace("solace-ak1:", "rk2:"), wrappedAccountKey: wrapped("kit-account"), wrappedSearchKey: wrapped("kit-search") }
    await ada.put("/api/e2ee/recovery-kit", { body: { ...kit, currentPassword: authKey("wrong") }, label: "a kit with a wrong password" })
    await ada.put("/api/e2ee/recovery-kit", { body: kit, label: "make a kit" })
    await ada.get("/api/e2ee/recovery-kit", { label: "the kit" })
    await ada.get("/api/e2ee/reset-snapshot")
    await ada.get("/api/e2ee/upgrades")
    await ada.get("/api/e2ee/retained-content")
    await world.guest().post("/api/auth/recovery/start", { body: { email: ada.email, recoveryAuthKey: kit.recoveryAuthKey }, label: "start recovery" })
    await world.guest().post("/api/auth/recovery/start", { body: { email: ada.email, recoveryAuthKey: authKey("other").replace("solace-ak1:", "rk2:") }, label: "start recovery with another key" })
    await world.guest().post("/api/auth/recovery/complete", { body: { email: ada.email, recoveryAuthKey: kit.recoveryAuthKey, newPassword: authKey("ada-new"), passwordEnvelope: envelope("salt-new", "ada") }, label: "complete recovery" })
    await ada.get("/api/me", { label: "the old session after recovery" })
    await world.guest().post("/api/auth/sign-in/email", { body: { email: ada.email, password: authKey("ada-new") }, label: "sign in with the new key" })
    await bob.delete("/api/e2ee/recovery-kit", { label: "delete no kit" })
  },
}

export const passwords: Scenario = {
  name: "passwords",
  async run(world) {
    const ada = await enrolled(world, "ada")
    const change = { email: ada.email, currentPassword: authKey("ada"), newPassword: authKey("ada-2"), revokeOtherSessions: true }
    await ada.post("/api/auth/change-password", { body: change, label: "without the envelope" })
    await ada.post("/api/auth/change-password", { body: { ...change, currentPassword: authKey("wrong"), passwordEnvelope: envelope("salt-2", "ada") }, label: "a wrong current password" })
    await ada.post("/api/auth/change-password", { body: { ...change, passwordEnvelope: envelope("salt-2", "ada") }, label: "change the password" })
    await ada.get("/api/me", { label: "still signed in" })
    await world.guest().post("/api/auth/sign-in/email", { body: { email: ada.email, password: authKey("ada") }, label: "the old password" })
    await world.guest().post("/api/auth/sign-in/email", { body: { email: ada.email, password: authKey("ada-2") }, label: "the new password" })
    await ada.get("/api/auth/passkey/list-user-passkeys", { label: "no passkeys" })
    await ada.get("/api/auth/one-time-token/generate", { label: "a one-time token" })
    await world.guest().post("/api/auth/one-time-token/verify", { body: { token: "unknown" }, label: "an unknown one-time token" })
  },
}

export const deletion: Scenario = {
  name: "deletion",
  async run(world) {
    const { user: ada } = await planner(world)
    const { user: bob } = await planner(world, "bob")
    await ada.delete("/api/account", { label: "delete the account" })
    await ada.get("/api/me", { label: "after deleting" })
    await bob.get("/api/me", { label: "the other account" })
  },
}
