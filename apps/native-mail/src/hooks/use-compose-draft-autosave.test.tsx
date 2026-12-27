/** @jest-environment jsdom */

import React, { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { encryptForRecipients } from "@/lib/mail/mail-crypto";
import type { PendingComposeAttachment } from "@/lib/mail/compose-attachments";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import { hasDraftContent, useComposeDraftAutosave, type DraftSaveResult, type SettledDraft } from "./use-compose-draft-autosave";

const ARMORED = "-----BEGIN PGP MESSAGE-----\nsealed\n-----END PGP MESSAGE-----";

jest.mock("@/lib/mail/mail-crypto", () => ({
  ensureVaultLoaded: jest.fn(async () => ({ vault: { publicKeyArmored: "self-key" } })),
  isMailVaultCurrent: jest.fn(() => true),
  encryptForRecipients: jest.fn(async () => ({
    armoredMessage: "-----BEGIN PGP MESSAGE-----\nsealed\n-----END PGP MESSAGE-----",
  })),
}));
jest.mock("@workspace/native-core/lib/api", () => ({ mailApiService: {} }));
const mockToast = jest.fn();
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({ useToast: () => ({ toast: mockToast }) }));
const mockNoteOutgoingEdit = jest.fn(async (_sendScope: string, _edit: unknown) => true);
jest.mock("@/lib/mail/outgoing-message-store", () => ({
  noteOutgoingEdit: (sendScope: string, edit: unknown) => mockNoteOutgoingEdit(sendScope, edit),
}));

const NO_ATTACHMENTS: PendingComposeAttachment[] = [];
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

it.each([
  ["Plans", "Plans"],
  [" ", ""],
])("saves a draft with subject %j only as ciphertext sealed to the account's own key", async (subject, savedSubject) => {
  saveDraft.mockClear();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement("div"));
  let save: (() => Promise<DraftSaveResult>) | null = null;

  function Probe() {
    const autosave = useComposeDraftAutosave({
      sendScope: "compose:draft",
      runtime,
      enabled: false,
      to: "ann@example.com",
      cc: "",
      bcc: "",
      subject,
      body: "Meet at the harbour",
      htmlBody: "",
      attachments: NO_ATTACHMENTS,
      identityId: "identity-1",
      answersMasked: true,
      replyContext: { threadId: "t", inReplyTo: ["parent@example.com"], references: ["root@example.com", "parent@example.com"] },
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
        subject: savedSubject,
        ciphertext: { blobId: "sealed-draft", size: ARMORED.length },
        inReplyTo: ["parent@example.com"],
        references: ["root@example.com", "parent@example.com"],
        previousDraftId: "draft-1",
        answersMasked: true,
      }),
    );
    expect(JSON.stringify(saved)).not.toContain("harbour");
  } finally {
    act(() => root.unmount());
  }
});

it("stores the text being sent at once instead of dropping the save that was waiting", async () => {
  jest.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  saveDraft.mockClear();
  jest.mocked(encryptForRecipients).mockClear();
  const root = createRoot(document.createElement("div"));
  let settle: ((sentHtml: string, sendScope: string) => Promise<SettledDraft>) | null = null;

  function Probe() {
    const autosave = useComposeDraftAutosave({
      sendScope: "compose:draft",
      runtime,
      enabled: true,
      to: "ann@example.com",
      cc: "",
      bcc: "",
      subject: "Plans",
      body: "Typed just now",
      htmlBody: "",
      attachments: NO_ATTACHMENTS,
      identityId: "identity-1",
      answersMasked: false,
      replyContext: null,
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
    let settled: SettledDraft | undefined;
    await act(async () => {
      settled = await settle?.("", "compose:one");
    });
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });

    expect(settled).toEqual({ draftId: "draft-2", saved: true });
    expect(saveDraft).toHaveBeenCalledTimes(1);
    expect(saveDraft.mock.calls[0]?.[1]).toMatchObject({ previousDraftId: "draft-1", ciphertext: { blobId: "sealed-draft" } });
    expect(JSON.stringify(saveDraft.mock.calls[0]?.[1])).not.toContain("Typed just now");
    expect(encryptForRecipients).toHaveBeenCalledWith(
      expect.objectContaining({ plaintext: expect.stringContaining("Typed just now") }),
    );
  } finally {
    act(() => root.unmount());
    jest.useRealTimers();
  }
});

it("stores a message that was brought back only once it was changed, because its draft already holds it", async () => {
  jest.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  saveDraft.mockClear();
  uploadBlob.mockClear();
  const root = createRoot(document.createElement("div"));
  const client = new QueryClient();
  let settle: ((sentHtml: string, sendScope: string) => Promise<SettledDraft>) | null = null;
  const fields = { to: "ann@example.com", cc: "", bcc: "", subject: "Plans", body: "As it was sent", htmlBody: "" };

  function Probe({ body }: { body: string }) {
    const autosave = useComposeDraftAutosave({
      sendScope: "compose:draft",
      ...fields,
      body,
      runtime,
      enabled: true,
      attachments: NO_ATTACHMENTS,
      identityId: "identity-1",
      answersMasked: false,
      replyContext: null,
      draftId: "draft-1",
      storedDraft: { fields, identityId: "identity-1" },
      setDraftId: () => undefined,
      setDraftSaveStatus: () => undefined,
    });
    useEffect(() => {
      settle = autosave.settleDraftSave;
    });
    return null;
  }
  const show = (body: string) => act(async () => root.render(<QueryClientProvider client={client}><Probe body={body} /></QueryClientProvider>));

  try {
    await show(fields.body);
    await act(async () => { jest.advanceTimersByTime(5000); });
    await act(async () => {
      expect(await settle?.("", "compose:one")).toEqual({ draftId: "draft-1", saved: true });
    });
    expect(uploadBlob).not.toHaveBeenCalled();
    expect(saveDraft).not.toHaveBeenCalled();
    await show("Changed");
    await act(async () => { jest.advanceTimersByTime(5000); });
    expect(saveDraft).toHaveBeenCalledTimes(1);
    expect(saveDraft.mock.calls[0]?.[1]).toMatchObject({ previousDraftId: "draft-1" });
  } finally {
    act(() => root.unmount());
    jest.useRealTimers();
  }
});

it("says the text is only in memory when the draft of a message being sent could not be stored", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  saveDraft.mockRejectedValueOnce(new Error("Offline"));
  const root = createRoot(document.createElement("div"));
  let settle: ((sentHtml: string, sendScope: string) => Promise<SettledDraft>) | null = null;
  const fields = { to: "ann@example.com", cc: "", bcc: "", subject: "Plans", body: "Typed just now", htmlBody: "" };

  function Probe() {
    const autosave = useComposeDraftAutosave({
      sendScope: "compose:draft",
      ...fields,
      runtime,
      enabled: false,
      attachments: NO_ATTACHMENTS,
      identityId: "identity-1",
      answersMasked: false,
      replyContext: null,
      draftId: "draft-1",
      setDraftId: () => undefined,
      setDraftSaveStatus: () => undefined,
    });
    useEffect(() => {
      settle = autosave.settleDraftSave;
    });
    return null;
  }

  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><Probe /></QueryClientProvider>));
  await act(async () => {
    expect(await settle?.("", "compose:one")).toEqual({ draftId: "draft-1", saved: false });
  });
  act(() => root.unmount());
});

it.each([
  ["an autosave", "stored"],
  ["an autosave", "refused"],
  ["Save Draft on close", "stored"],
] as const)("counts %s as unfinished work until it is %s", async (kind, outcome) => {
  jest.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let answer: () => void = () => undefined;
  saveDraft.mockClear();
  saveDraft.mockImplementationOnce(() => new Promise((resolve, reject) => {
    answer = () => (outcome === "stored" ? resolve("draft-2") : reject(new Error("Offline")));
  }));
  const queryClient = new QueryClient();
  const root = createRoot(document.createElement("div"));
  let save: (() => Promise<DraftSaveResult>) | null = null;

  function Probe() {
    const autosave = useComposeDraftAutosave({
      sendScope: "compose:draft",
      runtime,
      enabled: kind === "an autosave",
      to: "ann@example.com",
      cc: "",
      bcc: "",
      subject: "Plans",
      body: "Typed just now",
      htmlBody: "",
      attachments: NO_ATTACHMENTS,
      identityId: "identity-1",
      answersMasked: false,
      replyContext: null,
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
    await act(async () => root.render(<QueryClientProvider client={queryClient}><Probe /></QueryClientProvider>));
    expect(queryClient.isMutating()).toBe(0);
    if (kind === "an autosave") await act(async () => jest.advanceTimersByTimeAsync(2000));
    else await act(async () => { save?.().catch(() => undefined); await jest.advanceTimersByTimeAsync(0); });
    expect(saveDraft).toHaveBeenCalledTimes(1);
    expect(queryClient.isMutating()).toBeGreaterThan(0);
    // Closing compose must not stop it counting.
    await act(async () => root.unmount());
    expect(queryClient.isMutating()).toBeGreaterThan(0);
    await act(async () => { answer(); await jest.advanceTimersByTimeAsync(0); });
    expect(queryClient.isMutating()).toBe(0);
    await act(async () => jest.advanceTimersByTimeAsync(1000));
    expect(queryClient.getMutationCache().getAll()).toEqual([]);
  } finally {
    queryClient.clear();
    jest.useRealTimers();
  }
});

it("answers with the draft a running save leaves behind, so deleting it leaves no newer copy", async () => {
  jest.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  saveDraft.mockClear();
  let finish: (id: string) => void = () => undefined;
  saveDraft.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const root = createRoot(document.createElement("div"));
  let autosave: ReturnType<typeof useComposeDraftAutosave> | null = null;
  function Probe({ body }: { body: string }) {
    const hook = useComposeDraftAutosave({
      sendScope: "compose:deleted", runtime, enabled: true, to: "ann@example.com", cc: "", bcc: "", subject: "Plans", body, htmlBody: "",
      attachments: NO_ATTACHMENTS, identityId: "identity-1", answersMasked: false, replyContext: null, draftId: "draft-1",
      setDraftId: () => undefined, setDraftSaveStatus: () => undefined,
    });
    useEffect(() => { autosave = hook; });
    return null;
  }
  const client = new QueryClient();
  const show = (body: string) => act(async () => root.render(<QueryClientProvider client={client}><Probe body={body} /></QueryClientProvider>));
  await show("First");
  await act(async () => { await jest.advanceTimersByTimeAsync(2000); });
  expect(saveDraft).toHaveBeenCalledTimes(1);
  await show("First and more");
  const left = autosave!.stopDraftSave();
  finish("draft-2");
  await expect(left).resolves.toBe("draft-2");
  await act(async () => { await jest.advanceTimersByTimeAsync(5000); });
  expect(saveDraft).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
  jest.useRealTimers();
});

it("saves one version after the other, each replacing the copy before it", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let stored: ((id: string) => void) | undefined;
  saveDraft.mockClear();
  saveDraft
    .mockImplementationOnce(() => new Promise((resolve) => { stored = resolve; }))
    .mockResolvedValueOnce("draft-3");
  const root = createRoot(document.createElement("div"));
  let save: ((html?: string) => Promise<DraftSaveResult>) | null = null;

  function Probe() {
    const autosave = useComposeDraftAutosave({
      sendScope: "compose:draft",
      runtime,
      enabled: false,
      to: "ann@example.com",
      cc: "",
      bcc: "",
      subject: "Plans",
      body: "Meet at the harbour",
      htmlBody: "<p>First</p>",
      attachments: NO_ATTACHMENTS,
      identityId: "identity-1",
      answersMasked: false,
      replyContext: null,
      draftId: "draft-1",
      setDraftId: () => undefined,
      setDraftSaveStatus: () => undefined,
    });
    useEffect(() => {
      save = autosave.saveDraft;
    });
    return null;
  }

  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><Probe /></QueryClientProvider>));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  await act(async () => { save?.().catch(() => undefined); save?.("<p>Second</p>").catch(() => undefined); await settle(); });
  expect(saveDraft).toHaveBeenCalledTimes(1);
  await act(async () => { stored?.("draft-2"); await settle(); });
  expect(saveDraft.mock.calls.map(([, input]) => input.previousDraftId)).toEqual(["draft-1", "draft-2"]);
  act(() => root.unmount());
});

it("notes no edit for a save that finishes after the hand-off began", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const answers: ((id: string) => void)[] = [];
  saveDraft.mockClear();
  mockNoteOutgoingEdit.mockClear();
  const waiting = () => new Promise<string>((resolve) => { answers.push(resolve); });
  saveDraft.mockImplementationOnce(waiting).mockImplementationOnce(waiting);
  const root = createRoot(document.createElement("div"));
  let autosave: ReturnType<typeof useComposeDraftAutosave> | null = null;

  function Probe({ body }: { body: string }) {
    const hook = useComposeDraftAutosave({
      sendScope: "compose:draft",
      runtime,
      enabled: false,
      to: "ann@example.com",
      cc: "",
      bcc: "",
      subject: "Plans",
      body,
      htmlBody: "",
      attachments: NO_ATTACHMENTS,
      identityId: "identity-1",
      answersMasked: false,
      replyContext: null,
      draftId: "draft-1",
      setDraftId: () => undefined,
      setDraftSaveStatus: () => undefined,
    });
    useEffect(() => {
      autosave = hook;
    });
    return null;
  }

  const client = new QueryClient();
  const show = (body: string) => act(async () => root.render(<QueryClientProvider client={client}><Probe body={body} /></QueryClientProvider>));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  await show("First");
  await act(async () => { autosave?.saveDraft().catch(() => undefined); await settle(); });
  await show("Typed while that was saved");
  await act(async () => { answers[0]?.("draft-2"); await settle(); });
  expect(mockNoteOutgoingEdit.mock.calls).toEqual([
    ["compose:draft", { fields: expect.objectContaining({ body: "Typed while that was saved" }), identityId: "identity-1", attachments: [], draft: { draftId: "draft-2", saved: false } }],
  ]);
  await act(async () => { autosave?.saveDraft().catch(() => undefined); await settle(); });
  await act(async () => {
    // The draft of the last render, draft-1, is gone by now.
    expect(autosave?.beginHandOff()).toBe("draft-2");
    answers[1]?.("draft-3");
    await settle();
  });
  expect(saveDraft).toHaveBeenCalledTimes(2);
  expect(mockNoteOutgoingEdit).toHaveBeenCalledTimes(1);
  act(() => root.unmount());
});

it("says once that Solace must stay open when a change to a message being sent is not kept", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mockToast.mockClear();
  const root = createRoot(document.createElement("div"));
  const client = new QueryClient();
  const file: PendingComposeAttachment = { id: "file", name: "plan.pdf", type: "application/pdf", size: 1, bytes: new Uint8Array(1) };

  function Probe({ body, attachments }: { body: string; attachments: PendingComposeAttachment[] }) {
    useComposeDraftAutosave({
      sendScope: "compose:not-kept",
      runtime,
      enabled: false,
      to: "ann@example.com",
      cc: "",
      bcc: "",
      subject: "Plans",
      body,
      htmlBody: "",
      attachments,
      identityId: "identity-1",
      answersMasked: false,
      replyContext: null,
      draftId: "draft-1",
      setDraftId: () => undefined,
      setDraftSaveStatus: () => undefined,
    });
    return null;
  }

  const show = (body: string, attachments = NO_ATTACHMENTS) => act(async () => {
    root.render(<QueryClientProvider client={client}><Probe body={body} attachments={attachments} /></QueryClientProvider>);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await show("First");
  expect(mockToast).not.toHaveBeenCalled();
  mockNoteOutgoingEdit.mockRejectedValueOnce(new Error("Full")).mockResolvedValueOnce(false);
  await show("First", [file]);
  await show("Second", [file]);
  await show("Third", [file]);
  expect(mockToast.mock.calls).toEqual([["Keep Solace open until your message is sent. This device couldn't store a copy of it.", "error"]]);
  act(() => root.unmount());
});

it("seals a rich draft's HTML with its text alternative", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  jest.mocked(encryptForRecipients).mockClear();
  const root = createRoot(document.createElement("div"));
  let save: (() => Promise<DraftSaveResult>) | null = null;

  function Probe() {
    const autosave = useComposeDraftAutosave({
      sendScope: "compose:draft",
      runtime,
      enabled: false,
      to: "ann@example.com",
      cc: "",
      bcc: "",
      subject: "Plans",
      body: "Meet at the harbour",
      htmlBody: "<p>Meet at the <strong>harbour</strong></p><ul><li>Bring a coat</li></ul>",
      attachments: NO_ATTACHMENTS,
      identityId: "identity-1",
      answersMasked: false,
      replyContext: null,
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
