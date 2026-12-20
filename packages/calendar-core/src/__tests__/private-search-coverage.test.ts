import {
  collectPrivateMailTitles,
  parsePrivateSearchCoverage,
  privateSearchCoverageText,
  unknownPrivateSearchCoverage,
  withPrivateSearchBodyCoverage,
} from "../private-search-coverage";

function collect(total: number, mailboxIds = ["inbox"]) {
  return collectPrivateMailTitles({
    mailboxIds,
    loadPage: async (id, position, limit) => ({
      total,
      messages: Array.from(
        { length: Math.min(limit, Math.max(0, total - position)) },
        (_, index) => ({ id: `${id}:${position + index}`, subject: "Fixture" }),
      ),
    }),
  });
}

describe("private search coverage", () => {
  it("continues after a full page without a total", async () => {
    const result = await collectPrivateMailTitles({
      mailboxIds: ["inbox"],
      loadPage: async (_, position, limit) => ({
        total: 0,
        messages: Array.from({ length: Math.min(limit, 101 - position) }, (_, i) => ({ id: String(position + i) })),
      }),
    });
    expect(result.documents).toHaveLength(101);
    expect(result.coverage.titles.state).toBe("complete");
  });

  it("treats missing, newer and malformed metadata as unknown", () => {
    for (const value of [
      undefined,
      null,
      { version: 2 },
      { ...unknownPrivateSearchCoverage(), extra: true },
      { version: 1, titles: { state: "complete", indexedMessages: -1 } },
    ]) {
      expect(parsePrivateSearchCoverage(value).titles.state).toBe("unknown");
    }
  });
  it("distinguishes an exhausted exact boundary from omitted history", async () => {
    expect((await collect(800)).coverage.titles.state).toBe("complete");
    expect((await collect(801)).coverage.titles.reasons).toContain(
      "mailbox_message_limit",
    );
    expect(
      (
        await collect(
          1,
          Array.from({ length: 13 }, (_, index) => String(index)),
        )
      ).coverage.titles.reasons,
    ).toContain("mailbox_limit");
    const global = await collect(
      800,
      Array.from({ length: 12 }, (_, index) => String(index)),
    );
    expect(global.documents).toHaveLength(6000);
    expect(global.coverage.titles.reasons).toContain("message_limit");
  });
  it("counts unique messages rather than adding folder totals", async () => {
    const result = await collectPrivateMailTitles({
      mailboxIds: ["inbox", "archive"],
      loadPage: async () => ({ total: 1, messages: [{ id: "same" }] }),
    });
    expect(result.coverage.titles.indexedMessages).toBe(1);
    expect(result.coverage.titles.examinedMailboxes).toBe(2);
  });
  it.each(["rejected", "unexpectedly empty"])("recovers a %s page without reloading successful pages", async (failure) => {
    const positions: number[] = [];
    const result = await collectPrivateMailTitles({
      mailboxIds: ["inbox"],
      loadPage: async (_, position) => {
        positions.push(position);
        if (positions.length === 2) {
          if (failure === "rejected") throw new Error("interrupted");
          return { total: 2, messages: [] };
        }
        return { total: 2, messages: [{ id: position ? "original" : "reply" }] };
      },
    });
    expect(positions).toEqual([0, 1, 1]);
    expect(result.documents.map((doc) => doc.messageId)).toEqual(["reply", "original"]);
    expect(result.coverage.titles.state).toBe("complete");
  });
  it("does not retry a page if the session ends during the delay", async () => {
    jest.useFakeTimers();
    try {
      let active = true;
      const loadPage = jest.fn(async () => { throw new Error("interrupted"); });
      const pending = collectPrivateMailTitles({
        mailboxIds: ["inbox"],
        isCurrent: () => active,
        loadPage,
      });
      await jest.advanceTimersByTimeAsync(0);
      active = false;
      const cancelled = expect(pending).rejects.toThrow("Private search was cancelled");
      await jest.runAllTimersAsync();
      await cancelled;
      expect(loadPage).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });
  it("keeps observed documents and reports a failed page as partial", async () => {
    let failures = 0;
    const result = await collectPrivateMailTitles({
      mailboxIds: ["inbox", "unavailable"],
      loadPage: async (id) => {
        if (id === "unavailable") {
          failures += 1;
          throw new Error("offline");
        }
        return { total: 1, messages: [{ id: "m1" }] };
      },
    });
    expect(failures).toBe(2);
    expect(result.documents).toHaveLength(1);
    expect(result.coverage.titles.reasons).toEqual(["fetch_failure"]);
  });
  it("reports excerpt limits even after body backfill has completed", async () => {
    const result = await collect(2);
    const coverage = withPrivateSearchBodyCoverage(
      result.coverage,
      result.documents.map((document) => ({ ...document, body: "excerpt" })),
    );
    expect(parsePrivateSearchCoverage(coverage)).toEqual(coverage);
    expect(coverage.bodies.pendingMessages).toBe(0);
    expect(privateSearchCoverageText(coverage)).toContain(
      "5000 characters each",
    );
  });
  it("says an index without coverage is still indexing instead of asking for a rebuild", () => {
    const text = privateSearchCoverageText(unknownPrivateSearchCoverage());
    expect(text).toBe("Mail is still indexing on this device. Results fill in as it finishes.");
    expect(text).not.toMatch(/rebuild/i);
  });
});
