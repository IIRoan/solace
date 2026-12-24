import { getMailboxDisplayName } from "./mail-mailbox-roles";
import type { JmapMailbox } from "./mail-jmap-types";
import {
  domainEntryCovers,
  isDomainEntry,
  nameSenderEntries,
  parseSenderEntry,
  senderVerdict,
  type SenderLists,
} from "./mail-sender-lists";

/** Mail must fit every condition that is filled in; within one, any value is enough. */
export type MailRule = {
  /** Addresses, or `@example.com` for a whole domain. */
  from: string[];
  to: string[];
  /** `any` for every mailing list, or one list's List-ID. */
  mailingList: "any" | { id: string } | null;
  /** A mailbox id, never a name, so the server never sees what an encrypted folder is called. */
  moveTo: string | null;
  markRead: boolean;
};

/** `rule` is null for a rule Solace did not make: it can be turned off, moved or deleted, never rewritten; `foreign` then tells whether it changed. */
export type MailRuleEntry = { id: string; enabled: boolean; position: number; rule: MailRule | null; foreign?: string };

export type MailRuleGuard = { id: string; index: number; ready: boolean };

export type MailRuleForm = {
  from: string;
  to: string;
  mailingList: "none" | "any" | "one";
  listId: string;
  moveTo: string | null;
  markRead: boolean;
};

export type MailRuleFormErrors = Partial<Record<"from" | "to" | "listId" | "moveTo" | "form", string>>;

export type MailRuleWire = {
  id: string;
  name: string;
  isEnabled: boolean;
  position: number;
  conditions: Record<string, unknown>;
  actions: Record<string, unknown>;
};

export const MAIL_RULES_DESCRIPTION = "Sort new mail on the mail server, also while all your devices are off.";
export const MAIL_RULES_SERVER_NOTICE =
  "Your mail server keeps these addresses and list names unencrypted so it can run your rules. It never sees the names of folders you made, and rules can't look at the text of a message.";
export const MAIL_RULES_ORDER_NOTICE =
  "Blocked and allowed senders go first, then your auto-reply, then these rules from top to bottom. The first rule that moves a message is the last one that runs. Suspected spam gets no auto-reply. Unless it comes from a verified sender you allowed, it also skips these rules and goes to Spam, or to your Inbox when it answers a message you sent.";
export const MAIL_RULE_FOLDER_GONE = "This folder no longer exists. Choose another one.";
export const MAIL_RULES_MAX = 100;
/** Stalwart's limit for one address condition, where a domain takes two values. */
export const MAIL_RULE_MAX_VALUES = 64;
export const FOREIGN_MAIL_RULE_TITLE = "Rule made outside Solace";
export const FOREIGN_MAIL_RULE_SUMMARY = "Turn it off, move it or delete it here. Change it in the app that made it.";

export const EMPTY_MAIL_RULE_FORM: MailRuleForm = {
  from: "",
  to: "",
  mailingList: "none",
  listId: "",
  moveTo: null,
  markRead: false,
};

type RuleMailbox = Pick<JmapMailbox, "id" | "name" | "role">;

// The server requires a name; what a rule is for stays on the device, so every rule gets the same one.
const RULE_NAME = "Solace rule";
const GUARD_NAME = "Solace spam guard";
const LIST_ID = /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/;

const set = (values: string[]) => Object.fromEntries(values.map((value) => [value, true]));
const list = (values: unknown[]) => Object.fromEntries(values.map((value, index) => [index, value]));

/** Stalwart files suspected spam only when no rule filed it, so these run first and end the list for it, unless its sender is allowed. */
const GUARDS = [
  {
    // A `Keywords` header is written by the sender and must not pass for the allowed flag below.
    conditions: { matchAll: list([{ "@type": "SpamScore", percent: 50 }, { "@type": "HeaderExists", header: "keywords" }]) },
    actions: { stopProcessing: true },
  },
  {
    conditions: {
      matchAll: list([{ "@type": "SpamScore", percent: 50 }]),
      matchNone: list([{ "@type": "Keyword", keywords: { $notjunk: true } }]),
    },
    actions: { stopProcessing: true },
  },
];

function fromPatterns(entry: string): string[] {
  return isDomainEntry(entry) ? [`*${entry}`, `*@*.${entry.slice(1)}`] : [entry];
}

function encodeMailRule(rule: MailRule) {
  const matchAll: unknown[] = [];
  if (rule.from.length > 0) {
    matchAll.push({ "@type": "From", operator: "matches", values: set(rule.from.flatMap(fromPatterns)) });
  }
  if (rule.mailingList === "any") matchAll.push({ "@type": "MailingList" });
  else if (rule.mailingList) {
    matchAll.push({ "@type": "Header", header: "list-id", operator: "contains", values: { [`<${rule.mailingList.id}>`]: true } });
  }
  // The envelope keeps `alex+receipts@`, while mail to a list or an alias may name the address only in its headers.
  const matchAny = rule.to.length > 0
    ? ["RecipientAddress", "ToOrCc"].map((type) => ({ "@type": type, operator: "is", values: set(rule.to) }))
    : [];
  return {
    conditions: { matchAll: list(matchAll), matchAny: list(matchAny) },
    actions: {
      ...(rule.markRead ? { addKeywords: { $seen: true } } : {}),
      ...(rule.moveTo ? { moveTo: { [rule.moveTo]: true }, stopProcessing: true } : {}),
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Drops the defaults the server fills in and sorts keys, so two spellings of the same rule compare equal. */
function canonical(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const entries = Object.keys(value)
    .sort()
    .map((key) => [key, canonical(value[key])] as const)
    .filter(([, item]) => item !== null && item !== false && !(isRecord(item) && Object.keys(item).length === 0));
  return Object.fromEntries(entries);
}

function ruleText(rule: { conditions: unknown; actions: unknown }): string {
  return JSON.stringify([canonical(rule.conditions), canonical(rule.actions)]);
}

function sameRule(a: { conditions: unknown; actions: unknown }, b: { conditions: unknown; actions: unknown }): boolean {
  return ruleText(a) === ruleText(b);
}

export function sameMailRule(a: MailRule, b: MailRule): boolean {
  return sameRule(encodeMailRule(a), encodeMailRule(b));
}

/** Whether a stored rule still does what it did when `opened` was read: Solace's own form of it, or `foreign`. */
export function isStillRule({ rule, foreign }: MailRuleEntry, opened: MailRule | string | undefined): boolean {
  return rule && typeof opened === "object" ? sameMailRule(rule, opened) : !rule && foreign === opened;
}

function members(value: unknown): Record<string, unknown>[] {
  return isRecord(value) ? Object.values(value).filter(isRecord) : [];
}

function keysOf(value: unknown): string[] {
  return isRecord(value) ? Object.keys(value) : [];
}

/** Reads a stored rule only when writing it back gives exactly the same rule; everything else was made elsewhere. */
export function decodeMailRule(wire: Pick<MailRuleWire, "conditions" | "actions">): MailRule | null {
  const all = members(wire.conditions.matchAll);
  const find = (type: string) => all.find((condition) => condition["@type"] === type);
  const listId = keysOf(find("Header")?.values)[0]?.slice(1, -1);
  const rule: MailRule = {
    from: keysOf(find("From")?.values)
      .filter((pattern) => !pattern.startsWith("*@*."))
      .map((pattern) => (pattern.startsWith("*@") ? pattern.slice(1) : pattern)),
    to: keysOf(members(wire.conditions.matchAny)[0]?.values),
    mailingList: listId ? { id: listId } : find("MailingList") ? "any" : null,
    moveTo: keysOf(wire.actions.moveTo)[0] ?? null,
    markRead: isRecord(wire.actions.addKeywords) && wire.actions.addKeywords.$seen === true,
  };
  const valid =
    rule.from.every((entry) => parseSenderEntry(entry).value === entry) &&
    rule.to.every((entry) => !isDomainEntry(entry) && parseSenderEntry(entry).value === entry) &&
    (listId === undefined || LIST_ID.test(listId));
  return valid && !validateMailRule(rule) && sameRule(wire, encodeMailRule(rule)) ? rule : null;
}

/** Splits the stored rules into the ones to show, in the order they run, and Solace's own spam guards. */
export function readMailRules(stored: MailRuleWire[]): { rules: MailRuleEntry[]; guards: MailRuleGuard[] } {
  const rules: MailRuleEntry[] = [];
  const guards: MailRuleGuard[] = [];
  for (const wire of stored) {
    const index = wire.name === GUARD_NAME ? GUARDS.findIndex((guard) => sameRule(wire, guard)) : -1;
    if (index >= 0) {
      guards.push({ id: wire.id, index, ready: wire.isEnabled && wire.position === 0 });
      continue;
    }
    const rule = wire.name === RULE_NAME ? decodeMailRule(wire) : null;
    rules.push({ id: wire.id, enabled: wire.isEnabled, position: wire.position, rule, ...(rule ? {} : { foreign: ruleText(wire) }) });
  }
  return { rules: rules.sort((a, b) => a.position - b.position), guards };
}

function validateMailRule(rule: MailRule): string | null {
  if (rule.from.length === 0 && rule.to.length === 0 && !rule.mailingList) {
    return "Add a sender, a recipient or a mailing list.";
  }
  return rule.moveTo || rule.markRead ? null : "Choose a folder or turn on Mark as read.";
}

export type MailRuleSet = {
  create: Record<string, unknown>;
  update: Record<string, Record<string, unknown>>;
  destroy: string[];
};

/** The one `x:MailRule/set` that turns the stored rules into `next`, keeping the spam guards in front of them. */
export function buildMailRuleSet(
  current: { rules: MailRuleEntry[]; guards: MailRuleGuard[] },
  next: MailRuleEntry[],
): MailRuleSet | null {
  const change: MailRuleSet = { create: {}, update: {}, destroy: [] };
  const stored = new Map(current.rules.map((entry) => [entry.id, entry]));
  next.forEach((entry, index) => {
    const position = index + 1;
    const before = stored.get(entry.id);
    if (!before) {
      if (entry.rule) {
        change.create[entry.id] = { name: RULE_NAME, isEnabled: entry.enabled, position, ...encodeMailRule(entry.rule) };
      }
      return;
    }
    stored.delete(entry.id);
    const patch: Record<string, unknown> = {};
    if (before.position !== position) patch.position = position;
    if (before.enabled !== entry.enabled) patch.isEnabled = entry.enabled;
    if (entry.rule && before.rule && !sameMailRule(entry.rule, before.rule)) {
      Object.assign(patch, encodeMailRule(entry.rule));
    }
    if (Object.keys(patch).length > 0) change.update[entry.id] = patch;
  });
  change.destroy.push(...stored.keys());

  const needsGuards = next.some((entry) => entry.rule);
  const kept = new Set<number>();
  for (const guard of current.guards) {
    if (needsGuards && guard.ready && !kept.has(guard.index)) kept.add(guard.index);
    else change.destroy.push(guard.id);
  }
  if (needsGuards) {
    GUARDS.forEach((guard, index) => {
      if (!kept.has(index)) change.create[`guard${index}`] = { name: GUARD_NAME, isEnabled: true, position: 0, ...guard };
    });
  }
  const changes = [change.create, change.update, change.destroy];
  return changes.some((part) => Object.keys(part).length > 0) ? change : null;
}

export function mailRuleToForm(rule: MailRule): MailRuleForm {
  const listed = typeof rule.mailingList === "object" ? rule.mailingList : null;
  return {
    from: rule.from.map((entry) => (isDomainEntry(entry) ? entry.slice(1) : entry)).join(", "),
    to: rule.to.join(", "),
    mailingList: listed ? "one" : rule.mailingList === "any" ? "any" : "none",
    listId: listed?.id ?? "",
    moveTo: rule.moveTo,
    markRead: rule.markRead,
  };
}

function parseEntries(raw: string, domains: boolean): { values: string[]; error?: string } {
  const values = new Set<string>();
  for (const part of raw.split(/[,;\n]/)) {
    if (!part.trim()) continue;
    const { value } = parseSenderEntry(part);
    if (!value || (!domains && isDomainEntry(value))) {
      const example = domains ? "name@example.com or example.com" : "you+receipts@example.com";
      return { values: [], error: `“${part.trim().slice(0, 60)}” won't work here. Use ${example}, with commas between several.` };
    }
    values.add(value);
  }
  if ([...values].flatMap(fromPatterns).length > MAIL_RULE_MAX_VALUES) {
    return { values: [], error: `Use at most ${MAIL_RULE_MAX_VALUES} addresses in one rule${domains ? ". A domain counts as two." : "."}` };
  }
  return { values: [...values] };
}

/** Reads the form strictly: nothing reaches the server that is not a plain address, domain or List-ID. */
export function parseMailRuleForm(form: MailRuleForm, mailboxes: readonly RuleMailbox[]): { rule: MailRule | null; errors: MailRuleFormErrors } {
  const from = parseEntries(form.from, true);
  const to = parseEntries(form.to, false);
  const errors: MailRuleFormErrors = {};
  if (from.error) errors.from = from.error;
  if (to.error) errors.to = to.error;
  const rawListId = form.listId.trim().toLowerCase();
  const listId = /<([^<>]*)>$/.exec(rawListId)?.[1] ?? rawListId;
  if (form.mailingList === "one" && (!LIST_ID.test(listId) || listId.length > 255)) {
    errors.listId = "Use the list's List-ID, like news.example.com.";
  }
  if (form.moveTo && !mailboxes.some(({ id }) => id === form.moveTo)) errors.moveTo = MAIL_RULE_FOLDER_GONE;
  const rule: MailRule = {
    from: from.values,
    to: to.values,
    mailingList: form.mailingList === "one" ? { id: listId } : form.mailingList === "any" ? "any" : null,
    moveTo: form.moveTo,
    markRead: form.markRead,
  };
  if (Object.keys(errors).length > 0) return { rule: null, errors };
  const problem = validateMailRule(rule);
  return problem ? { rule: null, errors: { form: problem } } : { rule, errors };
}

const NO_RULE_ROLES = ["drafts", "sent", "junk", "spam", "trash"];

/** Folders a rule may use: not the ones that hold only the user's own mail, and not Spam or Trash, which blocking covers. */
export function mailRuleFolders(mailboxes: readonly RuleMailbox[], chosen: string | null): { id: string; label: string }[] {
  const folders = mailboxes
    .filter(({ role }) => !NO_RULE_ROLES.includes(role?.toLowerCase() ?? ""))
    .map((mailbox) => ({ id: mailbox.id, label: getMailboxDisplayName(mailbox) }));
  return !chosen || folders.some(({ id }) => id === chosen) ? folders : [...folders, { id: chosen, label: "Deleted folder" }];
}

function shorten(entries: string[]): string {
  const names = entries.map((entry) => (isDomainEntry(entry) ? entry.slice(1) : entry));
  return names.length > 2 ? `${names[0]} and ${names.length - 1} others` : names.join(" or ");
}

/** The rule's conditions in a line, which stands in for a name. */
export function mailRuleTitle(rule: MailRule): string {
  const parts = [
    rule.from.length > 0 ? `from ${shorten(rule.from)}` : "",
    rule.to.length > 0 ? `to ${shorten(rule.to)}` : "",
    rule.mailingList === "any" ? "from any mailing list" : rule.mailingList ? `from the list ${rule.mailingList.id}` : "",
  ].filter(Boolean);
  const title = parts.join(", ");
  return title.charAt(0).toUpperCase() + title.slice(1);
}

export function mailRuleSummary(rule: MailRule, mailboxes: readonly RuleMailbox[]): string {
  if (!rule.moveTo) return "Mark as read";
  const folder = mailboxes.find(({ id }) => id === rule.moveTo);
  const move = !folder || folder.role === "inbox" ? "Keep in Inbox" : `Move to ${getMailboxDisplayName(folder)}`;
  return rule.markRead ? `${move} and mark as read` : move;
}

function covers(outer: string[], inner: string[]): boolean {
  if (outer.length === 0) return true;
  return inner.length > 0 && inner.every((entry) => outer.some((other) => other === entry || (isDomainEntry(other) && domainEntryCovers(other, entry))));
}

function overlaps(a: string[], b: string[]): boolean {
  if (a.length === 0 || b.length === 0) return true;
  return a.some((one) => b.some((other) => covers([one], [other]) || covers([other], [one])));
}

function compareLists(a: MailRule["mailingList"], b: MailRule["mailingList"]): { covers: boolean; overlaps: boolean } {
  if (!a) return { covers: true, overlaps: true };
  if (a === "any") return { covers: b !== null, overlaps: true };
  const same = typeof b === "object" && b !== null && b.id === a.id;
  return { covers: same, overlaps: same || typeof b !== "object" || b === null };
}

/** What a rule's owner should know: a missing folder, a blocked sender, or an earlier rule that takes the same mail. */
export function mailRuleNote(
  entry: MailRuleEntry,
  { rules, folders, ...lists }: SenderLists & { rules: readonly MailRuleEntry[]; folders: readonly RuleMailbox[] },
): string | null {
  const { rule } = entry;
  if (!rule) return null;
  if (rule.moveTo && !folders.some(({ id }) => id === rule.moveTo)) {
    return "Its folder no longer exists, so this mail stays in your Inbox. Pick another folder.";
  }
  if (!entry.enabled) return null;
  const blocked = rule.from.filter((sender) => senderVerdict(lists, sender)?.list === "blocked");
  if (blocked.length > 0) {
    const allowed = lists.allowed.filter(({ address }) =>
      blocked.some((sender) => isDomainEntry(sender) && domainEntryCovers(sender, address)),
    );
    const except = allowed.length > 0 ? `, except verified mail from ${nameSenderEntries(allowed.map(({ address }) => address))}` : "";
    return `You blocked ${shorten(blocked)}, so that mail goes to Spam before this rule${except}.`;
  }
  const partly: number[] = [];
  for (const [index, earlier] of rules.entries()) {
    if (earlier.id === entry.id) break;
    if (!earlier.enabled || !earlier.rule?.moveTo) continue;
    const listed = compareLists(earlier.rule.mailingList, rule.mailingList);
    if (covers(earlier.rule.from, rule.from) && covers(earlier.rule.to, rule.to) && listed.covers) {
      return `Never runs: rule ${index + 1} already takes all of this mail.`;
    }
    if (overlaps(earlier.rule.from, rule.from) && overlaps(earlier.rule.to, rule.to) && listed.overlaps) {
      partly.push(index + 1);
    }
  }
  if (partly.length === 0) return null;
  return partly.length === 1
    ? `Mail that also fits rule ${partly[0]} stops there.`
    : `Mail that also fits rule ${partly.slice(0, -1).join(", ")} or ${partly.at(-1)} stops there.`;
}
