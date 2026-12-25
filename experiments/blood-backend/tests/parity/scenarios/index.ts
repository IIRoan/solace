// Every parity scenario, in the order they run.
import type { Scenario } from "../harness"
import { bodyOf, operations, probeBody, probeQuery } from "../probes"
import { auth } from "./auth"
import { account, avatars, deletion, e2ee, passwords, push, settings } from "./account"
import { listLookups, listSharing } from "./lists"
import { calendars, events, expansion, participants, recurring, reminders } from "./calendars"
import { categories } from "./categories"
import { mailRealtime, mailUpdates, mailWebhook } from "./mail-updates"
import { operators } from "./operators"
import { preview, relay } from "./proxy"
import { invitations, inviting } from "./invitations"
import { lists, mail, subscriptions } from "./sharing"

/** Their valid requests would leave this machine, so only refusals are compared. */
export const REACHES_OUT = new Set(["previewListLink", "searchListTitles", "searchListPlaces", "getListPlaceMap", "listWhereToWatch", "listRiftboundEvents", "resolveRiftboundStore", "getMailSenderLogo"])

/** Reads and safe misuse of every documented operation without a session. */
const guests: Scenario = {
  name: "guests",
  async run(world) {
    const guest = world.guest()
    for (const operation of operations) {
      const path = operation.path.replace(/\{[^}]+\}/g, "unknown")
      await guest.call(operation.method, path, { label: `${operation.id}: signed out`, ...(bodyOf(operation) ? { body: {} } : {}) })
    }
    for (const path of ["/", "/api", "/api/unknown", "/api/categories/", "/.well-known/security.txt", "/api/auth/unknown"]) await guest.get(path)
    await guest.call("OPTIONS", "/api/categories", { headers: { "access-control-request-method": "POST", "access-control-request-headers": "content-type" }, label: "preflight" })
    for (const path of ["/api/events/trash", "/api/calendars/unknown", "/api/unknown", "/api/auth/sign-in/email"]) await guest.call("OPTIONS", path)
    await guest.call("PATCH", "/api/categories", { label: "a method no route has" })
    await guest.call("HEAD", "/api/health", { label: "only the headers" })
    await guest.post("/api/auth/sign-in/email", { body: { email: "a@solace.test", password: "x".repeat(4_600_000) }, label: "sign-in with a body over the limit" })
    await guest.post("/api/categories", { headers: { origin: "https://evil.example" }, body: {}, label: "another origin" })
  },
}

/** One scenario per operation that takes a body or a query, so a rate limit in one never hides another. */
const validation: Scenario[] = operations
  .filter((o) => bodyOf(o) || (o.definition.parameters ?? []).some((p: { in: string }) => p.in === "query"))
  .map((operation) => ({
    name: `validation-${operation.id}`,
    async run(world) {
      const user = await world.account("validator")
      const path = operation.path.replace(/\{[^}]+\}/g, "unknown")
      await probeQuery(user, operation, path)
      await probeBody(user, operation, path, REACHES_OUT.has(operation.id))
    },
  }))

export const scenarios: Scenario[] = [guests, auth, passwords, e2ee, settings, push, account, avatars, calendars, categories, events, recurring, expansion, participants, reminders, invitations, inviting, subscriptions, lists, listSharing, listLookups, mail, mailUpdates, mailWebhook, mailRealtime, relay, preview, operators, deletion, ...validation]
