import {
  flattenMailboxMessagesCache,
  insertMessagesIntoMailboxCache,
  nextMailboxPosition,
  patchMailboxMessagesCache,
  patchSingleMailboxMessageCache,
  removeMessagesFromMailboxCache,
} from "./mail-message-cache";
import type { JmapEmailMessage } from "./types";

function message(id: string): JmapEmailMessage {
  return {
    id,
    keywords: {},
    mailboxIds: {},
  };
}

describe("mail-message-cache", () => {
  it("flattens infinite-query mailbox pages", () => {
    const flattened = flattenMailboxMessagesCache({
      pages: [
        { messages: [message("1"), message("2")], total: 3, position: 0 },
        { messages: [message("3")], total: 3, position: 2 },
      ],
      pageParams: [0, 2],
    });

    expect(flattened.map((entry) => entry.id)).toEqual(["1", "2", "3"]);
  });

  it("patches messages across infinite-query pages", () => {
    const data = {
      pages: [
        { messages: [message("1"), message("2")], total: 2, position: 0 },
      ],
      pageParams: [0],
    };

    const updated = patchSingleMailboxMessageCache(data, "2", () => ({
      subject: "Updated",
    }));

    expect(updated).not.toBeNull();
    if (!updated || !("pages" in updated)) {
      throw new Error("expected infinite-query cache data");
    }
    expect(updated.pages[0]?.messages[1]?.subject).toBe("Updated");
  });

  it("preserves unchanged page references when patching one page", () => {
    const unchangedPage = {
      messages: [message("1"), message("2")],
      total: 3,
      position: 0,
    };
    const changedPage = {
      messages: [message("3")],
      total: 3,
      position: 2,
    };
    const data = {
      pages: [unchangedPage, changedPage],
      pageParams: [0, 2],
    };

    const updated = patchSingleMailboxMessageCache(data, "3", () => ({
      subject: "Updated",
    }));

    expect(updated).not.toBeNull();
    if (!updated || !("pages" in updated)) {
      throw new Error("expected infinite-query cache data");
    }
    expect(updated.pages[0]).toBe(unchangedPage);
    expect(updated.pages[1]).not.toBe(changedPage);
    expect(updated.pages[1]?.messages[0]?.subject).toBe("Updated");
  });

  it("patches legacy single-page cache data", () => {
    const data = {
      messages: [message("1"), message("2")],
      total: 2,
    };

    const updated = patchMailboxMessagesCache(
      data,
      new Set(["1"]),
      () => ({ subject: "Legacy" }),
    );

    expect(updated).not.toBeNull();
    if (!updated || !("messages" in updated)) {
      throw new Error("expected legacy cache data");
    }
    expect(updated.messages[0]?.subject).toBe("Legacy");
  });

  it("removes messages from infinite-query and legacy caches", () => {
    const infinite = {
      pages: [
        { messages: [message("1"), message("2")], total: 2, position: 0 },
      ],
      pageParams: [0],
    };
    const legacy = {
      messages: [message("1"), message("2")],
      total: 2,
    };

    const removedInfinite = removeMessagesFromMailboxCache(
      infinite,
      new Set(["2"]),
    );
    const removedLegacy = removeMessagesFromMailboxCache(legacy, new Set(["1"]));

    expect(removedInfinite).not.toBeNull();
    expect(removedLegacy).not.toBeNull();
    if (!removedInfinite || !("pages" in removedInfinite)) {
      throw new Error("expected infinite-query cache data");
    }
    if (!removedLegacy || !("messages" in removedLegacy)) {
      throw new Error("expected legacy cache data");
    }

    expect(removedInfinite.pages[0]?.messages.map((entry) => entry.id)).toEqual(
      ["1"],
    );
    expect(removedLegacy.messages.map((entry) => entry.id)).toEqual(["2"]);
  });

  it("asks for the next page behind what is listed, also after mail left any of the pages or came back", () => {
    const next = (data: ReturnType<typeof removeMessagesFromMailboxCache>) => {
      if (!data || !("pages" in data)) throw new Error("expected infinite-query cache data");
      const last = data.pages.at(-1);
      if (!last) throw new Error("expected a page");
      return nextMailboxPosition(last, data.pages);
    };
    const data = {
      pages: [
        { messages: [message("1"), message("2")], total: 5, position: 0 },
        { messages: [message("3"), message("4")], total: 5, position: 2 },
      ],
      pageParams: [0, 2],
    };
    expect(next(data)).toBe(4);
    const withoutFirst = removeMessagesFromMailboxCache(data, new Set(["1"]));
    expect(next(withoutFirst)).toBe(3);
    expect(next(removeMessagesFromMailboxCache(data, new Set(["1", "2", "3", "4"])))).toBe(0);
    if (!withoutFirst) throw new Error("expected a changed cache");
    expect(next(insertMessagesIntoMailboxCache(withoutFirst, [message("1")]))).toBe(4);

    const whole = { ...data, pages: data.pages.map((page) => ({ ...page, total: 4 })) };
    expect(next(whole)).toBeUndefined();
    expect(next(removeMessagesFromMailboxCache(whole, new Set(["1"])))).toBeUndefined();
  });
});
