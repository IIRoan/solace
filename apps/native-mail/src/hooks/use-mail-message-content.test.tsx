/** @jest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getMailSecurityNotice } from "@workspace/calendar-core";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import type { MailDecryptResult } from "../lib/mail/mail-crypto";
import { useMailMessageContent } from "./use-mail-message-content";

let mockSigned = false;
const mockDecrypt = jest.fn<Promise<MailDecryptResult>, []>();
jest.mock("../lib/mail/mail-sender-key", () => ({
  decryptEncryptedMessage: () => mockDecrypt(),
}));
jest.mock("../lib/mail/use-mail", () => ({
  useMailRuntime: () => ({ data: { mailboxes: [] } }),
  useMailMessage: () => ({
    data: mockSigned
      ? {
          id: "synthetic-message",
          blobId: "original",
          bodyStructure: { type: "multipart/signed", subParts: [{ type: "text/plain" }, { type: "application/pgp-signature" }] },
        }
      : { id: "synthetic-message" },
    isLoading: false,
    isError: false,
  }),
}));
jest.mock("../lib/mail/message-security", () => ({
  classifyMessageEncryption: () => mockSigned ? "plain" : "pgp_mime",
  extractMessageBodies: () => ({ html: null, text: mockSigned ? "Unverified preview" : null }),
  resolveDisplayAttachments: () => [],
}));
jest.mock("../lib/mail/use-conversation-thread", () => ({
  useConversationThread: () => ({ conversationMessages: [], isLoading: false }),
}));
jest.mock("../lib/mail/use-conversation-decrypted-previews", () => ({
  useConversationDecryptedPreviews: () => ({ previews: {}, attachments: {} }),
}));

const cached: MailDecryptResult = {
  plaintext: "Synthetic complete cached body",
  signatureVerificationState: "verified",
  hasVerifiedSignature: true,
  senderKeyTrustState: { kind: "unavailable", reason: "history" },
};
function Reader() {
  const content = useMailMessageContent("synthetic-message");
  const notice = getMailSecurityNotice({
    messageState: content.encryption,
    accountEncryptedAtRest: true,
    readState: content.readState,
    signatureVerificationState:
      content.decryptResult?.signatureVerificationState,
    senderKeyTrustState: content.decryptResult?.senderKeyTrustState,
  });
  return (
    <output>
      {content.isDecrypting
        ? "loading"
        : content.decryptError
          ? "error"
          : content.plainContent}
      |{notice.label}
    </output>
  );
}
let root: Root;
let container: HTMLDivElement;
let client: QueryClient;
let resolveRead: (value: MailDecryptResult) => void;
let rejectRead: (reason: Error) => void;
beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  mockSigned = false;
  jest.useFakeTimers();
  client = new QueryClient({
    defaultOptions: { queries: { retryDelay: 0, gcTime: Infinity } },
  });
  const read = new Promise<MailDecryptResult>((resolve, reject) => {
    resolveRead = resolve;
    rejectRead = reject;
  });
  mockDecrypt.mockReset().mockReturnValue(read);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  container.remove();
  jest.useRealTimers();
});
async function open(result: MailDecryptResult | null = cached) {
  if (result) client.setQueryData(QUERY_KEYS.mailDecrypted("synthetic-message"), result, {
    updatedAt: 0,
  });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Reader />
      </QueryClientProvider>,
    ),
  );
  await act(async () => jest.advanceTimersByTimeAsync(0));
}
it.each([
  { fails: false, truncated: false },
  { fails: true, truncated: false },
  { fails: false, truncated: true },
  { fails: true, truncated: true },
])(
  "keeps a full offline body readable during sender verification and after failure=$fails (display clipped=$truncated)",
  async ({ fails, truncated }) => {
    await open({ ...cached, truncated });
    expect(container.textContent).toContain(cached.plaintext);
    expect(container.textContent).toContain("sender key history unavailable");
    await act(async () => {
      if (fails)
        rejectRead(new Error("Synthetic offline verification failure"));
      else
        resolveRead({ ...cached, senderKeyTrustState: { kind: "unpinned" } });
      await jest.advanceTimersByTimeAsync(100);
    });
    expect(container.textContent).toContain(cached.plaintext);
    expect(container.textContent).toContain(
      fails
        ? "sender key history unavailable"
        : "signature matches the sender's published key",
    );
  },
);
it("keeps a partial offline preview distinct from a complete body", async () => {
  await open({ ...cached, offlinePreviewOnly: true });
  expect(container.textContent).toContain("loading");
  await act(async () => {
    rejectRead(new Error("Synthetic offline verification failure"));
    await jest.advanceTimersByTimeAsync(100);
  });
  expect(container.textContent).toContain("error");
  expect(container.textContent).not.toContain(cached.plaintext);
});
it("keeps an unexplained sender replacement visible after refreshing a cached body", async () => {
  await open();
  await act(async () => {
    resolveRead({
      ...cached,
      senderKeyTrustState: {
        kind: "key_changed",
        oldFingerprint: "A".repeat(40),
        newFingerprint: "B".repeat(40),
      },
    });
    await jest.advanceTimersByTimeAsync(100);
  });
  expect(container.textContent).toContain(cached.plaintext);
  expect(container.textContent).toContain("sender key changed");
});

it("keeps a readable preview explicitly unverified when the original signed message is unavailable", async () => {
  mockSigned = true;
  await open(null);
  expect(container.textContent).toContain("loading");
  await act(async () => {
    rejectRead(new Error("Original unavailable"));
    await jest.advanceTimersByTimeAsync(100);
  });
  expect(container.textContent).toBe("Unverified preview|PGP signature not verified");
});
