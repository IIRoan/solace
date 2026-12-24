import {
  LIST_DENSITY_OPTIONS,
  MAIL_AUTO_ADVANCE_OPTIONS,
  MAIL_SWIPE_ACTION_OPTIONS,
  MARK_AS_READ_DELAY_OPTIONS,
  UNDO_TOAST_DURATION_OPTIONS,
} from "@workspace/calendar-core";
import type { AccountSheetSearchEntry } from "@workspace/native-core/lib/account-sheet-model";

const COMPOSING = "Composing";
const DISPLAY = "Content & display";
const LIST = "Message list";

/** Settings inside the mail-only pages of the account drawer. */
export const MAIL_SETTINGS_SEARCH_ENTRIES: AccountSheetSearchEntry[] = [
  {
    pageId: "composing",
    label: "Auto-select reply identity",
    location: COMPOSING,
    keywords: "from address",
  },
  {
    pageId: "composing",
    label: "Plain text only",
    location: COMPOSING,
    keywords: "html format",
  },
  {
    pageId: "composing",
    label: "Signature position",
    location: `${COMPOSING} · Signature position`,
    keywords: "above below quote reply forward",
  },
  {
    pageId: "composing",
    label: "Remove photo location",
    location: COMPOSING,
    keywords: "image metadata exif gps camera",
  },
  {
    pageId: "composing",
    label: "Undo send",
    location: `${COMPOSING} · Undo send`,
    keywords: "cancel unsend delay recall",
  },
  { pageId: "composing", label: "Signature separator", location: COMPOSING },
  {
    pageId: "composing",
    label: "Attachment reminder",
    location: COMPOSING,
    keywords: "keywords forgot",
  },
  {
    pageId: "security",
    label: "Sign messages with my key",
    location: "Security · Signing",
    keywords: "pgp openpgp signature verify public key fingerprint",
  },
  {
    pageId: "templates",
    label: "Templates",
    location: "Templates",
    keywords: "saved reply canned response snippet",
  },
  {
    pageId: "signatures",
    label: "Signatures",
    location: "Signatures",
    keywords: "sign-off sign off footer default new message reply forward",
  },
  {
    pageId: "mail-senders",
    label: "Blocked and allowed",
    location: "Blocked and allowed",
    keywords: "block allow trust safe sender domain address spam junk",
  },
  {
    pageId: "mail-rules",
    label: "Rules",
    location: "Rules",
    keywords: "filter sort move folder mailing list mark as read sieve",
  },
  {
    pageId: "auto-reply",
    label: "Auto-reply",
    location: "Auto-reply",
    keywords: "vacation away out of office",
  },
  {
    pageId: "masked-addresses",
    label: "Masked addresses",
    location: "Masked addresses",
    keywords: "alias hide my email disposable spam",
  },
  {
    pageId: "mail-display",
    label: "Remote images",
    location: `${DISPLAY} · Remote images`,
    keywords: "ask block allow external content",
  },
  {
    pageId: "mail-display",
    label: "Trusted senders",
    location: `${DISPLAY} · Trusted senders`,
    keywords: "add allow",
  },
  {
    pageId: "mail-display",
    label: "Block tracking pixels",
    location: `${DISPLAY} · Privacy`,
    keywords: "trackers",
  },
  {
    pageId: "mail-display",
    label: "Confirm links before opening",
    location: `${DISPLAY} · Privacy`,
    keywords: "links phishing warning",
  },
  {
    pageId: "mail-display",
    label: "Email appearance",
    location: `${DISPLAY} · Email appearance`,
    keywords: "dark light original mode theme reader",
  },
  ...LIST_DENSITY_OPTIONS.map((option) => ({
    pageId: "mail-list",
    label: option.label,
    location: `${LIST} · Density`,
    keywords: "spacing",
  })),
  ...MARK_AS_READ_DELAY_OPTIONS.map((option) => ({
    pageId: "mail-list",
    label: option.label,
    location: `${LIST} · Mark as read`,
    keywords: "read opened",
  })),
  ...MAIL_AUTO_ADVANCE_OPTIONS.map((option) => ({
    pageId: "mail-list",
    label: option.label,
    location: `${LIST} · After archiving or deleting`,
    keywords: "auto advance next previous reader",
  })),
  ...UNDO_TOAST_DURATION_OPTIONS.map((option) => ({
    pageId: "mail-list",
    label: option.label,
    location: `${LIST} · Undo window`,
    keywords: "toast",
  })),
  ...["Swipe right", "Swipe left"].map((label) => ({
    pageId: "mail-list",
    label,
    location: `${LIST} · ${label}`,
    keywords: `gesture ${MAIL_SWIPE_ACTION_OPTIONS.map((option) => option.label).join(" ")}`,
  })),
  {
    pageId: "mail-list",
    label: "Expand threads in list",
    location: `${LIST} · Conversations`,
    keywords: "conversation",
  },
  {
    pageId: "mail-list",
    label: "Show label chips",
    location: `${LIST} · Conversations`,
    keywords: "labels tags",
  },
];
