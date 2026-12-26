import { normalizeEmailAddress } from "./mail-addresses";
import { getTrustedAuthResultsHeader, parseAuthResults, type MailAuthResultsFields } from "./mail-auth-header";
import { parseMailtoLink } from "./mail-mailto";

type HeaderAddress = { email?: string | null; name?: string | null };

/** Optional JMAP Email properties for Reply-To, the delivery headers and the SimpleLogin forward markers. */
export type MailSimpleLoginFields = MailAuthResultsFields & {
  replyTo?: HeaderAddress[] | null;
  "header:Delivered-To:asAddresses:all"?: (HeaderAddress[] | null)[] | null;
  "header:X-Original-To:asAddresses:all"?: (HeaderAddress[] | null)[] | null;
  "header:X-Solace-SimpleLogin:asText"?: string | null;
  "header:X-SimpleLogin-Envelope-To:asAddresses"?: HeaderAddress[] | null;
  "header:X-SimpleLogin-Unsub-Behaviour:asText"?: string | null;
  "header:List-Unsubscribe:asURLs"?: string[] | null;
};

export const SIMPLELOGIN_JMAP_PROPERTIES = [
  "replyTo",
  "header:Delivered-To:asAddresses:all",
  "header:X-Original-To:asAddresses:all",
  "header:X-Solace-SimpleLogin:asText",
  "header:X-SimpleLogin-Envelope-To:asAddresses",
  "header:X-SimpleLogin-Unsub-Behaviour:asText",
  "header:List-Unsubscribe:asURLs",
] as const;

export const SIMPLELOGIN_REVERSE_ALIAS_DOMAIN = "simplelogin.co";
const SIMPLELOGIN_APP_HOST = "app.simplelogin.io";
/** IMAP/JMAP keyword marking that the alias action already ran for this message. */
export const SIMPLELOGIN_DONE_KEYWORD = "$unsubscribed";

export type SimpleLoginActionKind = "alias-disable" | "contact-block" | "unsubscribe";

export type SimpleLoginActionMode = "run" | "undo";

export type SimpleLoginActionTarget =
  | { type: "mailto"; to: string; subject: string; body: string }
  | { type: "https"; url: string };

/** SimpleLogin has no email command to reverse an action, so undo opens its dashboard. */
export type SimpleLoginUndo = {
  label: string;
  confirmTitle: string;
  confirmMessage: string;
  confirmLabel: string;
  url: string;
};

export type SimpleLoginAction = {
  kind: SimpleLoginActionKind;
  label: string;
  pendingLabel: string;
  doneLabel: string;
  confirmTitle: string;
  confirmMessage: string;
  target: SimpleLoginActionTarget;
  undo: SimpleLoginUndo | null;
};

export type SimpleLoginForward = {
  alias: string | null;
  action: SimpleLoginAction | null;
};

const UNDO_COPY: Partial<Record<SimpleLoginActionKind, Omit<SimpleLoginUndo, "url">>> = {
  "alias-disable": {
    label: "Turn back on",
    confirmTitle: "Turn this alias back on?",
    confirmMessage:
      "SimpleLogin only turns aliases back on from its dashboard. This opens it with the alias selected so you can switch it on.",
    confirmLabel: "Open SimpleLogin",
  },
  "contact-block": {
    label: "Unblock",
    confirmTitle: "Unblock this sender?",
    confirmMessage:
      "SimpleLogin only unblocks senders from its dashboard. This opens it so you can unblock them in the alias's contacts.",
    confirmLabel: "Open SimpleLogin",
  },
};

const ACTION_COPY: Record<
  SimpleLoginActionKind,
  Omit<SimpleLoginAction, "kind" | "target" | "undo">
> = {
  "alias-disable": {
    label: "Disable alias",
    pendingLabel: "Disabling alias…",
    doneLabel: "Alias disabled",
    confirmTitle: "Disable this alias?",
    confirmMessage:
      "SimpleLogin stops forwarding all mail sent to this alias. You can turn it back on in SimpleLogin.",
  },
  "contact-block": {
    label: "Block sender",
    pendingLabel: "Blocking sender…",
    doneLabel: "Sender blocked",
    confirmTitle: "Block this sender?",
    confirmMessage:
      "SimpleLogin stops forwarding mail from this sender to your alias. You can unblock them in SimpleLogin.",
  },
  unsubscribe: {
    label: "Unsubscribe",
    pendingLabel: "Unsubscribing…",
    doneLabel: "Unsubscribed",
    confirmTitle: "Unsubscribe?",
    confirmMessage: "SimpleLogin stops forwarding these messages to you.",
  },
};

const DEFAULT_MAILTO_SUBJECT = "Unsubscribe";
const DEFAULT_MAILTO_BODY = "Please, unsubscribe me";

function emailDomain(email: string): string {
  const at = email.lastIndexOf("@");
  return at > 0 ? email.slice(at + 1) : "";
}

export function isSimpleLoginReverseAlias(email: string | null | undefined): boolean {
  if (!email) return false;
  return emailDomain(normalizeEmailAddress(email)) === SIMPLELOGIN_REVERSE_ALIAS_DOMAIN;
}

function senderLabel(from: HeaderAddress[] | null | undefined): string {
  const sender = from?.[0];
  return sender?.name?.trim() || sender?.email?.trim() || "The sender";
}

/** Reader notice for a verified forward: what the sender sees and where it was sent. */
export function getSimpleLoginForwardNotice(
  forward: SimpleLoginForward,
  from: HeaderAddress[] | null | undefined,
): { label: string; alias: string | null; detail: string } {
  return {
    label: "Sent to your SimpleLogin alias",
    alias: forward.alias,
    detail: `${senderLabel(from)} only sees the alias. Replies go back through SimpleLogin.`,
  };
}

/** Only a single reverse-alias recipient can carry a SimpleLogin command. */
function parseMailtoTarget(url: string): SimpleLoginActionTarget | null {
  const draft = parseMailtoLink(url);
  const to = draft?.to[0];
  if (
    !draft ||
    !to ||
    draft.to.length + draft.cc.length + draft.bcc.length !== 1 ||
    emailDomain(to) !== SIMPLELOGIN_REVERSE_ALIAS_DOMAIN
  ) {
    return null;
  }
  return {
    type: "mailto",
    to,
    subject: draft.subject || DEFAULT_MAILTO_SUBJECT,
    body: draft.body.trim() || DEFAULT_MAILTO_BODY,
  };
}

/** Host check by pattern: React Native's URL polyfill does not implement `hostname`. */
function parseHttpsTarget(url: string): SimpleLoginActionTarget | null {
  const match = url.match(/^https:\/\/([^/?#:@\s]+)(?::443)?(?:[/?#]|$)/i);
  if (!match || match[1]?.toLowerCase() !== SIMPLELOGIN_APP_HOST) return null;
  if (/\s/.test(url)) return null;
  return { type: "https", url };
}

const SIMPLELOGIN_DASHBOARD_URL = `https://${SIMPLELOGIN_APP_HOST}/dashboard/`;
const UNSUBSCRIBE_DISABLE_ALIAS = 2;

/** SimpleLogin signs but does not encrypt its `un.<base64url JSON [action, id]>.<signature>` subject. */
function decodeUnsubscribeSubject(subject: string): { action: number; id: number } | null {
  const encoded = subject.match(/^un\.([A-Za-z0-9_-]+)\./)?.[1];
  if (!encoded) return null;
  try {
    const base64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const payload: unknown = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")));
    if (
      Array.isArray(payload) &&
      typeof payload[0] === "number" &&
      Number.isSafeInteger(payload[1]) &&
      payload[1] > 0
    ) {
      return { action: payload[0], id: payload[1] };
    }
  } catch {
    return null;
  }
  return null;
}

function disabledAliasId(target: SimpleLoginActionTarget): number | null {
  if (target.type === "mailto") {
    const decoded = decodeUnsubscribeSubject(target.subject);
    return decoded?.action === UNSUBSCRIBE_DISABLE_ALIAS ? decoded.id : null;
  }
  const id = target.url.match(/\/dashboard\/unsubscribe\/(\d+)(?:[/?#]|$)/)?.[1];
  return id ? Number(id) : null;
}

function resolveUndo(
  kind: SimpleLoginActionKind,
  target: SimpleLoginActionTarget,
  alias: string | null,
): SimpleLoginUndo | null {
  const copy = UNDO_COPY[kind];
  if (!copy) return null;
  const aliasId = kind === "alias-disable" ? disabledAliasId(target) : null;
  const url = aliasId
    ? `${SIMPLELOGIN_DASHBOARD_URL}?highlight_alias_id=${aliasId}`
    : alias
      ? `${SIMPLELOGIN_DASHBOARD_URL}?query=${encodeURIComponent(alias)}`
      : SIMPLELOGIN_DASHBOARD_URL;
  return { ...copy, url };
}

function resolveActionKind(behaviour: string | null | undefined): SimpleLoginActionKind {
  const normalized = behaviour?.trim().toLowerCase();
  if (normalized === "alias-disable") return "alias-disable";
  if (normalized === "contact-block") return "contact-block";
  return "unsubscribe";
}

/** SimpleLogin forward details, only for messages Stalwart's DATA script marked and SimpleLogin signed. */
export function getSimpleLoginForward(
  message: MailSimpleLoginFields,
): SimpleLoginForward | null {
  if (message["header:X-Solace-SimpleLogin:asText"]?.trim().toLowerCase() !== "forward") {
    return null;
  }
  const { dkimDomains } = parseAuthResults(getTrustedAuthResultsHeader(message));
  if (!dkimDomains.includes(SIMPLELOGIN_REVERSE_ALIAS_DOMAIN)) return null;

  const aliasEmail = message["header:X-SimpleLogin-Envelope-To:asAddresses"]?.find(
    (entry) => entry.email?.trim(),
  )?.email;
  const alias = aliasEmail ? normalizeEmailAddress(aliasEmail) : null;

  let target: SimpleLoginActionTarget | null = null;
  for (const url of message["header:List-Unsubscribe:asURLs"] ?? []) {
    if (typeof url !== "string") continue;
    const trimmed = url.trim();
    target = parseMailtoTarget(trimmed) ?? parseHttpsTarget(trimmed);
    if (target) break;
  }

  const kind = resolveActionKind(message["header:X-SimpleLogin-Unsub-Behaviour:asText"]);
  return {
    alias,
    action: target
      ? { kind, ...ACTION_COPY[kind], target, undo: resolveUndo(kind, target, alias) }
      : null,
  };
}

/** Topmost-first Delivered-To addresses; Stalwart's own header is the first one. */
export function getDeliveredToAddresses(message: MailSimpleLoginFields): HeaderAddress[] {
  return (message["header:Delivered-To:asAddresses:all"] ?? []).flatMap(
    (instance) => instance ?? [],
  );
}

/** The plus or masked address the envelope named, which Stalwart notes on top when it maps one to this mailbox; null when it named the mailbox itself, undefined when this copy can't tell. */
export function getOriginalRecipient(message: MailSimpleLoginFields): string | null | undefined {
  const noted = message["header:X-Original-To:asAddresses:all"];
  if (!noted || getDeliveredToAddresses(message).length === 0) return undefined;
  return normalizeEmailAddress(noted[0]?.[0]?.email ?? "") || null;
}

export type SimpleLoginReplyNotice = {
  /** Set when every recipient is a reverse alias. */
  replyingThrough: { sender: string; alias: string } | null;
  /** Mailbox SimpleLogin accepts replies from, set when the chosen From differs. */
  requiredFrom: string | null;
};

export function getSimpleLoginReplyNotice(input: {
  message: MailSimpleLoginFields & { from?: HeaderAddress[] | null };
  recipients: readonly string[];
  fromEmail: string | null | undefined;
  receivingEmail: string | null | undefined;
}): SimpleLoginReplyNotice {
  const none = { replyingThrough: null, requiredFrom: null };
  const forward = getSimpleLoginForward(input.message);
  if (!forward || input.recipients.length === 0) return none;

  const reverseAliasCount = input.recipients.filter(isSimpleLoginReverseAlias).length;
  if (reverseAliasCount === 0) return none;

  const replyingThrough =
    forward.alias && reverseAliasCount === input.recipients.length
      ? { sender: senderLabel(input.message.from), alias: forward.alias }
      : null;

  const receiving = input.receivingEmail ? normalizeEmailAddress(input.receivingEmail) : null;
  const from = input.fromEmail ? normalizeEmailAddress(input.fromEmail) : null;
  const requiredFrom = receiving && from && receiving !== from ? receiving : null;

  return { replyingThrough, requiredFrom };
}
