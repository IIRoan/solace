/** @jest-environment jsdom */

import React, { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { encryptForRecipients } from "../lib/mail/mail-crypto";
import type { MailRuntime } from "../lib/mail/mail-runtime";
import { hasDraftContent, useComposeDraftAutosave, type DraftSaveResult } from "./use-compose-draft-autosave";

const ARMORED = "-----BEGIN PGP MESSAGE-----\nsealed\n-----END PGP MESSAGE-----";

jest.mock("../lib/mail/mail-crypto", () => ({
  ensureVaultLoaded: jest.fn(async () => ({ vault: { publicKeyArmored: "self-key" } })),
  isMailVaultCurrent: jest.fn(() => true),
  encryptForRecipients: jest.fn(async () => ({
    armoredMessage: "-----BEGIN PGP MESSAGE-----\nsealed\n-----END PGP MESSAGE-----",
  })),
}));
jest.mock("@workspace/native-core/lib/api", () => ({ mailApiService: {} }));

const saveDraft = jest.fn(
  async (_session: unknown, _input: Record<string, unknown>) => "draft-2",
);
const uploadBlob = jest.fn(
  async (_session: unknown, bytes: Uint8Array, _type: string) => ({
    blobId: "sealed-draft",
    size: bytes.byteLength,
    name: "",
    type: "text/plain",
  }),
);
const runtime = {
  client: { saveDraft, uploadBlob },
  session: { apiUrl: "https://mail.example.com/jmap/" },
  mailboxes: [{ id: "drafts-1", name: "Drafts", role: "drafts" }],
  identities: [{ id: "identity-1", email: "me@solace.onl", name: "Me" }],
} as unknown as MailRuntime; // Only the client calls the draft save makes are exercised.

it("saves a draft only as ciphertext sealed to the account's own key", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement("div"));
  let save: (() => Promise<DraftSaveResult>) | null = null;

  function Probe() {
    const autosave = useComposeDraftAutosave({
      runtime,
      enabled: false,
      to: "ann@example.com",
      cc: "",
      bcc: "",
      subject: "Plans",
      body: "Meet at the harbour",
      htmlBody: "",
      identityId: "identity-1",
      draftId: "draft-1",
      setDraftId: () => undefined,
      setDraftSaveStatus: () => undefined,
    });
    useEffect(() => {
      save = autosave.saveDraft;
    });
    return null;
  }

  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <Probe />
        </QueryClientProvider>,
      ),
    );
    let result: DraftSaveResult | undefined;
    await act(async () => {
      result = await save?.();
    });

    expect(result).toEqual({ status: "saved", draftId: "draft-2" });
    expect(encryptForRecipients).toHaveBeenCalledWith({
      plaintext: expect.stringContaining("Meet at the harbour"),
      recipientPublicKeysArmored: ["self-key"],
    });
    expect(uploadBlob).toHaveBeenCalledWith(
      runtime.session,
      new TextEncoder().encode(ARMORED),
      "text/plain",
    );
    const saved = saveDraft.mock.calls[0]?.[1];
    expect(saved).toEqual(
      expect.objectContaining({
        draftsMailboxId: "drafts-1",
        to: ["ann@example.com"],
        subject: "Plans",
        ciphertext: { blobId: "sealed-draft", size: ARMORED.length },
        previousDraftId: "draft-1",
      }),
    );
    expect(JSON.stringify(saved)).not.toContain("harbour");
  } finally {
    act(() => root.unmount());
  }
});

it("settles before a send without sealing a throwaway draft", async () => {
  jest.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  saveDraft.mockClear();
  jest.mocked(encryptForRecipients).mockClear();
  const root = createRoot(document.createElement("div"));
  let settle: (() => Promise<string | null>) | null = null;

  function Probe() {
    const autosave = useComposeDraftAutosave({
      runtime,
      enabled: true,
      to: "ann@example.com",
      cc: "",
      bcc: "",
      subject: "Plans",
      body: "Typed just now",
      htmlBody: "",
      identityId: "identity-1",
      draftId: "draft-1",
      setDraftId: () => undefined,
      setDraftSaveStatus: () => undefined,
    });
    useEffect(() => {
      settle = autosave.settleDraftSave;
    });
    return null;
  }

  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <Probe />
        </QueryClientProvider>,
      ),
    );
    let draftId: string | null | undefined;
    await act(async () => {
      draftId = await settle?.();
    });
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });

    expect(draftId).toBe("draft-1");
    expect(saveDraft).not.toHaveBeenCalled();
    expect(encryptForRecipients).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    jest.useRealTimers();
  }
});

it("seals a rich draft's HTML with its text alternative", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  jest.mocked(encryptForRecipients).mockClear();
  const root = createRoot(document.createElement("div"));
  let save: (() => Promise<DraftSaveResult>) | null = null;

  function Probe() {
    const autosave = useComposeDraftAutosave({
      runtime,
      enabled: false,
      to: "ann@example.com",
      cc: "",
      bcc: "",
      subject: "Plans",
      body: "Meet at the harbour",
      htmlBody: "<p>Meet at the <strong>harbour</strong></p><ul><li>Bring a coat</li></ul>",
      identityId: "identity-1",
      draftId: null,
      setDraftId: () => undefined,
      setDraftSaveStatus: () => undefined,
    });
    useEffect(() => {
      save = autosave.saveDraft;
    });
    return null;
  }

  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <Probe />
        </QueryClientProvider>,
      ),
    );
    await act(async () => {
      await save?.();
    });
    const sealed = jest.mocked(encryptForRecipients).mock.calls[0]?.[0].plaintext ?? "";
    expect(sealed).toContain("multipart/alternative");
    expect(sealed).toContain("Meet at the harbour\r\n\r\n- Bring a coat");
    expect(sealed).toContain("<p>Meet at the <strong>harbour</strong></p><ul><li>Bring a coat</li></ul>");
  } finally {
    act(() => root.unmount());
  }
});

it("treats an inserted photo as draft content even without text", () => {
  const empty = { to: "", cc: "", bcc: "", subject: "", body: "" };
  expect(hasDraftContent({ ...empty, htmlBody: "<p></p>" })).toBe(false);
  expect(hasDraftContent({ ...empty, htmlBody: '<p><img src="data:image/png;base64,AA==" alt="photo.jpg"></p>' })).toBe(true);
});
