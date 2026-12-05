import { previousReaderMessageId } from "./reader-order";

const ORDER = ["first", "second", "third"];

describe("previousReaderMessageId", () => {
  it("returns the message listed above the open one", () => {
    expect(previousReaderMessageId(ORDER, "third", [])).toBe("second");
  });

  it("finds the conversation through another of its messages", () => {
    expect(
      previousReaderMessageId(ORDER, "earlier-reply", [
        { id: "earlier-reply" },
        { id: "second" },
      ]),
    ).toBe("first");
  });

  it("stops at the top of the list", () => {
    expect(previousReaderMessageId(ORDER, "first", [])).toBeNull();
  });

  it("has nothing to open when the message was not opened from a list", () => {
    expect(previousReaderMessageId([], "first", [])).toBeNull();
    expect(previousReaderMessageId(ORDER, "pushed", [])).toBeNull();
  });
});
