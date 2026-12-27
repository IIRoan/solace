/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { hasUnsavedWork } from "@/hooks/use-unsaved-work";
import {
  MailComposeProvider,
  useMailCompose,
  useMailComposeChrome,
} from "@/components/mail/mail-compose-context";
import {
  getMailComposeBridge,
  registerComposeCloseActions,
  registerComposeDraftSaver,
} from "@/components/mail/mail-compose-bridge";
import { registerComposeInlineImage } from "@/lib/mail/compose-inline-images";
import { afterPaint, clearMailSendAttempts, completeMailSendAttempt, getMailSendAttemptStore, isMailSendScopeOpen, sendJmapMessage, resolveMailServerLimits } from "@workspace/calendar-core";

jest.mock("sonner", () => ({
  toast: Object.assign(jest.fn(), { error: jest.fn() }),
}));

const mockToast = jest.mocked(toast);
const fallbackMailServerLimits = resolveMailServerLimits({});

type ComposeProbeValue = ReturnType<typeof useMailCompose> &
  Pick<ReturnType<typeof useMailComposeChrome>, "requestComposeClose">;

function ComposeProbe({ onReady }: { onReady: (value: ComposeProbeValue) => void }) {
  const compose = useMailCompose();
  const { requestComposeClose } = useMailComposeChrome();
  React.useEffect(() => {
    onReady({ ...compose, requestComposeClose });
  }, [compose, requestComposeClose, onReady]);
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

describe("useMailCompose", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    clearMailSendAttempts();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    registerComposeDraftSaver(null);
    registerComposeCloseActions(null);
    mockToast.mockClear();
    mockToast.error.mockClear();
  });

  it("sends two consecutive compose intents with the real controller and account attempt store", async () => {
    let compose: ReturnType<typeof useMailCompose> | null = null;
    await act(async () => {
      root.render(<MailComposeProvider mailServerLimits={fallbackMailServerLimits} quoteDateOptions={{ timeFormat: "24h" }}><ComposeProbe onReady={(value) => { compose = value; }} /></MailComposeProvider>);
    });
    const scopes: string[] = [];
    const messageIds: string[] = [];
    let submissions = 0;
    for (const body of ["First message", "Second message"]) {
      await act(async () => { compose?.openNewCompose(); });
      const scope = getMailComposeBridge()?.getComposeSessionId();
      if (!scope) throw new Error("Compose session was not exposed");
      scopes.push(scope);
      const attempt = getMailSendAttemptStore("consecutive-controller").get(scope, "sender@solace.test");
      messageIds.push(attempt.messageId);
      await sendJmapMessage({ draftsMailboxId: "drafts", fromEmail: "sender@solace.test", to: ["recipient@solace.test"], subject: body, textBody: body, identityId: "identity", sentCopyCiphertext: null }, {
        attempt, mailAccountId: "consecutive-controller", submissionAccountId: "consecutive-controller", policy: null, onCleanupError: () => {},
        request: async () => { submissions += 1; return { methodResponses: [["Email/set", { created: { draft1: { id: `email-${submissions}` } } }, "c1"], ["EmailSubmission/set", { created: { s1: { id: `submission-${submissions}` } } }, "c2"]] }; },
      });
      completeMailSendAttempt("consecutive-controller", scope);
      await act(async () => { getMailComposeBridge()?.clearCompose(); });
    }
    expect(new Set(scopes).size).toBe(2);
    expect(new Set(messageIds).size).toBe(2);
    expect(submissions).toBe(2);
  });

  function registerCloseHarness(flushResult: string | null) {
    const closeActions = { dismiss: jest.fn(), discardDraft: jest.fn() };
    registerComposeCloseActions(closeActions);
    registerComposeDraftSaver({
      save: async () => flushResult,
      flush: async () => flushResult,
      settle: async () => null,
      cancelPending: () => {},
    });
    return closeActions;
  }

  function toastDiscardAction(mock: { mock: { calls: unknown[][] } }) {
    const options = mock.mock.calls.at(-1)?.[1] as
      | { action: { label: string; onClick: () => void } }
      | undefined;
    return options?.action;
  }

  function toastCancelAction(mock: { mock: { calls: unknown[][] } }) {
    const options = mock.mock.calls.at(-1)?.[1] as
      | { cancel?: { label: string; onClick: () => void } }
      | undefined;
    return options?.cancel;
  }

  it("updates draft fields and exposes them via the bridge", async () => {
    let latest: ComposeProbeValue | null = null;

    await act(async () => {
      root.render(
        <MailComposeProvider
          mailServerLimits={fallbackMailServerLimits}
          quoteDateOptions={{ timeFormat: "24h" }}
        >
          <ComposeProbe onReady={(value) => { latest = value; }} />
        </MailComposeProvider>,
      );
    });

    expect(latest).not.toBeNull();

    await act(async () => {
      latest!.setComposeTo("bob@solace.onl");
      latest!.setComposeSubject("Subject");
      latest!.setComposeBody("Body");
    });

    const draft = getMailComposeBridge()?.getDraft();
    expect(draft).toEqual(
      expect.objectContaining({
        to: "bob@solace.onl",
        subject: "Subject",
        body: "Body",
        replyContext: null,
      }),
    );
  });

  it("applies an html body updater to the latest body, as quoted image loading does", async () => {
    let latest: ComposeProbeValue | null = null;
    await act(async () => {
      root.render(
        <MailComposeProvider mailServerLimits={fallbackMailServerLimits} quoteDateOptions={{ timeFormat: "24h" }}>
          <ComposeProbe onReady={(value) => { latest = value; }} />
        </MailComposeProvider>,
      );
    });

    await act(async () => {
      latest!.setComposeHtmlBody("<p>Typed</p>");
      latest!.setComposeHtmlBody((current) => `${current}<p>Loaded</p>`);
    });

    expect(getMailComposeBridge()?.getDraft()).toEqual(
      expect.objectContaining({ htmlBody: "<p>Typed</p><p>Loaded</p>", body: "Typed\nLoaded" }),
    );
  });

  it("switches one message between rich and plain text without losing edits or the rich body", async () => {
    let latest: ComposeProbeValue | null = null;
    await act(async () => {
      root.render(
        <MailComposeProvider mailServerLimits={fallbackMailServerLimits} quoteDateOptions={{ timeFormat: "24h" }}>
          <ComposeProbe onReady={(value) => { latest = value; }} />
        </MailComposeProvider>,
      );
    });
    const rich = "<p>Hi <strong>Sam</strong></p><ul><li>One</li></ul>";
    await act(async () => latest!.setComposeHtmlBody(rich));

    await act(async () => latest!.setPlainTextMode(true));
    expect(getMailComposeBridge()?.getDraft()).toEqual(
      expect.objectContaining({ plainTextMode: true, body: "Hi Sam\n\n- One" }),
    );

    // Back without edits: the formatting comes back untouched.
    await act(async () => latest!.setPlainTextMode(false));
    expect(getMailComposeBridge()?.getDraft()).toEqual(expect.objectContaining({ plainTextMode: false, htmlBody: rich }));

    // Back after an edit: the edited text becomes the body.
    await act(async () => latest!.setPlainTextMode(true));
    await act(async () => latest!.setComposeBody("Hi Sam\n\n- One\n\nAdded"));
    await act(async () => latest!.setPlainTextMode(false));
    expect(getMailComposeBridge()?.getDraft()).toEqual(
      expect.objectContaining({ plainTextMode: false, htmlBody: "<p>Hi Sam</p><p>- One</p><p>Added</p>" }),
    );
    expect(localStorage.getItem("mail:composeSettings")).toBeNull();
  });

  it("gives a draft opened as plain text its rich body back when switched to rich unedited", async () => {
    localStorage.setItem("mail:composeSettings", JSON.stringify({ plainTextMode: true }));
    let latest: ComposeProbeValue | null = null;
    try {
      await act(async () => {
        root.render(
          <MailComposeProvider mailServerLimits={fallbackMailServerLimits} quoteDateOptions={{ timeFormat: "24h" }}>
            <ComposeProbe onReady={(value) => { latest = value; }} />
          </MailComposeProvider>,
        );
      });
      const rich = "<p>Hi <strong>Sam</strong></p><div data-quoted-html><p>Old</p></div>";
      await act(async () => {
        getMailComposeBridge()?.seedDraft({ id: "draft-1", subject: "Draft", to: [], keywords: { $draft: true } } as never, {
          plaintext: "Hi Sam",
          html: rich,
        });
      });
      expect(getMailComposeBridge()?.getDraft().plainTextMode).toBe(true);

      await act(async () => latest!.setPlainTextMode(false));

      expect(getMailComposeBridge()?.getDraft()).toEqual(expect.objectContaining({ plainTextMode: false, htmlBody: rich }));
    } finally {
      localStorage.removeItem("mail:composeSettings");
    }
  });

  it("counts an inserted image as content even when the text matches the seed", async () => {
    let latest: ComposeProbeValue | null = null;
    await act(async () => {
      root.render(
        <MailComposeProvider mailServerLimits={fallbackMailServerLimits} quoteDateOptions={{ timeFormat: "24h" }}>
          <ComposeProbe onReady={(value) => { latest = value; }} />
        </MailComposeProvider>,
      );
    });
    await act(async () => latest!.openNewCompose());
    expect(getMailComposeBridge()?.hasUserContent()).toBe(false);

    registerComposeInlineImage({
      cid: "pasted@solace",
      blobId: null,
      type: "image/png",
      name: "pasted.png",
      size: 3,
      dataUrl: "data:image/png;base64,AAAA",
      content: new Uint8Array([1, 2, 3]),
    });
    await act(async () =>
      latest!.setComposeHtmlBody('<p><img src="data:image/png;base64,AAAA" data-cid="pasted@solace"></p>'),
    );

    expect(getMailComposeBridge()?.hasUserContent()).toBe(true);
  });

  it("resetDraft clears compose state", async () => {
    let latest: ComposeProbeValue | null = null;

    await act(async () => {
      root.render(
        <MailComposeProvider
          mailServerLimits={fallbackMailServerLimits}
          quoteDateOptions={{ timeFormat: "24h" }}
        >
          <ComposeProbe onReady={(value) => { latest = value; }} />
        </MailComposeProvider>,
      );
    });

    await act(async () => {
      latest!.setComposeTo("alice@solace.onl");
      latest!.setComposeBody("Draft body");
    });

    const oldSession = getMailComposeBridge()?.getComposeSessionId();
    if (!oldSession) throw new Error("Compose session was not exposed");
    const attempt = getMailSendAttemptStore("reset-controller").get(`compose:${oldSession}`, "sender@solace.test");
    await act(async () => {
      getMailComposeBridge()?.resetDraft();
    });
    expect(attempt.retired).toBe(true);
    expect(() => getMailSendAttemptStore("reset-controller").get(`compose:${oldSession}`, "sender@solace.test")).toThrow("finished");
    expect(getMailComposeBridge()?.getComposeSessionId()).not.toBe(oldSession);

    expect(getMailComposeBridge()?.getDraft().to).toBe("");
    expect(getMailComposeBridge()?.getDraft().body).toBe("");
  });

  it("clearCompose wipes fields without closing chrome", async () => {
    let latest: ComposeProbeValue | null = null;
    const chrome: { current: ReturnType<typeof useMailComposeChrome> | null } = { current: null };

    await act(async () => {
      root.render(
        <MailComposeProvider
          mailServerLimits={fallbackMailServerLimits}
          quoteDateOptions={{ timeFormat: "24h" }}
        >
          <ChromeProbe onReady={(value) => { chrome.current = value; }} />
          <ComposeProbe onReady={(value) => { latest = value; }} />
        </MailComposeProvider>,
      );
    });

    await act(async () => {
      latest!.setComposeTo("alice@solace.onl");
      latest!.setComposeBody("Draft body");
      chrome.current?.setIsComposeOpen(true);
      chrome.current?.setIsFullCompose(true);
    });

    await act(async () => {
      latest!.clearCompose();
    });

    expect(getMailComposeBridge()?.getDraft().to).toBe("");
    expect(getMailComposeBridge()?.getDraft().body).toBe("");
    expect(chrome.current?.isComposeOpen).toBe(true);
    expect(chrome.current?.isFullCompose).toBe(true);
  });

  it("seedDraft opens full compose with message fields", async () => {
    await act(async () => {
      root.render(
        <MailComposeProvider
          mailServerLimits={fallbackMailServerLimits}
          quoteDateOptions={{ timeFormat: "24h" }}
        >
          <ComposeProbe onReady={() => {}} />
        </MailComposeProvider>,
      );
    });

    const message = {
      id: "draft-1",
      subject: "Saved draft",
      to: [{ email: "bob@solace.onl" }],
      cc: [],
      bcc: [],
      keywords: { $draft: true },
    } as const;

    const chrome: { current: ReturnType<typeof useMailComposeChrome> | null } = { current: null };

    await act(async () => {
      root.render(
        <MailComposeProvider
          mailServerLimits={fallbackMailServerLimits}
          quoteDateOptions={{ timeFormat: "24h" }}
        >
          <ChromeProbe onReady={(value) => { chrome.current = value; }} />
        </MailComposeProvider>,
      );
    });

    await act(async () => {
      getMailComposeBridge()?.seedDraft(message as never);
    });

    const draft = getMailComposeBridge()?.getDraft();
    expect(draft).toEqual(
      expect.objectContaining({
        to: "bob@solace.onl",
        subject: "Saved draft",
      }),
    );
    expect(chrome.current?.isFullCompose).toBe(true);
    expect(chrome.current?.isComposeOpen).toBe(false);
    expect(getMailComposeBridge()?.getDraftIdRef()).toBe("draft-1");
  });

  it("closes a clean saved draft immediately and offers discard", async () => {
    let latest: ComposeProbeValue | null = null;
    const closeActions = registerCloseHarness("draft-1");

    await act(async () => {
      root.render(
        <MailComposeProvider
          mailServerLimits={fallbackMailServerLimits}
          quoteDateOptions={{ timeFormat: "24h" }}
        >
          <ComposeProbe onReady={(value) => { latest = value; }} />
        </MailComposeProvider>,
      );
    });

    const message = {
      id: "draft-1",
      subject: "Saved draft",
      to: [{ email: "bob@solace.onl" }],
      cc: [],
      bcc: [],
      keywords: { $draft: true },
    } as const;

    await act(async () => {
      getMailComposeBridge()?.seedDraft(message as never);
    });

    await act(async () => {
      const bridge = getMailComposeBridge();
      bridge?.acknowledgeSavedDraft(bridge.getDraft());
    });

    expect(getMailComposeBridge()?.isComposeDirty()).toBe(false);

    let allowed = false;
    await act(async () => {
      allowed = latest!.requestComposeClose();
    });

    expect(allowed).toBe(true);
    expect(mockToast).toHaveBeenCalledWith("Draft saved", expect.anything());
    expect(toastDiscardAction(mockToast)?.label).toBe("Open");
    const action = toastCancelAction(mockToast);
    expect(action?.label).toBe("Discard");
    action?.onClick();
    expect(closeActions.discardDraft).toHaveBeenCalledWith("draft-1");
  });

  it("saves a dirty draft before closing", async () => {
    let latest: ComposeProbeValue | null = null;
    const closeActions = registerCloseHarness("draft-9");
    const afterClose = jest.fn();

    await act(async () => {
      root.render(
        <MailComposeProvider
          mailServerLimits={fallbackMailServerLimits}
          quoteDateOptions={{ timeFormat: "24h" }}
        >
          <ComposeProbe onReady={(value) => { latest = value; }} />
        </MailComposeProvider>,
      );
    });

    await act(async () => {
      latest!.setComposeSubject("Unsaved");
    });

    let allowed = true;
    await act(async () => {
      allowed = latest!.requestComposeClose(afterClose);
    });

    expect(allowed).toBe(false);
    expect(closeActions.dismiss).toHaveBeenCalledTimes(1);
    expect(afterClose).toHaveBeenCalledTimes(1);
    expect(mockToast).toHaveBeenCalledWith("Draft saved", expect.anything());
  });

  it("closes an untouched new compose without saving a draft", async () => {
    let latest: ComposeProbeValue | null = null;
    const closeActions = registerCloseHarness("draft-9");

    await act(async () => {
      root.render(
        <MailComposeProvider
          mailServerLimits={fallbackMailServerLimits}
          quoteDateOptions={{ timeFormat: "24h" }}
        >
          <ComposeProbe onReady={(value) => { latest = value; }} />
        </MailComposeProvider>,
      );
    });

    await act(async () => {
      latest!.openNewCompose();
    });
    // The editor re-serializes the seeded body on mount, which must not count as content.
    await act(async () => {
      latest!.setComposeHtmlBody("<p></p><p> </p>");
    });

    let allowed = false;
    await act(async () => {
      allowed = latest!.requestComposeClose();
    });

    expect(allowed).toBe(true);
    expect(mockToast).not.toHaveBeenCalled();
    expect(closeActions.discardDraft).not.toHaveBeenCalled();
  });

  it("holds Send until a forward's files are in, and warns about losing them only once something was written", async () => {
    let latest: ComposeProbeValue | null = null;
    const closeActions = registerCloseHarness("draft-9");
    await act(async () => {
      root.render(
        <MailComposeProvider mailServerLimits={fallbackMailServerLimits} quoteDateOptions={{ timeFormat: "24h" }}>
          <ComposeProbe onReady={(value) => { latest = value; }} />
        </MailComposeProvider>,
      );
    });
    let arrive: (files: File[]) => void = () => {};
    const file = new File(["%PDF"], "route.pdf", { type: "application/pdf" });
    await act(async () => getMailComposeBridge()?.seedForward(
      { id: "m1", subject: "Route", from: [{ email: "ann@example.com" }] } as never,
      { text: "Here it is", html: null },
      () => new Promise((resolve) => { arrive = resolve; }),
    ));
    expect(latest!.preparingFiles).toBe(1);
    await act(async () => arrive([file]));
    expect(latest!.preparingFiles).toBe(0);
    expect(getMailComposeBridge()?.getDraft().attachments).toEqual([file]);

    let allowed = false;
    await act(async () => { allowed = latest!.requestComposeClose(); });
    expect(allowed).toBe(true);
    expect(mockToast.error).not.toHaveBeenCalled();

    await act(async () => latest!.setComposeTo("bob@example.com"));
    await act(async () => { allowed = latest!.requestComposeClose(); });
    expect(allowed).toBe(false);
    expect(mockToast.error).toHaveBeenCalledWith("Attachments aren't saved with drafts", expect.anything());
    expect(closeActions.dismiss).not.toHaveBeenCalled();
  });

  it("discards an autosaved draft once its content is cleared", async () => {
    let latest: ComposeProbeValue | null = null;
    const closeActions = registerCloseHarness("draft-9");

    await act(async () => {
      root.render(
        <MailComposeProvider
          mailServerLimits={fallbackMailServerLimits}
          quoteDateOptions={{ timeFormat: "24h" }}
        >
          <ComposeProbe onReady={(value) => { latest = value; }} />
        </MailComposeProvider>,
      );
    });

    await act(async () => {
      latest!.openNewCompose();
    });
    await act(async () => {
      latest!.setComposeSubject("Temp");
      getMailComposeBridge()?.setDraftId("draft-5");
    });
    await act(async () => {
      latest!.setComposeSubject("");
    });

    let allowed = false;
    await act(async () => {
      allowed = latest!.requestComposeClose();
    });

    expect(allowed).toBe(true);
    expect(closeActions.discardDraft).toHaveBeenCalledWith("draft-5");
    expect(mockToast).not.toHaveBeenCalled();
  });

  it("Clear discards the copy autosaved while writing, but not a draft that was reopened", async () => {
    let latest: ComposeProbeValue | null = null;
    const closeActions = registerCloseHarness("draft-9");
    await act(async () => {
      root.render(
        <MailComposeProvider mailServerLimits={fallbackMailServerLimits} quoteDateOptions={{ timeFormat: "24h" }}>
          <ComposeProbe onReady={(value) => { latest = value; }} />
        </MailComposeProvider>,
      );
    });
    await act(async () => { latest!.openNewCompose(); });
    await act(async () => {
      latest!.setComposeSubject("Temp");
      getMailComposeBridge()?.setDraftId("draft-5");
    });
    await act(async () => { latest!.clearCompose(); });
    expect(closeActions.discardDraft.mock.calls).toEqual([["draft-5"]]);
    expect(getMailComposeBridge()?.getDraftIdRef()).toBeNull();

    await act(async () => { getMailComposeBridge()?.seedDraft({ id: "draft-6", subject: "Kept" }, { plaintext: "Hi", html: "" }); });
    expect(latest!.composeSubject).toBe("Kept");
    await act(async () => { latest!.clearCompose(); });
    expect(closeActions.discardDraft).toHaveBeenCalledTimes(1);
  });

  it("keeps compose open when the draft save fails", async () => {
    let latest: ComposeProbeValue | null = null;
    const closeActions = registerCloseHarness(null);

    await act(async () => {
      root.render(
        <MailComposeProvider
          mailServerLimits={fallbackMailServerLimits}
          quoteDateOptions={{ timeFormat: "24h" }}
        >
          <ComposeProbe onReady={(value) => { latest = value; }} />
        </MailComposeProvider>,
      );
    });

    await act(async () => {
      latest!.setComposeBody("Do not lose me");
    });

    await act(async () => {
      latest!.requestComposeClose();
    });

    expect(closeActions.dismiss).not.toHaveBeenCalled();
    expect(mockToast.error).toHaveBeenCalledWith(
      "Couldn't save draft",
      expect.anything(),
    );
    toastDiscardAction(mockToast.error)?.onClick();
    expect(closeActions.dismiss).toHaveBeenCalledTimes(1);
  });

  it("keeps an attachment-only draft open until closing is confirmed", async () => {
    let latest: ComposeProbeValue | null = null;
    const closeActions = registerCloseHarness(null);

    await act(async () => {
      root.render(
        <MailComposeProvider
          mailServerLimits={fallbackMailServerLimits}
          quoteDateOptions={{ timeFormat: "24h" }}
        >
          <ComposeProbe onReady={(value) => { latest = value; }} />
        </MailComposeProvider>,
      );
    });

    await act(async () => {
      latest!.setComposeAttachments([new File(["x"], "a.txt")]);
    });

    await act(async () => {
      latest!.requestComposeClose();
    });

    expect(closeActions.dismiss).not.toHaveBeenCalled();
    const action = toastDiscardAction(mockToast.error);
    expect(action?.label).toBe("Close anyway");
    action?.onClick();
    expect(closeActions.dismiss).toHaveBeenCalledTimes(1);
  });

  it("seedReply sets reply mode and threading context", async () => {
    await act(async () => {
      root.render(
        <MailComposeProvider
          mailServerLimits={fallbackMailServerLimits}
          quoteDateOptions={{ timeFormat: "24h" }}
        >
          <ComposeProbe onReady={() => {}} />
        </MailComposeProvider>,
      );
    });

    const message = {
      id: "msg-1",
      subject: "Question",
      from: [{ email: "bob@solace.onl", name: "Bob" }],
      to: [{ email: "alice@solace.onl" }],
      cc: [],
      bcc: [],
      receivedAt: "2026-06-19T10:00:00.000Z",
      textBody: [{ partId: "1", type: "text/plain" }],
      bodyValues: { "1": { value: "Hello?" } },
    } as const;

    await act(async () => {
      getMailComposeBridge()?.seedReply(message as never, null);
    });

    const draft = getMailComposeBridge()?.getDraft();
    expect(draft?.to).toBe("bob@solace.onl");
    expect(draft?.subject).toBe("Re: Question");
    expect(draft?.composeMode).toBe("reply");
    expect(draft?.replyContext).toEqual(
      expect.objectContaining({ threadId: null }),
    );
  });

  it("treats an untouched reply as clean so closing it saves no draft", async () => {
    await act(async () => {
      root.render(
        <MailComposeProvider
          mailServerLimits={fallbackMailServerLimits}
          quoteDateOptions={{ timeFormat: "24h" }}
        >
          <ComposeProbe onReady={() => {}} />
        </MailComposeProvider>,
      );
    });

    const message = {
      id: "msg-1",
      subject: "Question",
      from: [{ email: "bob@solace.onl" }],
      to: [{ email: "alice@solace.onl" }],
      receivedAt: "2026-06-19T10:00:00.000Z",
      textBody: [{ partId: "1", type: "text/plain" }],
      bodyValues: { "1": { value: "Hello?" } },
    } as const;

    await act(async () => {
      getMailComposeBridge()?.seedReply(message as never, null);
    });

    expect(getMailComposeBridge()?.isComposeDirty()).toBe(false);
  });
});

function StrictAutoCompose() {
  const compose = useMailCompose();
  const opened = React.useRef(false);
  React.useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    compose.openNewCompose();
  }, [compose]);
  return null;
}

describe("a message that comes back from an undone send", () => {
  it("waits for the one being written to close, then opens with its files", async () => {
    let compose: ReturnType<typeof useMailCompose> | null = null;
    let chrome: ReturnType<typeof useMailComposeChrome> | null = null;
    const container = document.createElement("div");
    const root = createRoot(container);
    const queryClient = new QueryClient();
    await act(async () => {
      root.render(
        <MailComposeProvider mailServerLimits={fallbackMailServerLimits} quoteDateOptions={{ timeFormat: "24h" }}>
          <ComposeProbe onReady={(value) => { compose = value; }} />
          <ChromeProbe onReady={(value) => { chrome = value; }} />
        </MailComposeProvider>,
      );
    });
    await act(async () => { compose?.openNewCompose(); });
    const written = getMailComposeBridge()?.getDraft();
    if (!written) throw new Error("Compose did not open");
    const file = new File(["plan"], "plan.txt", { type: "text/plain" });
    const undone = { ...written, to: "ann@example.com", subject: "Undone", body: "Hello Ann", attachments: [file] };
    await act(async () => { compose?.setComposeSubject("Being written"); });

    await act(async () => { getMailComposeBridge()?.restoreDraft(undone, "sealed-copy"); });
    await act(async () => { getMailComposeBridge()?.restoreDraft({ ...undone, subject: "Undone later" }, null); });
    expect(getMailComposeBridge()?.getDraft()).toMatchObject({ subject: "Being written", attachments: [] });
    expect(mockToast.mock.calls.map(([message]) => message)).toEqual(["Your message opens when you close this one.", "Your message opens when you close this one."]);
    expect(hasUnsavedWork(queryClient)).toBe(true);

    const close = async () => {
      await act(async () => { chrome?.dismissCompose(); });
      // The next one opens once this one is off the screen.
      await act(async () => { await new Promise<void>((resolve) => { afterPaint(resolve); }); });
    };
    await close();
    expect(getMailComposeBridge()?.getDraft()).toMatchObject({ to: "ann@example.com", subject: "Undone", body: "Hello Ann", attachments: [file] });
    expect(getMailComposeBridge()?.getDraftIdRef()).toBe("sealed-copy");
    await close();
    expect(getMailComposeBridge()?.getDraft()).toMatchObject({ subject: "Undone later" });
    expect(hasUnsavedWork(queryClient)).toBe(false);
    act(() => root.unmount());
    mockToast.mockClear();
  });
});

it("keeps the real controller's active scope open through StrictMode replay and closes it on unmount", async () => {
  clearMailSendAttempts();
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(<React.StrictMode><MailComposeProvider mailServerLimits={fallbackMailServerLimits} quoteDateOptions={{ timeFormat: "24h" }}><StrictAutoCompose /></MailComposeProvider></React.StrictMode>));
  const session = getMailComposeBridge()?.getComposeSessionId();
  if (!session) throw new Error("Missing compose session");
  const scope = `compose:${session}`;
  const attempt = getMailSendAttemptStore("strict-controller").get(scope, "owner@solace.test");
  expect(attempt.cancelled).toBe(false);
  await expect(sendJmapMessage({ draftsMailboxId: "drafts", fromEmail: "owner@solace.test", to: ["other@solace.test"], subject: "StrictMode first send", textBody: "Body", identityId: "identity", sentCopyCiphertext: null, isCurrent: () => isMailSendScopeOpen(scope) }, { attempt, mailAccountId: "strict-controller", submissionAccountId: "strict-controller", policy: null, onCleanupError: () => {}, request: async () => ({ methodResponses: [["Email/set", { created: { draft1: { id: "sent" } } }, "c1"], ["EmailSubmission/set", { created: { s1: { id: "receipt" } } }, "c2"]] }) })).resolves.toMatchObject({ submissionId: "receipt" });
  await act(async () => root.unmount());
  expect(attempt.retired).toBe(true);
  expect(() => getMailSendAttemptStore("strict-controller").get(scope, "owner@solace.test")).toThrow("finished");
});
