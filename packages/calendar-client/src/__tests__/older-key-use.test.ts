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
  const getAccountStatus = jest.fn(async () => ({
    displayName: null,
    email: "user@solace.test",
    fingerprint: "ABCD" as string | null,
    mailboxApproved: true,
    provisioned: true,
  }));
  return {
    controller,
    countMessageKeyUse,
    getAccountStatus,
    options: {
      mail: { getAccountStatus },
      unlockedKey: () => "abcd",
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
  const { controller, getAccountStatus, countMessageKeyUse, options } = input();
  controller.abort();
  await expect(checkOlderKeyUse(options)).rejects.toThrow();
  expect(getAccountStatus).not.toHaveBeenCalled();
  expect(countMessageKeyUse).not.toHaveBeenCalled();
});

it("gives no totals on a device whose mail key was replaced elsewhere, before or during the check", async () => {
  const before = input();
  expect(await checkOlderKeyUse({ ...before.options, unlockedKey: () => "OLD" })).toBeNull();
  expect(before.countMessageKeyUse).not.toHaveBeenCalled();

  const during = input();
  during.countMessageKeyUse.mockImplementationOnce(async () => {
    const status = await during.getAccountStatus();
    during.getAccountStatus.mockResolvedValue({ ...status, fingerprint: "NEW" });
    return { total: 1, ...clear, complete: true };
  });
  expect(await checkOlderKeyUse(during.options)).toBeNull();
  expect(olderKeyUseText(null)).toBe(
    "Your mail key changed on another device. Close Mail and open it again, then check.",
  );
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
