/** @jest-environment jsdom */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, jest } from "@jest/globals";
import { useConversationDecryptedPreviews, useListedMailFiles } from "@/hooks/use-conversation-decrypted-previews";
import { decryptMessageForCompose } from "@/lib/mail/decrypt-message-for-compose";
import { loadPrivateTitleIndex } from "@/lib/search/private-title-index";
import { mailQueryKeys } from "@/lib/mail/mail-query-keys";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("@/lib/e2ee-session", () => ({ getActiveE2eeSession: () => ({ userId: "owner" }) }));
jest.mock("@/lib/search/private-index-flags", () => ({ isPrivateContentIndexEnabled: () => true }));
jest.mock("@/lib/search/private-title-index", () => ({ loadPrivateTitleIndex: jest.fn() }));
jest.mock("@/lib/mail/decrypt-message-for-compose", () => ({ decryptMessageForCompose: jest.fn() }));

it("keeps the previous reader's text on its own row while the next decrypt is pending", async () => {
  const client = new QueryClient();
  const container = document.createElement("div");
  const root = createRoot(container);
  client.setQueryData(mailQueryKeys.decryptedPreview("first"), { text: "First body", html: null });
  const messages = ["first", "second"].map((id) => ({
    id, preview: "-----BEGIN PGP MESSAGE-----\nabc\n-----END PGP MESSAGE-----",
  }));
  function Thread({ selectedMessageId }: { selectedMessageId: string }) {
    const { previews } = useConversationDecryptedPreviews({
      messages, selectedMessageId, client: null, session: null, config: null,
    });
    return <div>{previews.first}|{previews.second}</div>;
  }
  try {
    for (const id of ["first", "second"]) {
      await act(async () => root.render(
        <QueryClientProvider client={client}><Thread selectedMessageId={id} /></QueryClientProvider>,
      ));
      expect(container.textContent).toBe("First body|");
    }
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});

it("reads which encrypted mail of a list holds a file, only while asked", async () => {
  const client = new QueryClient();
  const root = createRoot(document.createElement("div"));
  const messages = ["file", "text", "indexed", "broken"].map((id) => ({
    id, hasAttachment: true, "header:Content-Type:asText": "multipart/encrypted", textBody: [], htmlBody: [], bodyValues: {}, bodyStructure: { type: "multipart/encrypted" },
  }));
  const decrypt = jest.mocked(decryptMessageForCompose).mockImplementation(async ({ message }) => ({
    text: "Body", html: null, rawMimeFallback: message.id === "broken", attachments: message.id === "file" ? [{ name: "plan.pdf", type: "application/pdf" }] : [],
  }));
  const mailbox = { client: {}, session: {} } as unknown as Parameters<typeof useListedMailFiles>[0];
  jest.mocked(loadPrivateTitleIndex).mockResolvedValue({
    documents: [{ id: "mail:indexed", messageId: "indexed", source: "mail", title: "", hasFile: false }],
  } as Awaited<ReturnType<typeof loadPrivateTitleIndex>>);
  let files: ReturnType<typeof useListedMailFiles>["files"] | undefined;
  function List({ enabled }: { enabled: boolean }) {
    const { files: known } = useListedMailFiles(mailbox, messages, enabled);
    React.useEffect(() => { files = known; });
    return null;
  }
  const render = (enabled: boolean) =>
    act(async () => root.render(<QueryClientProvider client={client}><List enabled={enabled} /></QueryClientProvider>));
  try {
    await render(false);
    expect(decrypt).not.toHaveBeenCalled();
    await render(true);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(files).toEqual(new Map([["indexed", false], ["file", true], ["text", false], ["broken", true]]));
    expect(decrypt.mock.calls.map(([{ message }]) => message.id)).toEqual(["file", "text", "broken"]);
    expect(client.getQueryData(mailQueryKeys.decryptedPreview("file"))).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});
