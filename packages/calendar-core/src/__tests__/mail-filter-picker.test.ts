import {
  describeMailSearchFilters,
  getMailFilterOptions,
  getMailQuickFilters,
  groupMailFilterOptions,
  parseTypedSearchDay,
  removeMailActiveFilter,
  type MailFilterOptionsInput,
} from "../mail-filter-picker";

const now = new Date("2026-12-16T12:00:00Z");
const timezone = "Europe/Amsterdam";
const labelOptions = {
  now,
  timezone,
  accountEmail: "me@solace.test",
  contacts: [{ email: "ruben@solace.test", displayName: "Ruben" }],
};

function input(query: string, overrides: Partial<MailFilterOptionsInput> = {}): MailFilterOptionsInput {
  return {
    query,
    filters: { conditions: [] },
    context: {
      mailboxes: [
        { id: "inbox", name: "Inbox", role: "inbox" },
        { id: "archive", name: "Archive", role: "archive" },
        { id: "spam", name: "Junk Mail", role: "junk" },
      ],
      labels: [{ id: "l1", name: "Receipts" }],
    },
    people: [],
    accountEmail: "me@solace.test",
    currentMailboxId: "inbox",
    now,
    timezone,
    ...overrides,
  };
}

describe("describeMailSearchFilters", () => {
  it("says each filter in words", () => {
    const labels = describeMailSearchFilters(
      {
        conditions: [
          { from: "ruben@solace.test" },
          { hasAttachment: true },
          { after: "2026-11-01" },
          { before: "2025-11-01" },
          { from: "me@solace.test" },
          { isFlagged: true, negated: true },
          { inMailbox: { id: "archive", name: "Archive" } },
          { minSize: 5_000_000 },
          { text: "invoice", negated: true },
        ],
      },
      labelOptions,
    ).map((filter) => filter.label);
    expect(labels).toEqual([
      "From Ruben",
      "Has attachment",
      "After 1 Nov",
      "Before 1 Nov 2025",
      "From me",
      "Not starred",
      "In Archive",
      "Larger than 5 MB",
      "Without “invoice”",
    ]);
  });

  it("lists free text before the conditions", () => {
    const [first] = describeMailSearchFilters({ text: "report", conditions: [{ isUnread: true }] }, labelOptions);
    expect(first).toMatchObject({ label: "Has “report”", conditionIndex: null });
  });
});

describe("removeMailActiveFilter", () => {
  it("drops one field and a condition left empty", () => {
    const filters = { text: "report", conditions: [{ from: "a@solace.test", isUnread: true }, { hasAttachment: true }] };
    const active = describeMailSearchFilters(filters, labelOptions);
    const remove = (field: string) => {
      const filter = active.find((entry) => entry.field === field);
      if (!filter) throw new Error(`No ${field} filter`);
      return removeMailActiveFilter(filters, filter);
    };
    expect(remove("from").conditions).toEqual([{ isUnread: true }, { hasAttachment: true }]);
    expect(remove("hasAttachment").conditions).toEqual([{ from: "a@solace.test", isUnread: true }]);
    expect(remove("text")).toEqual({ conditions: filters.conditions });
  });
});

describe("getMailFilterOptions", () => {
  it("offers one-tap filters while empty, without the ones already on", () => {
    const options = getMailFilterOptions(input("", { filters: { conditions: [{ hasAttachment: true }] } }));
    expect(options.map((option) => option.label)).toEqual(["Unread", "Starred", "Last 7 days", "From me"]);
    expect(options.every((option) => option.section === "add")).toBe(true);
  });

  it("matches saved people and highlights the typed part of their name", () => {
    const options = getMailFilterOptions(input("ru", { people: [{ email: "ruben@solace.test", displayName: "Ruben" }] }));
    expect(options.map((option) => [option.section, option.label])).toEqual([
      ["people", "From Ruben"],
      ["people", "To Ruben"],
      ["words", "Subject has “ru”"],
      ["words", "Body has “ru”"],
    ]);
    expect(options[0]).toMatchObject({ condition: { from: "ruben@solace.test" }, match: { start: 5, end: 7 } });
  });

  it("reads typed words as filters, folders, labels and days", () => {
    expect(getMailFilterOptions(input("unr")).map((option) => option.label)).toEqual([
      "Unread",
      "Subject has “unr”",
      "Body has “unr”",
    ]);
    expect(getMailFilterOptions(input("arch"))[0]).toMatchObject({
      label: "In Archive",
      condition: { inMailbox: { id: "archive", name: "Archive" } },
    });
    expect(getMailFilterOptions(input("spam"))[0]?.label).toBe("In Spam");
    expect(getMailFilterOptions(input("inbox")).some((option) => option.label === "In Inbox")).toBe(false);
    expect(getMailFilterOptions(input("rec"))[0]?.label).toBe("Label Receipts");
    expect(getMailFilterOptions(input("week"))[0]).toMatchObject({ label: "Last 7 days", condition: { after: "2026-12-10" } });
    expect(getMailFilterOptions(input("1 nov")).slice(0, 2)).toMatchObject([
      { label: "After 1 Nov", condition: { after: "2026-11-01" } },
      { label: "Before 1 Nov", condition: { before: "2026-11-01" } },
    ]);
  });

  it("offers any name or address when nothing else matches", () => {
    expect(getMailFilterOptions(input("zebra")).map((option) => option.label)).toEqual([
      "From “zebra”",
      "To “zebra”",
      "Subject has “zebra”",
      "Body has “zebra”",
    ]);
  });
});

describe("parseTypedSearchDay", () => {
  it("reads days with or without a year", () => {
    expect(parseTypedSearchDay("2026-11-01", now, timezone)).toBe("2026-11-01");
    expect(parseTypedSearchDay("1 nov", now, timezone)).toBe("2026-11-01");
    expect(parseTypedSearchDay("Nov 1, 2025", now, timezone)).toBe("2025-11-01");
    expect(parseTypedSearchDay("december 3", now, timezone)).toBe("2026-12-03");
  });

  it("refuses days that do not exist and words that are not months", () => {
    expect(parseTypedSearchDay("31 feb", now, timezone)).toBeNull();
    expect(parseTypedSearchDay("2026-02-30", now, timezone)).toBeNull();
    expect(parseTypedSearchDay("1 no", now, timezone)).toBeNull();
    expect(parseTypedSearchDay("ruben", now, timezone)).toBeNull();
  });
});

describe("getMailQuickFilters", () => {
  it("starts Last 7 days six days back in the user's timezone and adds From me only with an address", () => {
    const at = new Date("2026-12-16T00:30:00Z");
    const amsterdam = getMailQuickFilters({ now: at, timezone: "Europe/Amsterdam", accountEmail: "me@solace.test" });
    expect(amsterdam.map((filter) => filter.label)).toEqual(["Unread", "Has attachment", "Starred", "Last 7 days", "From me"]);
    expect(amsterdam.find((filter) => filter.id === "week")?.condition).toEqual({ after: "2026-12-10" });
    expect(amsterdam.find((filter) => filter.id === "fromMe")?.condition).toEqual({ from: "me@solace.test" });

    const newYork = getMailQuickFilters({ now: at, timezone: "America/New_York" });
    expect(newYork.find((filter) => filter.id === "week")?.condition).toEqual({ after: "2026-12-09" });
    expect(newYork.some((filter) => filter.id === "fromMe")).toBe(false);
  });
});

describe("groupMailFilterOptions", () => {
  it("groups runs of one section and keeps each option's flat index", () => {
    const options = getMailFilterOptions(input("rec"));
    const groups = groupMailFilterOptions(options);
    expect(groups.map((group) => group.section)).toEqual(["filters", "words"]);
    expect(groups.flatMap((group) => group.entries.map((entry) => entry.index))).toEqual(options.map((_, index) => index));
  });
});
