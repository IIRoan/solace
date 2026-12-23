import { buildReplyContext, readDraftReplyContext } from "../mail-reply-context";

it("preserves reply ancestry without duplicating the parent or mutating source headers", () => {
  const source = {
    threadId: "conversation",
    messageId: ["parent@example.com"],
    references: ["root@example.com", "parent@example.com", ""],
  };
  const before = JSON.stringify(source);
  expect(buildReplyContext(source)).toEqual({
    threadId: "conversation",
    inReplyTo: ["parent@example.com"],
    references: ["root@example.com", "parent@example.com"],
  });
  expect(JSON.stringify(source)).toBe(before);
});

it("starts the reference chain with the original message id", () => {
  expect(buildReplyContext({ messageId: ["original@example.com"] })).toEqual({
    threadId: null,
    inReplyTo: ["original@example.com"],
    references: ["original@example.com"],
  });
});

it("omits absent or empty message ids instead of inventing a reply link", () => {
  expect(buildReplyContext({ messageId: [""], references: [""] })).toEqual({
    threadId: null,
    inReplyTo: undefined,
    references: undefined,
  });
});

it("reads back the conversation a draft answers, not the draft's own message id", () => {
  const draft = {
    threadId: "conversation",
    messageId: ["draft@example.com"],
    inReplyTo: ["parent@example.com"],
    references: ["root@example.com", "parent@example.com"],
  };
  expect(readDraftReplyContext(draft)).toEqual({
    threadId: "conversation",
    inReplyTo: ["parent@example.com"],
    references: ["root@example.com", "parent@example.com"],
  });
});

it("gives a draft that answers nothing no conversation", () => {
  const draft = { threadId: "own", messageId: ["draft@example.com"], inReplyTo: null, references: null };
  expect(readDraftReplyContext(draft)).toEqual({ threadId: "own", inReplyTo: undefined, references: undefined });
});
