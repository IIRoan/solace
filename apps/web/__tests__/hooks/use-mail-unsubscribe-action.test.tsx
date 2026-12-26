/** @jest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import React, { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { clearMailSendAttempts, MAIL_UNSUBSCRIBE_LABELS, MAIL_UNSUBSCRIBED_KEYWORD, type MailKeywordEdit } from "@workspace/calendar-core";
import { toast } from "@workspace/ui/lib/toast";
import { useMailUnsubscribeAction } from "@/hooks/use-mail-unsubscribe-action";
import type { ActiveMailboxState } from "@/lib/mail/mail-app-helpers";
import type { JmapEmailMessage } from "@/lib/mail/types";

jest.mock("@workspace/ui/lib/toast", () => ({ toast: { loading: jest.fn(), error: jest.fn(), success: jest.fn() } }));
jest.mock("@workspace/logger", () => ({ createLogger: () => ({ error: jest.fn() }) }));
jest.mock("@/lib/mail/mail-app-helpers", () => ({
  createMailSealer: () => ({ selfPublicKeyArmored: "synthetic-public-key", isCurrent: () => true, encrypt: async () => ({ armoredMessage: "synthetic-sealed-command" }), upload: async () => ({ blobId: "self-ciphertext", size: 24 }) }),
  getPrimaryMailboxId: (boxes: Array<{ id: string; role: string }>, role: string) => boxes.find((box) => box.role === role)?.id ?? null,
}));

type Unsubscribe = ReturnType<typeof useMailUnsubscribeAction>;

const sendMessage = jest.fn<(session: unknown, input: { to: string[]; subject: string; textBody: string; fromEmail: string }) => Promise<void>>();
const setMessageKeyword = jest.fn<(session: unknown, id: string, keyword: string, enabled: boolean) => Promise<void>>();
const patchMessageKeyword = jest.fn();
const tracked: MailKeywordEdit[][] = [];

const mailbox = {
  client: { sendMessage, setMessageKeyword, ensureEncryptOnAppendDisabled: async () => undefined },
  session: { apiUrl: "http://localhost:4001/api/mail/jmap/", accounts: { owner: {} }, primaryAccounts: { "urn:ietf:params:jmap:mail": "owner" } },
  identities: [{ id: "identity", email: "owner@solace.test" }],
  mailboxes: [{ id: "drafts", name: "Drafts", role: "drafts" }, { id: "sent", name: "Sent", role: "sent" }],
} as unknown as ActiveMailboxState; // Only the fields the unsubscribe path reads.

function listMessage(urls: string[], oneClick = false): JmapEmailMessage {
  return {
    id: "opaque-list-mail",
    to: [{ email: "owner@solace.test" }],
    "header:Authentication-Results:asRaw:all": ["mx.solace.test; dkim=pass header.d=news.example"],
    "header:List-Unsubscribe:asURLs": urls,
    "header:List-Unsubscribe-Post:asText": oneClick ? "List-Unsubscribe=One-Click" : null,
  };
}

function Probe({ onReady }: { onReady: (run: Unsubscribe) => void }) {
  const run = useMailUnsubscribeAction({
    activeMailbox: mailbox,
    patchMessageKeyword,
    trackKeywordWrite: async (edits, write) => {
      tracked.push(edits);
      await write();
    },
  });
  useEffect(() => onReady(run));
  return null;
}

describe("useMailUnsubscribeAction", () => {
  let root: Root;
  let run: Unsubscribe = async () => {
    throw new Error("Hook was not mounted");
  };
  const open = jest.spyOn(window, "open").mockImplementation(() => null);

  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    jest.clearAllMocks();
    tracked.length = 0;
    clearMailSendAttempts();
    sendMessage.mockResolvedValue(undefined);
    setMessageKeyword.mockResolvedValue(undefined);
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(<Probe onReady={(next) => { run = next; }} />));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    clearMailSendAttempts();
  });

  it("hands the one-click target to the link page by an opaque id, before mailto, and marks nothing", async () => {
    await act(async () => run(listMessage(["mailto:leave@news.example", "https://news.example/u?t=1"], true)));

    expect(open).toHaveBeenCalledTimes(1);
    const [url, target, features] = open.mock.calls[0] ?? [];
    expect(String(url)).toMatch(new RegExp(`^${window.location.origin}/mail/link#[0-9a-f-]{36}\\.0$`));
    expect(String(url)).not.toContain("news.example");
    expect([target, features]).toEqual(["_blank", "noopener,noreferrer"]);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(patchMessageKeyword).not.toHaveBeenCalled();
    expect(setMessageKeyword).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("opens the sender's page without saying or marking it unsubscribed", async () => {
    await act(async () => run({ ...listMessage(["https://news.example/u"]), to: [{ email: "someone@else.test" }] }));

    expect(open).toHaveBeenCalledWith("https://news.example/u", "_blank", "noopener,noreferrer");
    expect(patchMessageKeyword).not.toHaveBeenCalled();
    expect(setMessageKeyword).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("sends the mailto command from the receiving address, then marks it done", async () => {
    await act(async () => run(listMessage(["mailto:leave@news.example?subject=stop", "https://news.example/u"])));

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0]?.[1]).toMatchObject({
      to: ["leave@news.example"],
      subject: "stop",
      textBody: "Please unsubscribe me.",
      fromEmail: "owner@solace.test",
    });
    expect(open).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith("Unsubscribed", expect.anything());
    expect(patchMessageKeyword).toHaveBeenCalledWith(expect.objectContaining({ id: "opaque-list-mail" }), MAIL_UNSUBSCRIBED_KEYWORD, true);
    expect(tracked).toEqual([[{ messageId: "opaque-list-mail", keyword: MAIL_UNSUBSCRIBED_KEYWORD, enabled: true }]]);
    expect(setMessageKeyword).toHaveBeenCalledWith(mailbox.session, "opaque-list-mail", MAIL_UNSUBSCRIBED_KEYWORD, true);
  });

  it("does not call a general request unsubscribed", async () => {
    await act(async () => run(listMessage(["mailto:leave@other.example?subject=stop%20123"])));

    expect(sendMessage.mock.calls[0]?.[1]).toMatchObject({ to: ["leave@other.example"], subject: "Unsubscribe" });
    expect(toast.success).toHaveBeenCalledWith(MAIL_UNSUBSCRIBE_LABELS.requested, expect.anything());
    expect(patchMessageKeyword).not.toHaveBeenCalled();
    expect(setMessageKeyword).not.toHaveBeenCalled();
  });

  it("sends the mailto command from the plus address on the list", async () => {
    await act(async () =>
      run({
        ...listMessage(["mailto:leave@news.example"]),
        to: [{ email: "news@news.example" }],
        "header:Delivered-To:asAddresses:all": [[{ email: "owner@solace.test" }]],
        "header:X-Original-To:asAddresses:all": [[{ email: "owner+news@solace.test" }]],
      }),
    );
    expect(sendMessage.mock.calls[0]?.[1]).toMatchObject({ to: ["leave@news.example"], fromEmail: "owner+news@solace.test" });
  });

  it("shows a failed mailto send and offers the sender's page instead of opening it", async () => {
    sendMessage.mockRejectedValue(new Error("Submission refused"));
    await act(async () => run(listMessage(["mailto:leave@news.example", "https://news.example/u"])));

    expect(open).not.toHaveBeenCalled();
    expect(patchMessageKeyword).not.toHaveBeenCalled();
    expect(setMessageKeyword).not.toHaveBeenCalled();
    const [text, options] = jest.mocked(toast.error).mock.calls[0] ?? [];
    expect(text).toBe("Submission refused");
    const action = (options as { action?: { label: string; onClick: () => void } } | undefined)?.action;
    expect(action?.label).toBe("Open page");
    action?.onClick();
    expect(open).toHaveBeenCalledWith("https://news.example/u", "_blank", "noopener,noreferrer");
  });
});
