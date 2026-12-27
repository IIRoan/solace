/** @jest-environment jsdom */

import React, { act } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { QueryClient } from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";
import { getMailComposeBridge, registerComposeCloseActions, settleComposeDraftSave, trackComposeSend } from "@/components/mail/mail-compose-bridge";
import {
  MailComposeProvider,
  useMailCompose,
  useMailComposeChrome,
} from "@/components/mail/mail-compose-context";
import { resolveMailServerLimits } from "@workspace/calendar-core";
import { useComposeDraftAutosave } from "@/hooks/use-compose-draft-autosave";
import { hasUnsavedWork } from "@/hooks/use-unsaved-work";
import type { JmapSession, UserKeyVault } from "@/lib/mail/types";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const saveDraft = jest.fn(
  async (_session: JmapSession, _input: Record<string, unknown>) => "draft-2",
);
const uploadTextBlob = jest.fn(async (_session: JmapSession, _content: string, _type?: string) => ({
  blobId: "sealed-draft",
  size: 128,
  type: "text/plain",
}));
const mockEncryptForRecipients = jest.fn(
  async (_input: { plaintext: string; recipientPublicKeysArmored: string[] }) => ({
    armoredMessage: "-----BEGIN PGP MESSAGE-----\nsealed\n-----END PGP MESSAGE-----",
  }),
);
const mockVerificationContext = { publicKeyArmored: "alice-public-key", fingerprint: "synthetic-fingerprint", ownAddresses: ["alice@solace.onl"] };
jest.mock("@/lib/mail/worker-client", () => ({
  mailCryptoWorkerClient: {
    getVerificationContext: () => mockVerificationContext,
    isVerificationContextCurrent: (context: unknown) => context === mockVerificationContext,
    encryptForRecipients: (input: {
      plaintext: string;
      recipientPublicKeysArmored: string[];
    }) => mockEncryptForRecipients(input),
  },
}));
const fallbackMailServerLimits = resolveMailServerLimits({});

function AutosaveProbe({
  mailboxRole = "drafts",
  onReady,
}: {
  mailboxRole?: string;
  onReady: (value: ReturnType<typeof useComposeDraftAutosave>) => void;
}) {
  const compose = useMailCompose();
  const autosave = useComposeDraftAutosave({
    client: {
      saveDraft,
      uploadTextBlob,
    } as never,
    session: { apiUrl: "https://mail.example.com/jmap/" } as JmapSession,
    unlockedVault: { publicKeyArmored: "alice-public-key", publicKeyFingerprint: "synthetic-fingerprint" } as UserKeyVault,
    mailboxes: [{ id: "drafts-1", role: mailboxRole }],
    identities: [{ id: "identity-1", email: "alice@solace.onl", name: "Alice" }],
    fallbackFromEmail: "alice@solace.onl",
    enabled: true,
  });

  React.useEffect(() => {
    onReady(autosave);
  }, [autosave, onReady]);

  return (
    <div>
      <span data-testid="to">{compose.composeTo}</span>
      <span data-testid="status">{compose.draftSaveStatus}</span>
    </div>
  );
}

function ComposeProbe({
  onReady,
}: {
  onReady: (value: ReturnType<typeof useMailCompose>) => void;
}) {
  const compose = useMailCompose();
  React.useEffect(() => {
    onReady(compose);
  }, [compose, onReady]);
  return null;
}

function ChromeProbe({
  onReady,
}: {
  onReady: (value: ReturnType<typeof useMailComposeChrome>) => void;
}) {
  const chrome = useMailComposeChrome();
  React.useEffect(() => {
    onReady(chrome);
  }, [chrome, onReady]);
  return null;
}

describe("useComposeDraftAutosave", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    jest.useFakeTimers();
    saveDraft.mockClear();
    uploadTextBlob.mockClear();
    mockEncryptForRecipients.mockClear();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    jest.useRealTimers();
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it.each(["drafts", "inbox"])("only autosaves to Drafts when the only role is %s", async (role) => {
    let compose: ReturnType<typeof useMailCompose> | null = null;
    let chrome: ReturnType<typeof useMailComposeChrome> | null = null;

    await act(async () => {
      root.render(
        <MailComposeProvider
          identities={[
            { id: "identity-1", email: "alice@solace.onl", name: "Alice" },
          ]}
          mailServerLimits={fallbackMailServerLimits}
          quoteDateOptions={{ timeFormat: "24h" }}
        >
          <ChromeProbe onReady={(value) => { chrome = value; }} />
          <ComposeProbe onReady={(value) => { compose = value; }} />
          <AutosaveProbe mailboxRole={role} onReady={() => {}} />
        </MailComposeProvider>,
      );
    });

    expect(compose).not.toBeNull();
    expect(chrome).not.toBeNull();
    expect(saveDraft).not.toHaveBeenCalled();

    await act(async () => {
      chrome!.setIsComposeOpen(true);
      compose!.setComposeTo("bob@example.com");
    });

    await act(async () => {
      jest.advanceTimersByTime(2000);
      await Promise.resolve();
    });

    if (role === "inbox") {
      expect(uploadTextBlob).not.toHaveBeenCalled();
      expect(saveDraft).not.toHaveBeenCalled();
      return;
    }
    expect(saveDraft).toHaveBeenCalledTimes(1);
    expect(saveDraft).toHaveBeenCalledWith(
      expect.objectContaining({ apiUrl: "https://mail.example.com/jmap/" }),
      expect.objectContaining({
        draftsMailboxId: "drafts-1",
        fromEmail: "alice@solace.onl",
        fromName: "Alice",
        subject: "(No subject)",
        ciphertext: { blobId: "sealed-draft", size: 128, type: "text/plain" },
      }),
    );
    const saved = saveDraft.mock.calls[0]?.[1];
    expect(saved).not.toHaveProperty("textBody");
    expect(saved).not.toHaveProperty("htmlBody");
    expect(mockEncryptForRecipients).toHaveBeenCalledWith({
      plaintext: expect.stringContaining("Content-Type: text/plain"),
      recipientPublicKeysArmored: ["alice-public-key"],
    });
    expect(uploadTextBlob).toHaveBeenCalledWith(
      expect.objectContaining({ apiUrl: "https://mail.example.com/jmap/" }),
      "-----BEGIN PGP MESSAGE-----\nsealed\n-----END PGP MESSAGE-----",
      "text/plain",
    );
  });

  it("counts as unsaved until the text is in a draft, and always with attachments", async () => {
    let compose: ReturnType<typeof useMailCompose> | null = null;
    let chrome: ReturnType<typeof useMailComposeChrome> | null = null;
    const queryClient = new QueryClient();
    const unsaved = () => {
      const asksBeforeLeaving = !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
      const isUnsaved = hasUnsavedWork(queryClient);
      expect(asksBeforeLeaving).toBe(isUnsaved);
      return isUnsaved;
    };
    const saveAfterTyping = async () => {
      jest.advanceTimersByTime(2000);
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    };
    let finishSave: (id: string) => void = () => {};

    await act(async () => {
      root.render(
        <MailComposeProvider
          identities={[
            { id: "identity-1", email: "alice@solace.onl", name: "Alice" },
          ]}
          mailServerLimits={fallbackMailServerLimits}
          quoteDateOptions={{ timeFormat: "24h" }}
        >
          <ChromeProbe onReady={(value) => { chrome = value; }} />
          <ComposeProbe onReady={(value) => { compose = value; }} />
          <AutosaveProbe onReady={() => {}} />
        </MailComposeProvider>,
      );
    });
    await act(async () => chrome!.setIsComposeOpen(true));
    expect(unsaved()).toBe(false);

    await act(async () => compose!.setComposeTo("bob@example.com"));
    expect(unsaved()).toBe(true);

    saveDraft.mockImplementationOnce(() => new Promise((resolve) => { finishSave = resolve; }));
    await act(saveAfterTyping);
    expect(saveDraft).toHaveBeenCalledTimes(1);
    expect(unsaved()).toBe(true);
    await act(async () => {
      finishSave("draft-1");
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
    expect(unsaved()).toBe(false);

    await act(async () => {
      compose!.setComposeAttachments([new File(["x"], "plan.txt")]);
    });
    await act(saveAfterTyping);
    expect(unsaved()).toBe(true);
  });

  it.each(["reply", "draft"])("keeps the conversation on every autosave of a %s", async (kind) => {
    let compose: ReturnType<typeof useMailCompose> | null = null;
    await act(async () => {
      root.render(
        <MailComposeProvider identities={[{ id: "identity-1", email: "alice@solace.onl", name: "Alice" }]} mailServerLimits={fallbackMailServerLimits} quoteDateOptions={{ timeFormat: "24h" }}>
          <ComposeProbe onReady={(value) => { compose = value; }} />
          <AutosaveProbe onReady={() => {}} />
        </MailComposeProvider>,
      );
    });
    const parent = { id: "parent", subject: "Plans", from: [{ email: "bob@example.com" }], messageId: ["parent@example.com"], references: ["root@example.com"] };
    const saved = { id: "draft-1", subject: "Re: Plans", to: [{ email: "bob@example.com" }], messageId: ["draft@example.com"], inReplyTo: ["parent@example.com"], references: ["root@example.com", "parent@example.com"], keywords: { $draft: true } };
    await act(async () => {
      if (kind === "reply") getMailComposeBridge()?.seedReply(parent, { text: "Hello", html: null });
      else getMailComposeBridge()?.seedDraft(saved, { plaintext: "Hi" });
    });
    for (const month of ["May", "June"]) {
      await act(async () => compose?.setComposeSubject(`Re: Plans ${month}`));
      await act(async () => compose?.setComposeSubject(`Re: Plans for ${month}`));
      await act(async () => { await jest.advanceTimersByTimeAsync(2000); });
    }
    const lineage = { inReplyTo: ["parent@example.com"], references: ["root@example.com", "parent@example.com"] };
    expect(saveDraft.mock.calls.map(([, input]) => input)).toEqual([
      expect.objectContaining({ ...lineage, previousDraftId: kind === "reply" ? undefined : "draft-1" }),
      expect.objectContaining({ ...lineage, previousDraftId: "draft-2" }),
    ]);
  });

  it("keeps a failed save visible until the next save starts", async () => {
    let compose: ReturnType<typeof useMailCompose> | null = null;
    let chrome: ReturnType<typeof useMailComposeChrome> | null = null;
    const flush = async () => {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    };
    const status = () =>
      container.querySelector('[data-testid="status"]')?.textContent;
    saveDraft.mockRejectedValueOnce(new Error("offline"));

    await act(async () => {
      root.render(
        <MailComposeProvider
          identities={[
            { id: "identity-1", email: "alice@solace.onl", name: "Alice" },
          ]}
          mailServerLimits={fallbackMailServerLimits}
          quoteDateOptions={{ timeFormat: "24h" }}
        >
          <ChromeProbe onReady={(value) => { chrome = value; }} />
          <ComposeProbe onReady={(value) => { compose = value; }} />
          <AutosaveProbe onReady={() => {}} />
        </MailComposeProvider>,
      );
    });

    await act(async () => {
      chrome!.setIsComposeOpen(true);
      compose!.setComposeTo("bob@example.com");
    });
    await act(async () => {
      jest.advanceTimersByTime(2000);
      await flush();
    });
    expect(status()).toBe("error");

    await act(async () => {
      jest.advanceTimersByTime(10_000);
      await flush();
    });
    expect(status()).toBe("error");

    await act(async () => {
      compose!.setComposeTo("bob@example.com, carol@example.com");
    });
    await act(async () => {
      jest.advanceTimersByTime(2000);
      await flush();
    });
    expect(saveDraft).toHaveBeenCalledTimes(2);
    expect(status()).toBe("saved");
  });

  it("keeps what was typed during a save as unsaved", async () => {
    let compose: ReturnType<typeof useMailCompose> | null = null;
    let chrome: ReturnType<typeof useMailComposeChrome> | null = null;
    const flush = async () => {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    };
    let finishSave: (draftId: string) => void = () => {};
    saveDraft.mockImplementationOnce(() => new Promise((resolve) => { finishSave = resolve; }));

    await act(async () => {
      root.render(
        <MailComposeProvider
          identities={[
            { id: "identity-1", email: "alice@solace.onl", name: "Alice" },
          ]}
          mailServerLimits={fallbackMailServerLimits}
          quoteDateOptions={{ timeFormat: "24h" }}
        >
          <ChromeProbe onReady={(value) => { chrome = value; }} />
          <ComposeProbe onReady={(value) => { compose = value; }} />
          <AutosaveProbe onReady={() => {}} />
        </MailComposeProvider>,
      );
    });
    await act(async () => {
      chrome!.setIsComposeOpen(true);
      compose!.setComposeTo("bob@example.com");
    });
    await act(async () => {
      jest.advanceTimersByTime(2000);
      await flush();
    });
    expect(saveDraft).toHaveBeenCalledTimes(1);

    await act(async () => {
      compose!.setComposeSubject("Typed while saving");
    });
    await act(async () => {
      finishSave("draft-2");
      await flush();
    });
    expect(getMailComposeBridge()?.isComposeDirty()).toBe(true);

    await act(async () => {
      jest.advanceTimersByTime(2000);
      await flush();
    });
    expect(saveDraft).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ subject: "Typed while saving" }));
    expect(getMailComposeBridge()?.isComposeDirty()).toBe(false);
  });

  it("saves a reopened draft when only its sender changed, still marked as answering a masked address", async () => {
    let compose: ReturnType<typeof useMailCompose> | null = null;
    await act(async () => {
      root.render(
        <MailComposeProvider
          identities={[
            { id: "identity-1", email: "alice@solace.onl", name: "Alice" },
          ]}
          mailServerLimits={fallbackMailServerLimits}
          quoteDateOptions={{ timeFormat: "24h" }}
        >
          <ComposeProbe onReady={(value) => { compose = value; }} />
          <AutosaveProbe onReady={() => {}} />
        </MailComposeProvider>,
      );
    });
    await act(async () => {
      getMailComposeBridge()?.seedDraft(
        { id: "draft-1", from: [{ email: "alice@solace.onl" }], to: [{ email: "shop@example.com" }], keywords: { $draft: true, "$solace-masked-reply": true } },
        { plaintext: "Hold it", html: "<p>Hold it</p>" },
      );
    });
    expect(compose!.composeAnswersMasked).toBe(true);
    await act(async () => {
      compose!.setSelectedIdentityId("identity-1+orders");
    });
    await act(async () => {
      jest.advanceTimersByTime(2000);
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
    expect(saveDraft).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ previousDraftId: "draft-1", fromEmail: "alice+orders@solace.onl", answersMasked: true }));
  });

  it("settles before a send without sealing a throwaway draft", async () => {
    let compose: ReturnType<typeof useMailCompose> | null = null;
    let chrome: ReturnType<typeof useMailComposeChrome> | null = null;

    await act(async () => {
      root.render(
        <MailComposeProvider
          identities={[
            { id: "identity-1", email: "alice@solace.onl", name: "Alice" },
          ]}
          mailServerLimits={fallbackMailServerLimits}
          quoteDateOptions={{ timeFormat: "24h" }}
        >
          <ChromeProbe onReady={(value) => { chrome = value; }} />
          <ComposeProbe onReady={(value) => { compose = value; }} />
          <AutosaveProbe onReady={() => {}} />
        </MailComposeProvider>,
      );
    });

    await act(async () => {
      chrome!.setIsComposeOpen(true);
      compose!.setComposeTo("bob@example.com");
    });
    await act(async () => {
      await settleComposeDraftSave();
      jest.advanceTimersByTime(5000);
      await Promise.resolve();
    });

    expect(saveDraft).not.toHaveBeenCalled();
    expect(mockEncryptForRecipients).not.toHaveBeenCalled();
  });

  describe("when something else takes over", () => {
    const parent = { id: "parent", subject: "Plans", from: [{ email: "bob@example.com" }], messageId: ["parent@example.com"] };
    const discardDraft = jest.fn((_draftId: string) => {});
    let compose: ReturnType<typeof useMailCompose> | null = null;
    let chrome: ReturnType<typeof useMailComposeChrome> | null = null;

    beforeEach(async () => {
      discardDraft.mockClear();
      await act(async () => {
        root.render(
          <MailComposeProvider identities={[{ id: "identity-1", email: "alice@solace.onl", name: "Alice" }]} mailServerLimits={fallbackMailServerLimits} quoteDateOptions={{ timeFormat: "24h" }}>
            <ChromeProbe onReady={(value) => { chrome = value; }} />
            <ComposeProbe onReady={(value) => { compose = value; }} />
            <AutosaveProbe onReady={() => {}} />
          </MailComposeProvider>,
        );
      });
      registerComposeCloseActions({ dismiss: () => chrome!.dismissCompose(), discardDraft });
      await act(async () => getMailComposeBridge()!.openNewCompose());
      await act(async () => compose!.setComposeSubject("Offer"));
    });
    afterEach(() => registerComposeCloseActions(null));

    it("puts the message being written in Drafts before a reply opens", async () => {
      await act(async () => {
        getMailComposeBridge()!.seedReply(parent, { text: "Hello", html: null });
        await jest.advanceTimersByTimeAsync(0);
      });
      expect(saveDraft).toHaveBeenCalledTimes(1);
      expect(saveDraft.mock.calls[0]?.[1]).toMatchObject({ subject: "Offer" });
      expect(getMailComposeBridge()!.getDraft().subject).toBe("Re: Plans");
      expect(getMailComposeBridge()!.getDraftIdRef()).toBeNull();
    });

    it("asks before a reply drops the files of the message being written", async () => {
      await act(async () => compose!.setComposeAttachments([new File(["x"], "plan.txt")]));
      await act(async () => {
        getMailComposeBridge()!.seedNewMessage({ email: "bob@example.com" });
        await jest.advanceTimersByTimeAsync(0);
      });
      expect(getMailComposeBridge()!.getDraft()).toMatchObject({ subject: "Offer", attachments: [expect.any(File)] });
    });

    it("discards the draft a running save stores after the message was cleared", async () => {
      let finishSave: (draftId: string) => void = () => {};
      saveDraft.mockImplementationOnce(() => new Promise((resolve) => { finishSave = resolve; }));
      await act(async () => { await jest.advanceTimersByTimeAsync(2000); });
      await act(async () => compose!.clearCompose());
      await act(async () => {
        finishSave("late-draft");
        await jest.advanceTimersByTimeAsync(0);
      });
      expect(discardDraft).toHaveBeenCalledWith("late-draft");
      expect(getMailComposeBridge()!.getDraftIdRef()).toBeNull();
    });

    it("saves the message when Mail is left before the autosave", async () => {
      await act(async () => root.render(null));
      await act(async () => { await jest.advanceTimersByTimeAsync(0); });
      expect(saveDraft).toHaveBeenCalledTimes(1);
      expect(saveDraft.mock.calls[0]?.[1]).toMatchObject({ subject: "Offer" });
    });

    it.each([[true, 0], [false, 1]])("leaves a message being sent to its send (sent: %s)", async (sent, saves) => {
      let answer: (sent: boolean) => void = () => {};
      void trackComposeSend(getMailComposeBridge()!.getComposeSessionId(), new Promise((resolve) => { answer = resolve; }));
      await act(async () => root.render(null));
      await act(async () => { await jest.advanceTimersByTimeAsync(2000); });
      expect(saveDraft).not.toHaveBeenCalled();
      await act(async () => {
        answer(sent);
        await jest.advanceTimersByTimeAsync(0);
      });
      expect(saveDraft).toHaveBeenCalledTimes(saves);
    });
  });
});
