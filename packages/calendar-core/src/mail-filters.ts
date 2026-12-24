import type { JmapMailbox } from "./mail-jmap-types";
import {
  buildMailRuleSet,
  MAIL_RULE_FOLDER_GONE,
  MAIL_RULES_MAX,
  readMailRules,
  isStillRule,
  sameMailRule,
  type MailRule,
  type MailRuleEntry,
  type MailRuleGuard,
} from "./mail-rules";
import {
  SENDER_LISTS_MAX_ENTRIES,
  withoutSenderEntry,
  withSenderEntry,
  type SenderListEntry,
  type SenderListName,
  type SenderLists,
} from "./mail-sender-lists";
import type { JmapMethodCallLike } from "./mail-server-policy";
import * as z from "./zod";

/** Everything that decides where new mail lands: sender lists first, then the auto-reply, then rules. */
export type MailFilters = SenderLists & {
  rules: MailRuleEntry[];
  guards: MailRuleGuard[];
  /** Read together with the rules, so a rule never looks broken because a folder list is old. */
  folders: JmapMailbox[];
  /** Another app's Sieve script is active; saving here would switch it off, so nothing is saved. */
  otherScript: boolean;
  /** Moves with every saved entry, rule or auto-reply. */
  state: string;
};

export type MailFilterChange =
  | { type: "sender"; entry: string; list: SenderListName | null }
  | { type: "removeSender"; entry: string; list: SenderListName }
  | { type: "saveRule"; id: null; rule: MailRule }
  | { type: "saveRule"; id: string; rule: MailRule; opened: MailRule }
  | { type: "enableRule"; id: string; enabled: boolean }
  | { type: "moveRule"; id: string; to: number }
  | { type: "deleteRule"; id: string; opened: MailRule | string | undefined };

export const MAIL_FILTERS_USING = [
  "urn:ietf:params:jmap:core",
  "urn:ietf:params:jmap:mail",
  "urn:stalwart:jmap",
  "urn:ietf:params:jmap:sieve",
];
export const MAIL_FILTERS_OTHER_SCRIPT =
  "Another app's mail filter script is active on this mailbox. Solace won't replace it. Turn it off in the app that made it to use this page.";

export const MAIL_FILTERS_LOAD_FAILED = "Couldn't load your senders and rules";
export const MAIL_FILTERS_SAVE_FAILED = "Couldn't save this change.";
export const MAIL_FILTERS_CHANGED_MEANWHILE = "Your filters changed while this was being saved. Try again.";

const NOT_SAVED = "The mail server didn't save this change.";
const MANAGED_SCRIPT = "managed";
const NEW_RULE_ID = "new-rule";
const LIST_OBJECTS = { blocked: "x:BlockedSender", allowed: "x:SafeSender" } as const;
const LIST_NAMES = ["blocked", "allowed"] as const;

/** A refusal worth telling the user about. */
export class MailFilterError extends Error {
  override name = "MailFilterError";
}

export function buildMailFiltersGetCalls(accountId: string): JmapMethodCallLike[] {
  return [
    // Its state is read before the rest, so a change in between makes the state old, never the lists.
    ["SieveScript/get", { accountId, ids: null, properties: ["name", "isActive"] }, "g1"],
    ["x:BlockedSender/get", { accountId, ids: null }, "g2"],
    ["x:SafeSender/get", { accountId, ids: null }, "g3"],
    ["x:MailRule/get", { accountId, ids: null }, "g4"],
    ["Mailbox/get", { accountId, properties: ["id", "name", "role", "parentId", "sortOrder"] }, "g5"],
  ];
}

const senderListSchema = z.object({
  list: z.array(z.object({ id: z.string(), address: z.string() })),
});
const mailRulesSchema = z.object({
  list: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      isEnabled: z.boolean(),
      position: z.number(),
      conditions: z.record(z.string(), z.unknown()),
      actions: z.record(z.string(), z.unknown()),
    }),
  ),
});
const scriptsSchema = z.object({
  state: z.string(),
  list: z.array(z.object({ name: z.string().nullish(), isActive: z.boolean() })),
});
const foldersSchema = z.object({
  state: z.string(),
  list: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      role: z.string().nullish(),
      parentId: z.string().nullish(),
      sortOrder: z.number().optional(),
    }),
  ),
});

/** Finds an answer by its call's own id: a write looks up what it destroys with the same methods. */
function answer<T>(schema: z.ZodType<T>, responses: readonly JmapMethodCallLike[], method: string, callId: string): T {
  const parsed = schema.safeParse(responses.find(([name, , id]) => name === method && id === callId)?.[1]);
  if (!parsed.success) throw new MailFilterError("The mail server sent filters Solace couldn't read.");
  return parsed.data;
}

/** The folders as stored: names of folders the user made are still sealed. */
export function parseMailFilterFolders(responses: readonly JmapMethodCallLike[]): { state: string; list: JmapMailbox[] } {
  return answer(foldersSchema, responses, "Mailbox/get", "g5");
}

export function parseMailFilters(responses: readonly JmapMethodCallLike[], folders: JmapMailbox[]): MailFilters {
  const senders = (method: string, callId: string): SenderListEntry[] =>
    answer(senderListSchema, responses, method, callId).list.map(({ id, address }) => ({ id, address }));
  const scripts = answer(scriptsSchema, responses, "SieveScript/get", "g1");
  return {
    blocked: senders("x:BlockedSender/get", "g2"),
    allowed: senders("x:SafeSender/get", "g3"),
    ...readMailRules(answer(mailRulesSchema, responses, "x:MailRule/get", "g4").list),
    folders,
    otherScript: scripts.list.some((script) => script.isActive && script.name !== MANAGED_SCRIPT),
    state: scripts.state,
  };
}

function requireRule(rules: MailRuleEntry[], id: string): number {
  const index = rules.findIndex((entry) => entry.id === id);
  if (index < 0) throw new MailFilterError("This rule was already deleted.");
  return index;
}

/** The filters after a change; the client sends the difference. */
export function applyMailFilterChange(filters: MailFilters, change: MailFilterChange): MailFilters {
  if (change.type === "sender") {
    const next = withSenderEntry(filters, change.entry, change.list);
    if (change.list && next[change.list].length > SENDER_LISTS_MAX_ENTRIES) {
      throw new MailFilterError(`This list is full at ${SENDER_LISTS_MAX_ENTRIES} entries. Remove one first.`);
    }
    return next;
  }
  if (change.type === "removeSender") return withoutSenderEntry(filters, change.entry, change.list);
  const rules = [...filters.rules];
  if (change.type === "saveRule" && change.rule.moveTo && !filters.folders.some(({ id }) => id === change.rule.moveTo)) {
    throw new MailFilterError(MAIL_RULE_FOLDER_GONE);
  }
  if (change.type === "saveRule" && change.id === null) {
    // Saving again after an answer got lost must not add the same rule twice.
    if (rules.some(({ enabled, rule }) => enabled && rule && sameMailRule(rule, change.rule))) return { ...filters, rules };
    if (rules.length >= MAIL_RULES_MAX) throw new MailFilterError(`You can keep up to ${MAIL_RULES_MAX} rules.`);
    rules.push({ id: NEW_RULE_ID, enabled: true, position: rules.length + 1, rule: change.rule });
    return { ...filters, rules };
  }
  const index = requireRule(rules, change.id);
  const entry = rules[index];
  if (!entry) return filters;
  if (change.type === "saveRule") {
    if (!entry.rule) throw new MailFilterError("This rule was made outside Solace, so it can't be changed here.");
    if (sameMailRule(entry.rule, change.rule)) return { ...filters, rules };
    if (!sameMailRule(entry.rule, change.opened)) {
      throw new MailFilterError("This rule has changed since you opened it, so your version wasn't saved. Open it again to see the new version.");
    }
    rules[index] = { ...entry, rule: change.rule };
  } else if (change.type === "enableRule") {
    rules[index] = { ...entry, enabled: change.enabled };
  } else {
    if (change.type === "deleteRule" && !isStillRule(entry, change.opened)) {
      const next = entry.rule ? "Open it again to see the new version." : "Check it in the app that made it, then try again.";
      throw new MailFilterError(`This rule has changed since you opened it, so it wasn't deleted. ${next}`);
    }
    rules.splice(index, 1);
    if (change.type === "moveRule") rules.splice(change.to, 0, entry);
  }
  return { ...filters, rules };
}

/** The filters with a change the server already saved; one that no longer fits them is left out. */
export function withSavedMailFilterChange(filters: MailFilters, change: MailFilterChange): MailFilters {
  try {
    return applyMailFilterChange(filters, change);
  } catch {
    return filters;
  }
}

/** What a screen shows while changes are on their way; a rule's form stays open instead until the server has the rule. */
export function withPendingMailFilterChanges(stored: MailFilters, pending: readonly MailFilterChange[]): MailFilters {
  return pending.filter(({ type }) => type !== "saveRule").reduce(withSavedMailFilterChange, stored);
}

/** What is left to save, worked out from what the server holds now; a saved rule is not saved again, only missing spam guards are put back. */
export function remainingMailFilterCalls(
  accountId: string,
  stored: MailFilters,
  change: MailFilterChange,
  ruleSaved: boolean,
): JmapMethodCallLike[][] {
  const next = ruleSaved ? { ...stored, rules: [...stored.rules] } : applyMailFilterChange(stored, change);
  return buildMailFiltersSetCalls(accountId, stored, next);
}

/** The requests, sent in order, that bring the server from `current` to `next`: an entry leaves one list only once the other holds it. */
export function buildMailFiltersSetCalls(
  accountId: string,
  current: MailFilters,
  next: MailFilters,
): JmapMethodCallLike[][] {
  const creates: JmapMethodCallLike[] = [];
  const destroys: JmapMethodCallLike[] = [];
  for (const list of LIST_NAMES) {
    const before = new Set(current[list].map(({ address }) => address));
    const after = new Set(next[list].map(({ address }) => address));
    const added = next[list].filter(({ address }) => !before.has(address));
    const removed = current[list].filter(({ address }) => !after.has(address));
    const method = `${LIST_OBJECTS[list]}/set`;
    if (added.length > 0) {
      const create = Object.fromEntries(added.map(({ address }, index) => [`s${index}`, { address }]));
      creates.push([method, { accountId, create }, `c-${list}`]);
    }
    if (removed.length > 0) destroys.push([method, { accountId, destroy: removed.map(({ id }) => id) }, `d-${list}`]);
  }
  const rules = next.rules === current.rules ? null : buildMailRuleSet(current, next.rules);
  const saveRules: JmapMethodCallLike[] = rules ? [["x:MailRule/set", { accountId, ...rules }, "r"]] : [];
  return [creates, destroys, saveRules].filter((calls) => calls.length > 0);
}

/** Makes a step do nothing once the filters moved on from `state`: these objects take no `ifInState`, but a call whose reference fails is refused whole. */
export function onlyInMailFilterState(accountId: string, state: string, calls: readonly JmapMethodCallLike[]): JmapMethodCallLike[] {
  const unchanged = { resultOf: "s", name: "SieveScript/set", path: "/destroyed" };
  return [
    ["SieveScript/set", { accountId, ifInState: state }, "s"],
    ...calls.flatMap(([method, { destroy = [], ...args }, id]): JmapMethodCallLike[] => {
      const lookup = { resultOf: `${id}-ids`, name: method.replace("/set", "/get"), path: "/list/*/id" };
      return [
        [lookup.name, { accountId, ids: destroy, "#properties": unchanged }, lookup.resultOf],
        [method, { ...args, "#destroy": lookup }, id],
      ];
    }),
  ];
}

const setErrorSchema = z.object({ type: z.string(), description: z.string().nullish() });
const setErrorsSchema = z.record(z.string(), setErrorSchema).nullish();
const setAnswerSchema = z.object({
  created: z.record(z.string(), z.object({ id: z.string() })).nullish(),
  updated: z.record(z.string(), z.unknown()).nullish(),
  destroyed: z.array(z.string()).nullish(),
  notCreated: setErrorsSchema,
  notUpdated: setErrorsSchema,
  notDestroyed: setErrorsSchema,
});

const lookupSchema = z.object({ notFound: z.array(z.string()).nullish() });

const setArgsSchema = z.object({
  create: z.record(z.string(), z.unknown()).default({}),
  update: z.record(z.string(), z.unknown()).default({}),
  destroy: z.array(z.string()).default([]),
});

/** Whether the server confirms every single change: false when someone else saved first, an error when it refuses; an entry someone else already added or removed counts as done. */
export function confirmMailFiltersSet(calls: readonly JmapMethodCallLike[], responses: readonly JmapMethodCallLike[]): boolean {
  if (responses.some(([name, error]) => name === "error" && error.type === "stateMismatch")) return false;
  for (const [method, args, callId] of calls) {
    const parsed = setAnswerSchema.safeParse(responses.find(([name, , id]) => name === method && id === callId)?.[1]);
    if (!parsed.success) throw new MailFilterError(NOT_SAVED);
    const { created, updated, destroyed, notCreated, notUpdated, notDestroyed } = parsed.data;
    const errors = [
      ...Object.values(notCreated ?? {}).filter(({ type }) => type !== "alreadyExists"),
      ...Object.values(notUpdated ?? {}),
      ...Object.values(notDestroyed ?? {}).filter(({ type }) => type !== "notFound"),
    ];
    const error = errors[0];
    if (!error) {
      const asked = setArgsSchema.parse(args);
      const gone = lookupSchema.safeParse(responses.find(([, , id]) => id === `${callId}-ids`)?.[1]).data?.notFound;
      const confirmed =
        Object.keys(asked.create).every((id) => id in { ...created, ...notCreated }) &&
        Object.keys(asked.update).every((id) => id in { ...updated }) &&
        asked.destroy.every((id) => destroyed?.includes(id) || gone?.includes(id) || id in { ...notDestroyed });
      if (!confirmed) throw new MailFilterError(NOT_SAVED);
      continue;
    }
    if (error.type === "forbidden") return false;
    if (error.type === "notFound") throw new MailFilterError("This rule was already deleted.");
    if (error.type === "overQuota") throw new MailFilterError("The mail server can't store more entries. Remove one first.");
    throw new MailFilterError("The mail server refused this change.");
  }
  return true;
}
