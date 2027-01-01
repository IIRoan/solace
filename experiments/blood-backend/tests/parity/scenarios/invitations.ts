import { STALWART, stalwartUrl } from "../../../scripts/lib"
import type { Json, Scenario, World } from "../harness"
import { event, planner, sealed } from "./calendars"

/** A mailed VEVENT; `lines` replace the default ones by property name. */
function vevent(uid: string, lines: string[] = []) {
  const own = new Set(lines.map((line) => line.split(/[;:]/)[0]))
  const usual = ["DTSTAMP:20260101T000000Z", "DTSTART:20260610T090000Z", "DTEND:20260610T100000Z", "SUMMARY:Lunch"]
  return ["BEGIN:VEVENT", `UID:${uid}`, ...usual.filter((line) => !own.has(line.split(/[;:]/)[0])), ...lines, "END:VEVENT"]
}
const ics = (method: string, ...events: string[][]) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Example//Test//EN", `METHOD:${method}`, ...events.flat(), "END:VCALENDAR", ""].join("\r\n")

async function jmap(calls: Json): Promise<any> {
  const answer = await fetch(`${stalwartUrl}/jmap/`, {
    method: "POST",
    headers: { authorization: `Basic ${btoa(`admin:${STALWART.admin}`)}`, "content-type": "application/json" },
    body: JSON.stringify({ using: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail", "urn:stalwart:jmap"], methodCalls: calls }),
  })
  return ((await answer.json()) as { methodResponses: [string, any][] }).methodResponses
}

/** Compares the mail `to` got from the noreply identity, which the local mail server keeps in its sink mailbox. */
async function mailed(world: World, to: string, expected: number, label: string) {
  const sink = (await jmap([["x:Account/query", { filter: { name: "sink" } }, "q"]]))[0][1].ids[0]
  let list: any[] = []
  for (let tries = 0; tries < 60 && list.length < expected; tries++) {
    if (tries > 0 || expected === 0) await Bun.sleep(300)
    const properties = ["subject", "from", "to", "attachments", "textBody", "htmlBody", "bodyValues"]
    const answers = await jmap([
      ["Email/query", { accountId: sink, filter: { to }, sort: [{ property: "receivedAt", isAscending: true }] }, "q"],
      ["Email/get", { accountId: sink, "#ids": { resultOf: "q", name: "Email/query", path: "/ids" }, properties, fetchAllBodyValues: true }, "g"],
    ])
    list = answers[1][1].list
    if (expected === 0) break
  }
  if (list.length !== expected) throw new Error(`${label}: ${list.length} mails instead of ${expected}`)
  const messages = list.map((mail) => ({
    subject: mail.subject, from: mail.from, to: mail.to,
    text: mail.bodyValues[mail.textBody[0]?.partId]?.value ?? "",
    html: (mail.bodyValues[mail.htmlBody[0]?.partId]?.value ?? "").split("\n"),
    files: mail.attachments.map((file: any) => ({
      name: file.name, type: file.type, charset: file.charset,
      lines: String(mail.bodyValues[file.partId]?.value ?? "").replace(/\r?\n /g, "").replace(/^(DTSTAMP|CREATED|LAST-MODIFIED):\d{8}T\d{6}Z/gm, "$1:<now>").split(/\r?\n/),
    })),
  }))
  world.record({ label, route: "MAIL noreply", status: 200, headers: {}, body: world.stable({ count: list.length, messages: messages.sort((a, b) => a.subject.localeCompare(b.subject)) }) })
}

export const invitations: Scenario = {
  name: "invitations",
  async run(world) {
    const { user: ada, calendarId } = await planner(world)
    const { user: bob } = await planner(world, "bob")
    const olga = `olga-${world.mark}@example.com`
    const people = (answer = "NEEDS-ACTION") => [`ORGANIZER;CN="Olga \\, O":mailto:${olga}`, `ATTENDEE;CN=Ada;PARTSTAT=${answer}:mailto:${ada.email.toUpperCase()}`, "ATTENDEE;PARTSTAT=TENTATIVE:mailto:guest@example.com"]
    const post = (icsContent: string, label: string, extra: Record<string, unknown> = {}) => ada.post("/api/events/invitations/import-ics", { body: { icsContent, ...extra }, label })
    const find = (uid: string, label: string) => ada.get(`/api/events/invitations/by-external-id?externalId=${encodeURIComponent(uid)}`, { label })
    const seal = (uid: string, name: string, extra: Record<string, unknown> = {}) => ({ externalId: uid, eventId: world.id(name), encryptedContent: sealed(name), encryptionKeyVersion: 2, ...extra })
    const answer = (id: string, status: string, label: string) => ada.post(`/api/events/${id}/rsvp`, { body: { status }, label })

    await find("unknown", "an unknown invitation")
    await find("  ", "a blank UID")
    for (const [content, label] of [["not a calendar", "no calendar at all"], [ics("REQUEST"), "no events"], [ics("REQUEST", ...Array.from({ length: 101 }, (_, i) => vevent(`many-${i}@example.com`))), "too many events"], [ics("REQUEST", vevent("odd@example.com", ["DTSTART:nonsense"])), "an unreadable event"], ["é".repeat(600_000), "over the limit in bytes"]] as const) {
      await post(content, label)
      await ada.post("/api/events/invitations/decline-ics", { body: { icsContent: content }, label: `decline ${label}` })
    }

    const lunch = "lunch@example.com"
    await post(ics("REQUEST", vevent(lunch, [...people(), "LOCATION:Caf\u00e9", "DESCRIPTION:Bring\\nfood"])), "stage an invitation")
    const staged = String((await find(` ${lunch} `, "the staged copy")).body?.event?.id)
    await post(ics("REQUEST", vevent(lunch, [...people(), "LOCATION:Caf\u00e9", "DESCRIPTION:Bring\\nfood"])), "stage it again unchanged")
    await post(ics("REQUEST", vevent(lunch, [...people("ACCEPTED"), "DTSTART:20260610T110000Z", "DTEND:20260610T113000Z", "SEQUENCE:2"])), "a changed time and guest")
    await find(lunch, "the changed copy")
    await post(ics("REQUEST", vevent(lunch, people())), "accept without ciphertext", { status: "accepted" })
    await post(ics("REQUEST", vevent(lunch, people())), "accept with content bound to another id", { status: "accepted", encryption: [seal(lunch, "stranger")] })
    await find(lunch, "accepted but readable")
    await post(ics("REQUEST", vevent(lunch, people())), "tentative with its own content", { status: "tentative", encryption: [seal(` ${lunch} `, "own", { eventId: staged })] })
    await find(lunch, "sealed")
    await post(ics("REQUEST", vevent(lunch, [...people(), "SUMMARY:Dinner"])), "an update after sealing")
    await answer(staged, "accepted", "accept the copy")
    await answer(staged, "declined", "then decline it")
    await find(lunch, "the declined copy")
    await post(ics("REQUEST", vevent(lunch, [...people(), "SUMMARY:Breakfast"])), "an update after declining")
    await post(ics("CANCEL", vevent(lunch)), "the organizer cancels")
    await find(lunch, "the cancelled copy")
    await ada.delete(`/api/events/${staged}`, { label: "delete the cancelled copy" })
    await mailed(world, olga, 2, "replies to the organizer")

    const series = "series@example.com"
    const rule = ["DTSTART;TZID=Europe/Amsterdam:20260601T090000", "DTEND;TZID=Europe/Amsterdam:20260601T100000", "RRULE:FREQ=WEEKLY;COUNT=5", "EXDATE;TZID=Europe/Amsterdam:20260615T090000"]
    const moved = ["RECURRENCE-ID;TZID=Europe/Amsterdam:20260608T090000", "DTSTART;TZID=Europe/Amsterdam:20260608T140000", "DTEND;TZID=Europe/Amsterdam:20260608T150000", "SUMMARY:Moved"]
    await post(ics("REQUEST", vevent(series, [...rule, ...people()]), vevent(series, [...moved, ...people()])), "stage a series with an override")
    await post(ics("REQUEST", vevent(series, [...moved.slice(0, 3), "SUMMARY:Moved again", ...people()])), "only its override")
    const seriesId = String((await find(series, "the staged series")).body?.event?.id)
    await ada.get("/api/events/search-corpus?readableInvitations=true&includeExceptions=true", { label: "copies to seal" })
    await post(ics("REQUEST", vevent(series, [...rule, ...people()])), "accept into a named calendar", { status: "accepted", calendarId, encryption: [seal(series, "series")] })
    await ada.get("/api/events?start=2026-05-31T00:00:00.000Z&end=2026-07-12T00:00:00.000Z", { label: "events after answering" })

    const fresh = (name: string, extra: string[] = []) => ics("REQUEST", vevent(`${name}@example.com`, [...people(), ...extra]))
    await post(fresh("new"), "accept unseen", { status: "accepted", calendarId, encryption: [seal("new@example.com", "new"), seal("other@example.com", "other")] })
    await post(fresh("bare"), "accept unseen with an id no client makes", { status: "accepted", calendarId: "unknown", encryption: [seal("bare@example.com", "bare", { eventId: "short" })] })
    await post(fresh("old"), "content not bound to its id", { status: "accepted", encryption: [seal("old@example.com", "old", { encryptionKeyVersion: 1 })] })
    await post(fresh("day", ["DTSTART;VALUE=DATE:20260612", "DTEND;VALUE=DATE:20260613"]), "stage a whole day")
    await post(ics("PUBLISH", vevent("published@example.com", people())), "a published event")
    await post(ics("REPLY", vevent("reply@example.com", people())), "a reply")
    await post(ics("REQUEST\r\nMETHOD:CANCEL", vevent("two@example.com", people())), "two methods")
    await post(ics("REQUEST", vevent("self@example.com", [`ORGANIZER:mailto:${ada.email}`, "ATTENDEE:mailto:admin@solace.onl"])), "a system address and the organizer")

    const [own, plain] = [world.id("new"), event(world, calendarId, "plain")]
    await ada.post("/api/events", { body: plain, label: "an own event" })
    await answer(plain.id, "accepted", "answer an own event")
    await answer("unknown", "accepted", "answer an unknown event")
    await bob.post(`/api/events/${own}/rsvp`, { body: { status: "accepted" }, label: "answer for someone else" })
    await bob.get("/api/events/invitations/by-external-id?externalId=new%40example.com", { label: "someone else's copy" })
    await answer(own, "tentative", "maybe")
    await ada.put(`/api/events/${own}`, { body: { color: "rose" }, label: "edit an invitation" })
    await ada.post("/api/events/bulk", { body: { action: "move", eventIds: [own], targetCalendarId: calendarId }, label: "move an invitation in bulk" })
    await ada.delete(`/api/events/${own}`, { label: "delete an invitation" })
    await ada.post("/api/events/bulk", { body: { action: "delete", eventIds: [seriesId, plain.id] }, label: "delete what is left in bulk" })
    await find(series, "the series after deleting it")
    const stranger = `uma-${world.mark}@example.com`
    const unseen = ics("REQUEST", vevent("unseen@example.com", [`ORGANIZER;CN=Uma:mailto:${stranger}`, `ATTENDEE:mailto:${ada.email}`, "SUMMARY:Un\\, seen <b>\\nBcc: x@example.com"]))
    await ada.post("/api/events/invitations/decline-ics", { body: { icsContent: unseen }, label: "decline unseen" })
    await post(unseen, "a declined invitation comes again")
    await ada.post("/api/events/invitations/decline-ics", { body: { icsContent: unseen }, label: "decline it again" })
    await find("unseen@example.com", "its tombstone")
    await mailed(world, stranger, 2, "replies to an unseen organizer")
    await ada.get("/api/calendars", { label: "calendars after it all" })
  },
}

export const inviting: Scenario = {
  name: "inviting",
  async run(world) {
    const { user: ada, calendarId } = await planner(world)
    const guest = (name: string) => `${name}-${world.mark}@example.com`
    const invite = (name: string, title: string, extra: Record<string, unknown> = {}, content: Record<string, unknown> = {}) =>
      ada.post("/api/events", { body: event(world, calendarId, name, { participants: [{ email: guest(name), displayName: `G ${name}` }], invitationContent: { title, ...content }, ...extra }), label: `invite to ${name}` })
    await invite("plain", " Lunch, with <b>Bob</b> & co ", {}, { description: " Line one\nline <two> ", location: " Caf\u00e9; 1st floor " })
    await invite("newyork", "A morning", { timezone: "America/New_York", start: "2026-06-01T16:00:00.000Z", end: "2026-06-01T17:05:00.000Z" })
    await invite("midnight", "Over\r\nBcc: evil@example.com", { timezone: "Europe/Amsterdam", start: "2026-12-31T22:30:00.000Z", end: "2027-01-01T01:00:00.000Z" })
    await invite("noon", "Offset", { timezone: "+05:30", start: "2026-06-01T06:30:00.000Z", end: "2026-06-01T18:30:00.000Z" })
    await invite("early", "Numeric name", { timezone: "America/Sao_Paulo" })
    await invite("kathmandu", "Quarter hour", { timezone: "asia/kathmandu", start: "2026-06-01T18:15:00.000Z", end: "2026-06-01T18:20:00.000Z" })
    await invite("whole", "All day", { allDay: true, start: "2026-06-03T00:00:00.000Z", end: "2026-06-05T00:00:00.000Z" })
    await invite("weekly", "Again", { recurrence: JSON.stringify({ frequency: "weekly", interval: 2, count: 4, byWeekDay: [1, 3], timezone: "Europe/Amsterdam" }) })
    for (const until of ["nonsense", "2026-13-45", 1e300, true, "2026-06-20T00:00:00Z"]) await invite(`until ${until}`.replace(/\W/g, "").toLowerCase(), "Until", { recurrence: JSON.stringify({ frequency: "daily", interval: 1, until }) })
    await ada.post("/api/events", { body: event(world, calendarId, "silent", { participants: [{ email: guest("silent") }] }), label: "guests without a mail" })
    const endless = { recurrence: JSON.stringify({ frequency: "daily", interval: 1, until: "soon" }), participants: [{ email: guest("endless") }] }
    await ada.post("/api/events", { body: event(world, calendarId, "endless", endless), label: "a series without an end date" })
    const uninvited = { encryptedContent: sealed("endless"), encryptionKeyVersion: 2, invitationContent: { title: "Endless" } }
    await ada.put(`/api/events/${world.id("endless")}`, { body: { ...uninvited, participants: endless.participants }, label: "invite to it again" })
    await ada.put(`/api/recurring/event/${world.id("endless")}`, { body: { editScope: "all", updates: { ...uninvited, participants: [{ email: guest("endless") }, { email: guest("another") }] } }, label: "invite another to it" })
    const path = `/api/events/${world.id("plain")}`
    const content = { encryptedContent: sealed("again"), encryptionKeyVersion: 2, invitationContent: { title: "Again" } }
    await ada.put(path, { body: { ...content, participants: [{ email: guest("plain") }, { email: guest("late"), role: "organizer" }, { email: guest("later") }] }, label: "invite one more" })
    await ada.put(path, { body: { ...content, participants: [] }, label: "a title for nobody" })
    const scoped = `/api/recurring/event/${world.id("weekly")}`
    const child = (name: string) => ({ encryptedContent: sealed(name), encryptionKeyVersion: 2 })
    await ada.put(scoped, { body: { editScope: "this_only", occurrenceDate: "2026-06-01T09:00:00.000Z", newEventId: world.id("one"), updates: { ...child("one"), invitationContent: { title: "One" }, participants: [{ email: guest("once") }] } }, label: "invite to one occurrence" })
    await ada.put(scoped, { body: { editScope: "all", updates: { ...child("all"), invitationContent: { title: "All" }, participants: [{ email: guest("weekly") }, { email: guest("everyone") }] } }, label: "invite to the series" })
    for (const name of ["plain", "newyork", "midnight", "noon", "early", "kathmandu", "whole", "weekly", "later", "once", "everyone"]) await mailed(world, guest(name), 1, `the mail to ${name}`)
    for (const name of ["silent", "late"]) await mailed(world, guest(name), 0, `no mail to ${name}`)
  },
}
