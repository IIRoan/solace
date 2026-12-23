/** @jest-environment jsdom */

import React, { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MailServerError, type MailMailboxRestore } from "@workspace/calendar-core";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import { activateSessionData, captureSessionDataScope, closeSessionData } from "@workspace/native-core/lib/session-data-lifecycle";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import { beginOptimisticMove } from "@/lib/mail/mail-move-cache";
import type { MailMoveSnapshot } from "@/lib/mail/use-mail";
import { useMailUndoToast } from "./use-mail-undo-toast";

const mockToast = jest.fn();
jest.mock("expo-web-browser", () => ({}));
jest.mock("@workspace/native-core/providers/AuthProvider", () => ({}));
jest.mock("@workspace/native-core/providers/E2eeProvider", () => ({}));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({ useToast: () => ({ toast: mockToast }) }));
jest.mock("@workspace/native-core/lib/constants", () => ({}));
jest.mock("@workspace/native-core/lib/api", () => ({ mailApiService: {} }));
jest.mock("./use-mail-list-settings", () => ({ useMailListSettings: () => ({ settings: { undoToastDurationMs: 5000 } }) }));
jest.mock("@/lib/mail/mail-api", () => ({}));
jest.mock("@/lib/mail/account-bootstrap", () => ({}));
jest.mock("@/lib/mail/outgoing-message-crypto", () => ({}));
jest.mock("@/lib/search/local-mail-search", () => ({}));

const restoreMessageMailboxes = jest.fn(async (): Promise<MailMailboxRestore[]> => []);
const runtime = { client: { restoreMessageMailboxes }, session: {}, mailboxes: [] } as unknown as MailRuntime; // Only the client call an undo makes is exercised.

let announce: ReturnType<typeof useMailUndoToast>;
function Probe() {
  const show = useMailUndoToast(runtime);
  useEffect(() => { announce = show; });
  return null;
}

describe("undoing a move", () => {
  let root: Root;
  let queryClient: QueryClient;

  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    jest.clearAllMocks();
    activateSessionData("owner");
    queryClient = new QueryClient();
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(<QueryClientProvider client={queryClient}><Probe /></QueryClientProvider>));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    await closeSessionData();
    queryClient.clear();
  });

  it.each([
    ["accepted", "Message restored", true],
    ["moved since", "This message was moved or deleted since, so there is nothing to undo.", true],
    ["refused", "Could not undo the move.", true],
    ["accepted", undefined, false],
    ["refused", undefined, false],
  ] as const)("when %s says %s (still signed in: %s)", async (outcome, message, signedIn) => {
    let answer: () => void = () => undefined;
    restoreMessageMailboxes.mockImplementationOnce(() => new Promise((resolve, reject) => {
      answer = () => {
        if (outcome === "refused") reject(new MailServerError("Email/set: forbidden"));
        else resolve(outcome === "accepted" ? [] : [{ id: "a", mailboxIds: { work: true } }]);
      };
    }));
    const snapshot: MailMoveSnapshot = {
      session: captureSessionDataScope(),
      messageIds: ["a"],
      messages: [],
      restores: [{ id: "a", mailboxIds: { inbox: true } }],
      previousLists: [],
      previousDetails: [],
      targetMailboxId: "trash",
    };
    announce("Moved to trash", snapshot);
    const [, , options] = mockToast.mock.calls[0] as [string, string, { action: { onPress: () => void } }];
    mockToast.mockClear();
    await act(async () => { options.action.onPress(); await new Promise((resolve) => setTimeout(resolve, 0)); });
    if (!signedIn) await closeSessionData();
    await act(async () => { answer(); await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(restoreMessageMailboxes).toHaveBeenCalledTimes(1);
    expect(mockToast.mock.calls.map(([text]) => text)).toEqual(message ? [message] : []);
  });

  it("takes mail that was moved since out of its old folder's list again", async () => {
    const inbox = QUERY_KEYS.mailMessages("inbox");
    const mail = (id: string) => ({ id, receivedAt: "2026-03-15T10:00:00Z", mailboxIds: { inbox: true }, keywords: {} });
    queryClient.setQueryData(inbox, { messages: [mail("a"), mail("b")], total: 2 });
    const snapshot = beginOptimisticMove(queryClient, ["a", "b"], "trash");
    restoreMessageMailboxes.mockResolvedValueOnce([{ id: "a", mailboxIds: { work: true } }]);
    announce("Moved 2 to trash", snapshot);
    const [, , options] = mockToast.mock.calls[0] as [string, string, { action: { onPress: () => void } }];
    await act(async () => { options.action.onPress(); await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(queryClient.getQueryData<{ messages: { id: string }[] }>(inbox)?.messages.map(({ id }) => id)).toEqual(["b"]);
    expect(mockToast).toHaveBeenLastCalledWith("Restored 1 of 2 messages. The rest were moved or deleted since.");
  });
});
