import { adjacentReaderMessageId, restoreToReaderOrder } from "./reader-order";

const ORDER = ["first", "second", "third"];

describe("adjacentReaderMessageId", () => {
  it("returns the messages listed above and below the open one", () => {
    expect(adjacentReaderMessageId(ORDER, "second", [], "previous")).toBe("first");
    expect(adjacentReaderMessageId(ORDER, "second", [], "next")).toBe("third");
  });

  it("finds the conversation through another of its messages", () => {
    const thread = [{ id: "earlier-reply" }, { id: "second" }];
    expect(adjacentReaderMessageId(ORDER, "earlier-reply", thread, "previous")).toBe("first");
    expect(adjacentReaderMessageId(ORDER, "earlier-reply", thread, "next")).toBe("third");
  });

  it("stops at either end of the list", () => {
    expect(adjacentReaderMessageId(ORDER, "first", [], "previous")).toBeNull();
    expect(adjacentReaderMessageId(ORDER, "third", [], "next")).toBeNull();
  });

  it("has nothing to open when the message was not opened from a list", () => {
    expect(adjacentReaderMessageId([], "first", [], "next")).toBeNull();
    expect(adjacentReaderMessageId(ORDER, "pushed", [], "previous")).toBeNull();
  });
});

describe("restoreToReaderOrder", () => {
  it.each([
    ["first", ["second", "third"]],
    ["second", ["first", "third"]],
    ["third", ["first", "second"]],
  ])("puts %s back where it was", (id, order) => {
    expect(restoreToReaderOrder(order, ORDER, id)).toEqual(ORDER);
  });

  it("uses the nearest neighbour that is still listed", () => {
    expect(restoreToReaderOrder(["first", "new"], ["first", "gone", "back"], "back")).toEqual(["first", "back", "new"]);
  });

  it("leaves another list, and one that already has the message, alone", () => {
    expect(restoreToReaderOrder(["x", "y"], ORDER, "second")).toEqual(["x", "y"]);
    expect(restoreToReaderOrder(ORDER, ORDER, "second")).toBe(ORDER);
    expect(restoreToReaderOrder(ORDER, [], "pushed")).toBe(ORDER);
  });
});
