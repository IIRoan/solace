import { expect, it, jest } from "@jest/globals";
import type { JmapSession } from "@workspace/calendar-core";
import { checkOlderKeyUse, olderKeyUseText } from "../older-key-use";

const session: JmapSession = {
  apiUrl: "http://localhost:4001/jmap/",
  accounts: { account: {} },
  primaryAccounts: { "urn:ietf:params:jmap:mail": "account" },
};
const clear = { older: 0, unknown: 0 };

function input() {
  const controller = new AbortController();
  const countMessageKeyUse = jest.fn(async () => ({
    total: 1,
    older: 1,
    unknown: 0,
    complete: true,
  }));
  return {
    controller,
    countMessageKeyUse,
    options: {
      client: {
        countMailboxNameKeyUse: async () => ({
          current: 2,
          historical: 1,
          plaintext: 1,
          unreadable: 1,
        }),
        countMessageKeyUse,
      },
      session,
      api: { countAccountKeyUse: async () => ({ total: 9, ...clear }) },
      readUse: async () => [],
      signal: controller.signal,
    },
  };
}

it("adds folder names, saved items and messages up without calling a readable name dependent", async () => {
  const { options } = input();
  expect(await checkOlderKeyUse(options)).toEqual({
    folders: { total: 5, older: 1, unknown: 1 },
    saved: { total: 9, ...clear },
    messages: { total: 1, older: 1, unknown: 0, complete: true },
  });
});

it("reads no mail once the page was left", async () => {
  const { controller, countMessageKeyUse, options } = input();
  controller.abort();
  await expect(checkOlderKeyUse(options)).rejects.toThrow();
  expect(countMessageKeyUse).not.toHaveBeenCalled();
});

it("says what was checked and never reports unknown or moving mail as cleared", () => {
  const messages = { total: 1204, ...clear, complete: true };
  const folders = { total: 1, ...clear };
  const saved = { total: 214, ...clear };
  expect(olderKeyUseText({ messages, folders, saved })).toBe(
    "Nothing was found that needs an earlier key. Checked 1204 messages, 1 folder name, 214 other items.",
  );
  expect(
    olderKeyUseText({
      messages: { ...messages, older: 12, unknown: 1, complete: false },
      folders,
      saved: { ...saved, older: 1 },
    }),
  ).toBe(
    "Still need an earlier key: 12 messages, 1 other item. Could not be checked: 1 message. Checked 1204 messages, 1 folder name, 214 other items. Your mail kept changing during the check, so run it again.",
  );
});
