/** @jest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getMailSecurityNotice } from "@workspace/calendar-core";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import type { MailDecryptResult } from "../lib/mail/mail-crypto";
import { useMailMessageContent } from "./use-mail-message-content";

let mockSigned = false;
let mockUnsigned = false;
let mockSize = 1024;
const mockRecheckError = jest.fn();
const mockDecrypt = jest.fn<Promise<MailDecryptResult>, []>();
jest.mock("../lib/mail/mail-sender-key", () => ({
  decryptEncryptedMessage: () => mockDecrypt(),
  hasSavedExternalSigner: async () => true,
}));
jest.mock("../lib/mail/use-mail", () => ({
  useMailRuntime: () => ({ data: { mailboxes: [] } }),
  useMailMessage: () => ({
    data: mockSigned
      ? {
          id: "synthetic-message",
          blobId: "original", size: mockSize,
          bodyStructure: { type: "multipart/signed", subParts: [{ type: "text/plain" }, { type: "application/pgp-signature" }] },
        }
      : { id: "synthetic-message", from: mockUnsigned ? [{ email: "saved@example.test" }] : [] },
    isLoading: false,
    isError: false,
  }),
}));
jest.mock("../lib/mail/message-security", () => ({
  classifyMessageEncryption: () => mockSigned || mockUnsigned ? "plain" : "pgp_mime",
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
    <output data-signer={content.decryptResult?.senderKeyTrustState?.kind} data-signature={content.decryptResult?.signatureVerificationState}>
      {content.isDecrypting
        ? "loading"
        : content.decryptError
          ? "error"
          : content.plainContent}
      |{notice.label}
      <button aria-label="Recheck" onClick={() => void content.recheckSigner().catch(mockRecheckError)} />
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
  mockUnsigned = false;
  mockSize = 1024;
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

it("shows an unsigned message from a saved sender without downloading the original", async () => {
  mockUnsigned = true;
  await open(null);
  await act(async () => jest.advanceTimersByTimeAsync(100));
  expect(container.querySelector("output")?.dataset).toMatchObject({ signer: "pinned", signature: "not_signed" });
  expect(mockDecrypt).not.toHaveBeenCalled();
});

it("keeps oversized mail readable and unverified without a raw download", async () => {
  mockSigned = true;
  mockSize = 10 * 1024 * 1024;
  await open(null);
  expect(container.textContent).toBe("Unverified preview|PGP signature not verified");
  expect(mockDecrypt).not.toHaveBeenCalled();
});

it("invalidates earlier checks after approval and reports a failed recheck", async () => {
  mockSigned = true;
  const other = QUERY_KEYS.mailDecrypted("other-message");
  client.setQueryData(other, cached);
  mockDecrypt.mockResolvedValueOnce(cached);
  await open(null);
  mockDecrypt.mockRejectedValue(new Error("Recheck failed"));
  await act(async () => {
    container.querySelector("button")?.click();
    await jest.advanceTimersByTimeAsync(100);
  });
  expect(mockRecheckError).toHaveBeenCalledWith(new Error("Recheck failed"));
  expect(client.getQueryState(other)?.isInvalidated).toBe(true);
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
