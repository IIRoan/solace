import { formatPickerDate } from "./event-date";
import { getMailListAgeCutoff, type MailListAge } from "./mail-list-view-filter";
import {
  conditionToChip,
  formatSearchSize,
  type MailSearchChip,
  type MailSearchFilterCondition,
  type MailSearchFilters,
} from "./mail-search-filter";
import type { MailSearchContext } from "./mail-search-operators";
import {
  formatCalendarDayKey,
  formatInstantCalendarDayKey,
  parseCalendarDayKey,
  resolveTimezone,
} from "./timezone";

export type MailFilterIcon =
  | "person"
  | "recipient"
  | "words"
  | "attachment"
  | "unread"
  | "read"
  | "starred"
  | "date"
  | "folder"
  | "label"
  | "size";

export type MailFilterLabelOptions = {
  now: Date;
  timezone?: string | null;
  accountEmail?: string | null;
  contacts?: readonly { email: string; displayName?: string }[];
};

/** One filter that is on, in words; `conditionIndex` is null for the free text kept beside the conditions. */
export type MailActiveFilter = {
  key: string;
  label: string;
  icon: MailFilterIcon;
  conditionIndex: number | null;
  field: keyof MailSearchFilterCondition;
};

export type MailFilterOptionSection = "add" | "filters" | "people" | "words";

export const MAIL_FILTER_SECTION_TITLES: Record<MailFilterOptionSection, string> = {
  add: "Add",
  filters: "Filters",
  people: "People",
  words: "Words",
};

export type MailFilterOption = {
  id: string;
  section: MailFilterOptionSection;
  label: string;
  icon: MailFilterIcon;
  condition: MailSearchFilterCondition;
  email?: string;
  /** Where the typed text sits in `label`, to highlight it. */
  match?: { start: number; end: number };
};

export type MailFilterOptionsInput = {
  query: string;
  filters: MailSearchFilters;
  context: MailSearchContext;
  /** Saved contacts matching the query, best first. */
  people: readonly { email: string; displayName?: string }[];
  accountEmail?: string | null;
  /** The open folder, which a search already covers. */
  currentMailboxId?: string | null;
  now: Date;
  timezone?: string | null;
};

const PEOPLE_LIMIT = 2;
const NAMED_LIMIT = 3;

type QuickFilterInput = Pick<MailFilterOptionsInput, "accountEmail" | "now" | "timezone">;

type KeywordFilter = {
  id: string;
  label: string;
  icon: MailFilterIcon;
  aliases: readonly string[];
  condition: (input: QuickFilterInput) => MailSearchFilterCondition | null;
};

function sinceAge(age: MailListAge, input: QuickFilterInput): MailSearchFilterCondition | null {
  const timezone = resolveTimezone(input.timezone);
  const cutoff = getMailListAgeCutoff(age, input.now, timezone);
  return cutoff ? { after: formatInstantCalendarDayKey(new Date(cutoff.instant), timezone) } : null;
}

const KEYWORD_FILTERS: readonly KeywordFilter[] = [
  { id: "isUnread", label: "Unread", icon: "unread", aliases: ["new"], condition: () => ({ isUnread: true }) },
  { id: "isRead", label: "Read", icon: "read", aliases: ["seen", "opened"], condition: () => ({ isRead: true }) },
  { id: "hasAttachment", label: "Has attachment", icon: "attachment", aliases: ["files", "attachments"], condition: () => ({ hasAttachment: true }) },
  { id: "isFlagged", label: "Starred", icon: "starred", aliases: ["flagged", "star"], condition: () => ({ isFlagged: true }) },
  { id: "today", label: "Today", icon: "date", aliases: [], condition: (input) => sinceAge("today", input) },
  { id: "week", label: "Last 7 days", icon: "date", aliases: ["week"], condition: (input) => sinceAge("week", input) },
  { id: "month", label: "Last 30 days", icon: "date", aliases: ["month"], condition: (input) => sinceAge("month", input) },
  {
    id: "fromMe",
    label: "From me",
    icon: "person",
    aliases: ["sent", "mine"],
    condition: (input) => (input.accountEmail ? { from: input.accountEmail } : null),
  },
];

const QUICK_FILTER_IDS = new Set(["isUnread", "hasAttachment", "isFlagged", "week", "fromMe"]);

/** One-tap ways to narrow a search, offered before anything is typed; "Last 7 days" counts today, in the user's timezone. */
export function getMailQuickFilters(input: QuickFilterInput): MailFilterOption[] {
  return KEYWORD_FILTERS.flatMap((filter) => {
    const condition = QUICK_FILTER_IDS.has(filter.id) ? filter.condition(input) : null;
    return condition ? [{ id: filter.id, section: "add" as const, label: filter.label, icon: filter.icon, condition }] : [];
  });
}

/** Options in runs of one section each, keeping each option's place in the flat list for keyboard focus. */
export function groupMailFilterOptions(options: readonly MailFilterOption[]) {
  const groups: { section: MailFilterOptionSection; entries: { option: MailFilterOption; index: number }[] }[] = [];
  options.forEach((option, index) => {
    const last = groups[groups.length - 1];
    if (last?.section === option.section) last.entries.push({ option, index });
    else groups.push({ section: option.section, entries: [{ option, index }] });
  });
  return groups;
}

function wordStart(text: string, query: string): number {
  const lower = text.toLowerCase();
  if (lower.startsWith(query)) return 0;
  const at = lower.indexOf(` ${query}`);
  return at < 0 ? -1 : at + 1;
}

function option(
  section: MailFilterOptionSection,
  id: string,
  prefix: string,
  value: string,
  icon: MailFilterIcon,
  condition: MailSearchFilterCondition,
  query: string,
  email?: string,
): MailFilterOption {
  const word = wordStart(value, query);
  const at = word >= 0 ? word : value.toLowerCase().indexOf(query);
  return {
    id,
    section,
    label: `${prefix}${value}`,
    icon,
    condition,
    ...(email ? { email } : {}),
    ...(at >= 0 ? { match: { start: prefix.length + at, end: prefix.length + at + query.length } } : {}),
  };
}

function monthIndex(word: string): number {
  if (word.length < 3) return -1;
  for (let month = 0; month < 12; month += 1) {
    if (formatPickerDate(new Date(2000, month, 1), "MMMM").toLowerCase().startsWith(word)) return month;
  }
  return -1;
}

function dayKey(year: number, month: number, day: number): string | null {
  const date = new Date(year, month, day);
  if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) return null;
  return formatCalendarDayKey(date);
}

/** A typed day ("2026-11-01", "1 nov", "Nov 1 2025") as a day key; the year defaults to this one. */
export function parseTypedSearchDay(query: string, now: Date, timezone?: string | null): string | null {
  const text = query.trim().toLowerCase().replace(/,/g, " ").replace(/\s+/g, " ");
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (iso) return dayKey(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  const thisYear = Number(formatInstantCalendarDayKey(now, resolveTimezone(timezone)).slice(0, 4));
  const dayFirst = /^(\d{1,2}) ([a-z]+)\.?(?: (\d{4}))?$/.exec(text);
  const monthFirst = /^([a-z]+)\.? (\d{1,2})(?: (\d{4}))?$/.exec(text);
  const parts = dayFirst
    ? { day: dayFirst[1], month: dayFirst[2], year: dayFirst[3] }
    : monthFirst
      ? { day: monthFirst[2], month: monthFirst[1], year: monthFirst[3] }
      : null;
  if (!parts?.month) return null;
  const month = monthIndex(parts.month);
  if (month < 0) return null;
  return dayKey(parts.year ? Number(parts.year) : thisYear, month, Number(parts.day));
}

function formatFilterDay(key: string, options: MailFilterLabelOptions): string {
  const day = parseCalendarDayKey(key);
  if (!day) return key;
  const thisYear = formatInstantCalendarDayKey(options.now, resolveTimezone(options.timezone)).slice(0, 4);
  return formatPickerDate(day, key.slice(0, 4) === thisYear ? "d MMM" : "d MMM yyyy");
}

function formatFilterSize(bytes: number): string {
  const size = formatSearchSize(bytes);
  return /[KMG]$/.test(size) ? `${size.slice(0, -1)} ${size.slice(-1)}B` : `${size} bytes`;
}

function mailboxName(mailbox: { name?: string | null; role?: string | null }): string {
  const role = mailbox.role?.toLowerCase();
  return role === "junk" || role === "spam" ? "Spam" : (mailbox.name ?? "");
}

function personLabel(value: string, options: MailFilterLabelOptions): string {
  const lower = value.toLowerCase();
  if (options.accountEmail && lower === options.accountEmail.toLowerCase()) return "me";
  return options.contacts?.find((contact) => contact.email.toLowerCase() === lower)?.displayName?.trim() || value;
}

function plainChipLabel(
  chip: MailSearchChip,
  negated: boolean,
  options: MailFilterLabelOptions,
): { label: string; icon: MailFilterIcon } {
  const value = chip.value;
  const text = typeof value === "string" ? value : "";
  const name = typeof value === "object" ? value.name : "";
  switch (chip.field) {
    case "from":
      return { label: `From ${personLabel(text, options)}`, icon: "person" };
    case "to":
      return { label: `To ${personLabel(text, options)}`, icon: "recipient" };
    case "cc":
      return { label: `Cc ${personLabel(text, options)}`, icon: "recipient" };
    case "subject":
      return { label: `Subject has “${text}”`, icon: "words" };
    case "body":
      return { label: `Body has “${text}”`, icon: "words" };
    case "text":
      return { label: negated ? `Without “${text}”` : `Has “${text}”`, icon: "words" };
    case "hasAttachment":
      return { label: negated ? "No attachment" : "Has attachment", icon: "attachment" };
    case "before":
      return { label: `Before ${formatFilterDay(text, options)}`, icon: "date" };
    case "after":
      return { label: `After ${formatFilterDay(text, options)}`, icon: "date" };
    case "isFlagged":
      return { label: "Starred", icon: "starred" };
    case "isUnread":
      return { label: "Unread", icon: "unread" };
    case "isRead":
      return { label: "Read", icon: "read" };
    case "inMailbox":
      return { label: negated ? `Not in ${name}` : `In ${name}`, icon: "folder" };
    case "label":
      return { label: negated ? `Without label ${name}` : `Label ${name}`, icon: "label" };
    case "minSize":
      return { label: `Larger than ${formatFilterSize(Number(value))}`, icon: "size" };
    case "maxSize":
      return { label: `Smaller than ${formatFilterSize(Number(value))}`, icon: "size" };
    default:
      return { label: chip.label, icon: "words" };
  }
}

const PHRASED_NEGATIONS: readonly (keyof MailSearchFilterCondition)[] = ["text", "hasAttachment", "inMailbox", "label"];

function describeChip(
  chip: MailSearchChip,
  negated: boolean,
  options: MailFilterLabelOptions,
): { label: string; icon: MailFilterIcon } {
  const plain = plainChipLabel(chip, negated, options);
  if (!negated || PHRASED_NEGATIONS.includes(chip.field)) return plain;
  return { ...plain, label: `Not ${plain.label.charAt(0).toLowerCase()}${plain.label.slice(1)}` };
}

export function describeMailSearchFilters(
  filters: MailSearchFilters,
  options: MailFilterLabelOptions,
): MailActiveFilter[] {
  const active: MailActiveFilter[] = [];
  if (filters.text?.trim()) {
    active.push({ key: "text", label: `Has “${filters.text.trim()}”`, icon: "words", conditionIndex: null, field: "text" });
  }
  filters.conditions.forEach((condition, index) => {
    for (const chip of conditionToChip(condition)) {
      active.push({
        key: `${index}:${chip.field}`,
        conditionIndex: index,
        field: chip.field,
        ...describeChip(chip, condition.negated === true, options),
      });
    }
  });
  return active;
}

function hasConditionValue(condition: MailSearchFilterCondition): boolean {
  return Object.entries(condition).some(
    ([key, value]) => key !== "negated" && value !== undefined && value !== false && value !== "",
  );
}

/** Drops one filter; a condition left with nothing to match goes with it. */
export function removeMailActiveFilter(filters: MailSearchFilters, filter: MailActiveFilter): MailSearchFilters {
  if (filter.conditionIndex === null) return { conditions: filters.conditions };
  const conditions = filters.conditions.flatMap((condition, index) => {
    if (index !== filter.conditionIndex) return [condition];
    const next = { ...condition };
    delete next[filter.field];
    return hasConditionValue(next) ? [next] : [];
  });
  return { ...filters, conditions };
}

function keywordOptions(query: string, input: MailFilterOptionsInput): MailFilterOption[] {
  return KEYWORD_FILTERS.flatMap((filter) => {
    const matches = wordStart(filter.label, query) >= 0 || filter.aliases.some((alias) => alias.startsWith(query));
    const condition = matches ? filter.condition(input) : null;
    return condition ? [option("filters", filter.id, "", filter.label, filter.icon, condition, query)] : [];
  });
}

function namedOptions(query: string, input: MailFilterOptionsInput): MailFilterOption[] {
  const folders = input.context.mailboxes
    .filter((mailbox) => mailbox.id !== input.currentMailboxId)
    .map((mailbox) => ({ id: mailbox.id, name: mailboxName(mailbox), role: mailbox.role?.toLowerCase() ?? "" }))
    .filter((mailbox) => mailbox.name && (wordStart(mailbox.name, query) >= 0 || mailbox.role.startsWith(query)))
    .slice(0, NAMED_LIMIT)
    .map((mailbox) =>
      option("filters", `in:${mailbox.id}`, "In ", mailbox.name, "folder", { inMailbox: { id: mailbox.id, name: mailbox.name } }, query),
    );
  const labels = input.context.labels
    .filter((label) => wordStart(label.name, query) >= 0)
    .slice(0, NAMED_LIMIT)
    .map((label) => option("filters", `label:${label.id}`, "Label ", label.name, "label", { label: { id: label.id, name: label.name } }, query));
  return [...folders, ...labels];
}

function dateOptions(query: string, input: MailFilterOptionsInput): MailFilterOption[] {
  const key = parseTypedSearchDay(query, input.now, input.timezone);
  if (!key) return [];
  const day = formatFilterDay(key, input);
  return [
    { id: `after:${key}`, section: "filters", label: `After ${day}`, icon: "date", condition: { after: key } },
    { id: `before:${key}`, section: "filters", label: `Before ${day}`, icon: "date", condition: { before: key } },
  ];
}

function peopleOptions(query: string, typed: string, input: MailFilterOptionsInput, quiet: boolean): MailFilterOption[] {
  const people = input.people.slice(0, PEOPLE_LIMIT);
  if (people.length === 0) {
    // A name nobody saved can still be searched, unless the words already named another filter.
    if (quiet) return [];
    return [
      option("people", "from", "From ", `“${typed}”`, "person", { from: typed }, query),
      option("people", "to", "To ", `“${typed}”`, "recipient", { to: typed }, query),
    ];
  }
  return people.flatMap((person) => {
    const name = person.displayName?.trim() || person.email;
    return [
      option("people", `from:${person.email}`, "From ", name, "person", { from: person.email }, query, person.email),
      option("people", `to:${person.email}`, "To ", name, "recipient", { to: person.email }, query, person.email),
    ];
  });
}

export function getMailFilterOptions(input: MailFilterOptionsInput): MailFilterOption[] {
  const typed = input.query.trim().replace(/\s+/g, " ");
  const taken = new Set(input.filters.conditions.map((condition) => JSON.stringify(condition)));
  const query = typed.toLowerCase();
  const filters = typed ? [...keywordOptions(query, input), ...namedOptions(query, input), ...dateOptions(query, input)] : [];
  const options = typed
    ? [
        ...filters,
        ...peopleOptions(query, typed, input, filters.length > 0),
        option("words", "subject", "Subject has ", `“${typed}”`, "words", { subject: typed }, query),
        option("words", "body", "Body has ", `“${typed}”`, "words", { body: typed }, query),
      ]
    : getMailQuickFilters(input);
  return options.filter((entry) => !taken.has(JSON.stringify(entry.condition)));
}
