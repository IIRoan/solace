/** @jest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getMailSecurityNotice } from "@workspace/calendar-core";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import type { MailDecryptResult } from "@/lib/mail/mail-crypto";
import type { JmapEmailMessage } from "@/lib/mail/types";
import { useMailMessageContent } from "./use-mail-message-content";

let mockSigned = false;
let mockUnsigned = false;
let mockSize = 1024;
let mockMessage: JmapEmailMessage | null = null;
const mockDownload = jest.fn(async () => new TextEncoder().encode("GIF89a"));
const mockRecheckError = jest.fn();
const mockDecrypt = jest.fn<Promise<MailDecryptResult>, []>();
jest.mock("@/lib/mail/mail-sender-key", () => ({
  decryptEncryptedMessage: () => mockDecrypt(),
  hasSavedExternalSigner: async () => true,
}));
jest.mock("@/lib/mail/mail-crypto", () => ({
  decryptMailMessage: async (_id: string, armored: string) => ({ plaintext: armored.includes("abc") ? "Opened text" : null }),
}));
jest.mock("@/lib/mail/use-mail", () => ({
  useMailRuntime: () => ({ data: { mailboxes: [], session: {}, client: { downloadBlob: mockDownload } } }),
  useMailMessage: () => ({
    data: mockMessage ?? (mockSigned
      ? {
          id: "synthetic-message",
          blobId: "original", size: mockSize,
          bodyStructure: { type: "multipart/signed", subParts: [{ type: "text/plain" }, { type: "application/pgp-signature" }] },
        }
      : { id: "synthetic-message", from: mockUnsigned ? [{ email: "saved@example.test" }] : [] }),
    isLoading: false,
    isError: false,
  }),
}));
jest.mock("@/lib/mail/message-security", () => ({
  ...jest.requireActual("@/lib/mail/message-security"),
  classifyMessageEncryption: () => mockSigned || mockUnsigned || mockMessage ? "plain" : "pgp_mime",
  extractMessageBodies: (message: JmapEmailMessage) =>
    mockMessage
      ? jest.requireActual("@/lib/mail/message-security").extractMessageBodies(message)
      : { html: null, text: mockSigned ? "Unverified preview" : null },
}));
jest.mock("@/lib/mail/use-conversation-thread", () => ({
  useConversationThread: () => ({ conversationMessages: [], isLoading: false }),
}));
jest.mock("@/lib/mail/use-conversation-decrypted-previews", () => ({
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
    <output data-html={content.htmlContent ?? undefined} data-files={content.displayAttachmentItems.map(({ attachment }) => attachment.name).join()} data-calendars={content.calendarAttachments.map(({ blobId }) => blobId).join()} data-signer={content.decryptResult?.senderKeyTrustState?.kind} data-signature={content.decryptResult?.signatureVerificationState}>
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
  mockMessage = null;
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

const readable: JmapEmailMessage = {
  id: "synthetic-message",
  blobId: "original",
  size: 1024,
  from: [{ email: "saved@example.test" }],
  textBody: [{ partId: "t", type: "text/plain" }],
  htmlBody: [{ partId: "h", type: "text/html" }],
  bodyValues: { t: { value: "Caf\u00e9" }, h: { value: '<p>Caf\u00e9</p><img src="cid:logo">' } },
  attachments: [
    { blobId: "logo", cid: "logo", type: "image/gif", name: "logo.gif" },
    { blobId: "table", type: "text/csv", name: "table.csv" },
  ],
};

it("puts the pictures of an unencrypted mail in place and keeps its text and files as the server decoded them", async () => {
  mockMessage = readable;
  await open(null);
  await act(async () => jest.advanceTimersByTimeAsync(100));
  expect(mockDecrypt).not.toHaveBeenCalled();
  expect(container.querySelector("output")?.dataset).toMatchObject({
    html: '<p>Caf\u00e9</p><img src="data:image/gif;base64,R0lGODlh">',
    files: "table.csv",
    signer: "pinned",
  });
  expect(container.textContent).toContain("Caf\u00e9");
});

it("still names a saved sender's unsigned mail when its original cannot be read", async () => {
  mockMessage = { ...readable, attachments: [{ blobId: "key", name: "key.asc", type: "application/pgp-keys" }] };
  await open(null);
  await act(async () => {
    rejectRead(new Error("Original unavailable"));
    await jest.advanceTimersByTimeAsync(100);
  });
  expect(container.querySelector("output")?.dataset).toMatchObject({ signer: "pinned", signature: "not_signed" });
});

it("offers calendar parts in the order of the message, so both apps read the same invitation", async () => {
  const attachments = [
    { blobId: "part", name: "invite.ics", type: "text/calendar", content: "BEGIN:VCALENDAR", unlisted: true },
    { blobId: "file", name: "other.ics", type: "text/calendar", content: "BEGIN:VCALENDAR" },
  ];
  await open({ ...cached, attachments });
  await act(async () => {
    resolveRead({ ...cached, attachments });
    await jest.advanceTimersByTimeAsync(100);
  });
  expect(container.querySelector("output")?.dataset.calendars).toBe("part,file");
});

it("opens an encrypted message inside the text of a mail in place", async () => {
  mockMessage = {
    id: "synthetic-message",
    textBody: [{ partId: "1", type: "text/plain" }],
    bodyValues: { 1: { value: "Hello\n-----BEGIN PGP MESSAGE-----\n\nabc\n-----END PGP MESSAGE-----\nList footer" } },
    bodyStructure: { type: "text/plain" },
  };
  await open(null);
  await act(async () => jest.advanceTimersByTimeAsync(100));
  expect(container.textContent).toContain("Hello\nOpened text\nList footer");
});
