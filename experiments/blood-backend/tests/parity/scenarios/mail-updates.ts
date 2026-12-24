// Live mail over mailboxes of the scenario's own in the shared Stalwart: JMAP changes, the signed ingest webhook and the event stream.
import { createHmac } from "node:crypto"
import { SECRETS, STALWART, stalwartUrl } from "../../../scripts/lib"
import type { Client, Json, Scenario, World } from "../harness"

type Account = Client & { email: string; userId: string }

const REGISTRY = ["urn:ietf:params:jmap:core", "urn:stalwart:jmap"]
const MAIL = ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"]

/** One JMAP call to the shared Stalwart, which no backend sees. */
async function jmap(authorization: string, using: string[], method: string, args: Record<string, unknown>): Promise<any> {
  const response = await fetch(`${stalwartUrl}/jmap/`, { method: "POST", headers: { authorization, "content-type": "application/json" }, body: JSON.stringify({ using, methodCalls: [[method, args, "c"]] }) })
  if (!response.ok) throw new Error(`${method} answered ${response.status}`)
  return ((await response.json()) as any).methodResponses[0][1]
}
const registry = (method: string, args: Record<string, unknown>) => jmap(`Basic ${btoa(`admin:${STALWART.admin}`)}`, REGISTRY, method, args)

const forget = (accountId: string) => registry("x:Account/set", { destroy: [accountId] })

/** A Stalwart mailbox linked to an account as provisioning links it. */
export class Mailbox {
  private constructor(readonly world: World, readonly owner: Account, readonly accountId: string, private readonly token: string, private readonly folders: Map<string, string>) {}

  static async open(world: World, owner: Account) {
    const domainId = (await registry("x:Domain/get", { ids: null })).list.find((d: any) => d.name === "solace.test").id
    const local = owner.email.split("@")[0]
    const secret = createHmac("sha256", Buffer.from(SECRETS.bridge, "base64")).update(`${owner.userId}:${owner.email}:mail-bridge:v1`).digest("base64url")
    const made = await registry("x:Account/set", { create: { box: { "@type": "User", name: local, domainId, aliases: {}, memberGroupIds: {}, quotas: {}, roles: { "@type": "User" }, encryptionAtRest: { "@type": "Disabled" }, permissions: { "@type": "Merge", enabledPermissions: {}, disabledPermissions: {} }, credentials: { "0": { "@type": "Password", secret, expiresAt: null, allowedIps: {} } } } } })
    const accountId: string = made.created?.box?.id
    if (!accountId) throw new Error(`no Stalwart account: ${JSON.stringify(made)}`)
    world.alias(accountId, "account")
    try {
      await world.sql`INSERT INTO mail_directory_entry(id, email, local_part, domain, stalwart_account_id, stalwart_domain_id, public_key_armored, public_key_fingerprint, updated_at, user_id)
        VALUES (${world.id(`entry-${local?.split("-")[0]}`)}, ${owner.email}, ${local}, 'solace.test', ${accountId}, 'domain', 'key', 'fingerprint', now(), ${owner.userId})`
      const minted = await fetch(`${world.url}/api/mail/oauth/access-token`, { headers: owner.sending() })
      const answer = (await minted.json()) as { access_token?: string; message?: string }
      if (!answer.access_token) throw new Error(`no mail token: ${minted.status} ${answer.message}`)
      const list = (await jmap(`Bearer ${answer.access_token}`, MAIL, "Mailbox/get", { accountId, properties: ["id", "role"] })).list as { id: string; role: string }[]
      return new Mailbox(world, owner, accountId, answer.access_token, new Map(list.map((m) => [m.role, m.id])))
    } catch (error) {
      await forget(accountId)
      throw error
    }
  }

  async set(change: Record<string, unknown>) {
    return jmap(`Bearer ${this.token}`, MAIL, "Email/set", { accountId: this.accountId, ...change })
  }

  /** Stores a mail as a client appending it would. */
  async append(subject: string, extra: Record<string, unknown> = {}): Promise<string> {
    const email = { mailboxIds: { [this.folders.get("inbox") ?? ""]: true }, from: [{ name: "Sam", email: "sam@example.com" }], to: [{ email: this.owner.email }], subject, messageId: [`${subject.length}.${this.world.mark}@example.com`], sentAt: this.world.at(-6).replace(".000Z", "Z"), receivedAt: this.world.at(-5).replace(".000Z", "Z"), bodyValues: { t: { value: `About ${subject}` } }, textBody: [{ partId: "t", type: "text/plain" }], ...extra }
    const made = (await this.set({ create: { m: email } })).created?.m
    if (!made) throw new Error("the mail was not stored")
    this.world.alias(made.id, "mail")
    return made.id as string
  }

  /** Replaces the ids Stalwart minted in a sync result by names both sides share; its folders come in a random order. */
  names = (sync: any) => {
    if (!sync?.email) return
    const folder = (id: string) => `<${[...this.folders].find(([, own]) => own === id)?.[0] ?? "unknown"}>`
    const renamed = (key: string, value: any): any => {
      if (Array.isArray(value)) return value.map((item) => renamed(key, item))
      if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => (key === "mailboxIds" ? [folder(name), item] : [name, renamed(name, item)])))
      return /^(id|blobId|threadId)$/.test(key) && typeof value === "string" ? this.name(key, value) : value
    }
    for (const kind of ["email", "mailbox", "thread"]) {
      const part = sync[kind]
      for (const state of [part.oldState, part.newState]) if (typeof state === "string") this.world.alias(state, `${kind} state`)
      const own = kind === "mailbox" ? folder : (id: string) => this.name(kind === "email" ? "id" : "threadId", id)
      part.records = part.records.map((record: any) => ({ ...renamed("", record), id: own(record.id) }))
      for (const list of ["created", "updated", "destroyed"]) part[list] = part[list].map(own)
      if (kind === "mailbox") for (const list of ["records", "created", "updated"]) part[list].sort((x: any, y: any) => JSON.stringify(x).localeCompare(JSON.stringify(y)))
    }
  }
  private readonly seen = new Map<string, string>()
  private name(kind: string, id: string) {
    const key = `${kind} ${id}`
    if (!this.seen.has(key)) this.seen.set(key, `<${kind} ${[...this.seen.keys()].filter((k) => k.startsWith(`${kind} `)).length + 1}>`)
    return this.seen.get(key) ?? ""
  }

  sync(label: string) {
    return this.owner.get(`/api/mail/sync?accountId=${this.accountId}`, { label, named: this.names })
  }

  close = () => forget(this.accountId)
}

export const mailUpdates: Scenario = {
  name: "mail-updates",
  async run(world) {
    const [ada, bo] = [await world.account("ada"), await world.account("bo")]
    const [box, other] = [await Mailbox.open(world, ada), await Mailbox.open(world, bo)]
    try {
      const first = await box.append("First")
      await box.sync("the first sync")
      await box.sync("nothing new")
      const second = await box.append("Sécond", { keywords: { $flagged: true } })
      await box.set({ update: { [first]: { "keywords/$seen": true } } })
      await box.sync("one new and one read")
      await box.set({ destroy: [second] })
      await box.sync("one destroyed")
      await ada.get(`/api/mail/sync?accountId=%20${box.accountId}%20`, { label: "a padded account id", named: box.names })
      await ada.get(`/api/mail/sync?accountId=${encodeURIComponent(`\u00a0${box.accountId}\u2003`)}`, { label: "an account id between Unicode spaces", named: box.names })
      await ada.get(`/api/mail/sync?accountId=${encodeURIComponent("\t\u00a0\u2003")}`, { label: "an account id of Unicode spaces" })
      await bo.get(`/api/mail/sync?accountId=${box.accountId}`, { label: "someone else's mailbox" })
      await ada.get("/api/mail/sync?accountId=other", { label: "another account" })
      await ada.get("/api/mail/sync", { label: "no account" })
      await other.append("Before")
      await world.sql`INSERT INTO mail_jmap_sync_state(id, directory_entry_id, stalwart_account_id, email_state, mailbox_state, updated_at) VALUES (${world.id("state")}, ${world.id("entry-bo")}, ${other.accountId}, 'not-a-state', 'nor-this', now())`
      await other.sync("a state Stalwart does not know")
      await other.sync("after starting over")
    } finally {
      await Promise.all([box.close(), other.close()])
    }
  },
}

const ingest = (data: Json) => ({ id: "event", createdAt: "2026-10-14T12:00:00Z", type: "message-ingest.ham", data })

export const mailWebhook: Scenario = {
  name: "mail-webhook",
  async run(world) {
    const ada = await world.account("ada")
    const box = await Mailbox.open(world, ada)
    const send = (raw: string, label: string, signature: string | null = createHmac("sha256", SECRETS.webhook).update(raw).digest("base64")) =>
      world.guest().post("/api/internal/stalwart/webhook", { raw, label, headers: { "content-type": "application/json", ...(signature === null ? {} : { "x-signature": signature }) } })
    const deliver = (label: string, ...events: Json[]) => send(JSON.stringify({ events }), label)
    try {
      await send("{}", "unsigned", null)
      await send("{}", "badly signed", "AAAA")
      await send("{", "signed but no JSON")
      await send("[]", "signed but no object")
      await send('{"events":[{}]}', "an event without a type")
      await send("\ufeff{}", "a leading byte order mark")
      await send(" ".repeat(262_145), "too large")
      await deliver("nothing")
      await deliver("another event", { type: "auth.success" }, { type: "message-ingest.ham", data: { accountId: box.accountId } })
      await deliver("a mail", ingest({ accountId: box.accountId, documentId: "d-1", subject: "Crème  brûlée" }))
      await deliver("the same mail", ingest({ accountId: box.accountId, documentId: "d-1" }))
      await deliver("by recipient", ingest({ accountId: 7, documentId: 42, to: [ada.email.toUpperCase()] }))
      await deliver("nobody's mail", ingest({ accountId: "unknown", documentId: "d-2", to: ["nobody@solace.test"] }))
      await deliver("a reminder", ingest({ accountId: box.accountId, documentId: "d-3", from: "Solace <noreply@solace.test>", messageId: "<solace-reminder.1@solace.test>" }))
      const found = await box.append("Known", { messageId: ["known@example.com"], receivedAt: new Date().toISOString().replace(/\.\d+Z$/, "Z") })
      await deliver("a stored mail by its Message-ID", ingest({ accountId: box.accountId, documentId: "d-4", messageId: "<known@example.com>" }))
      await deliver("a stored mail by its id", ingest({ accountId: box.accountId, documentId: found }))
      await deliver("a mail of the wrong shape", ingest({ accountId: box.accountId, documentId: "d-5", from: 7 }))
    } finally {
      await box.close()
    }
  },
}

/** Reads an event stream until `wanted` events or the deadline, and records it as one answer. */
async function listen(user: Client, label: string, wanted: number, during: () => Promise<unknown>, named?: (body: any) => void) {
  const gone = new AbortController()
  const response = await fetch(`${user.world.url}/api/realtime/mail`, { headers: user.sending(), signal: gone.signal })
  const timer = setTimeout(() => gone.abort(), wanted === 0 ? 2_000 : 20_000)
  const frames: string[] = []
  let text = ""
  const acting = during()
  try {
    for await (const chunk of response.body?.pipeThrough(new TextDecoderStream()) ?? []) {
      text += chunk
      const parts = text.split("\n\n")
      text = parts.pop() ?? ""
      frames.push(...parts.filter((frame) => frame !== ": keepalive"))
      if (wanted > 0 && frames.length > wanted) break
    }
  } catch (error) {
    if (!gone.signal.aborted) throw error
  } finally {
    clearTimeout(timer)
    gone.abort()
  }
  await acting
  const events = frames.slice(1).map((frame) => {
    const [name, data = ""] = frame.split("\n")
    const event = JSON.parse(data.replace(/^data: /, ""))
    named?.(event.sync)
    return { name: name ?? "", event }
  })
  user.world.record({ label, route: "GET /api/realtime/mail", status: response.status, headers: user.headersOf(response.headers, response.headers.getSetCookie()), body: user.world.stable({ greeting: frames[0] ?? "", events }) })
}

export const mailRealtime: Scenario = {
  name: "mail-realtime",
  async run(world) {
    const [ada, bo] = [await world.account("ada"), await world.account("bo")]
    await listen(bo, "no mailbox", 0, async () => {})
    const [box, other] = [await Mailbox.open(world, ada), await Mailbox.open(world, bo)]
    try {
      await box.sync("a stored state to compare with")
      const settled = () => Bun.sleep(2_000)
      await Promise.all([
        listen(ada, "the owner hears of a new mail", 1, async () => { await settled(); await box.append("Live") }, box.names),
        listen(bo, "nobody else does", 0, settled),
      ])
      await box.sync("the stream moved the stored state")
      await ada.call("HEAD", "/api/realtime/mail", { label: "only the headers" })
      await ada.post("/api/realtime/mail", { label: "a method it does not have" })
    } finally {
      await Promise.all([box.close(), other.close()])
    }
  },
}
