"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useRef, type RefObject } from "react";
import { createLogger } from "@workspace/logger";
import { toast } from "@workspace/ui/lib/toast";
import type { StalwartJmapClient } from "@/lib/mail/jmap-client";
import type { JmapEmailMessage, JmapSession, UserKeyVault } from "@/lib/mail/types";
import {
  findComposeSend,
  getMailComposeBridge,
  registerComposeDraftSaver,
} from "@/components/mail/mail-compose-bridge";
import {
  useMailCompose,
  useMailComposeChrome,
} from "@/components/mail/mail-compose-context";
import {
  continueMailSendInBackground,
  findMailSender,
  getPrimaryMailboxId,
  MASKED_REPLY_KEYWORD,
  resolveOutgoingComposeBodies,
  sealMailForSelf,
  splitRecipientList,
  validateOutgoingJmapMessage,
} from "@workspace/calendar-core";
import type { MailServerPolicy } from "@workspace/calendar-core";
import { useUnsavedWorkCheck } from "@/hooks/use-unsaved-work";
import { isAuthNavigationPending } from "@/lib/auth-navigation";
import { createMailSealer } from "@/lib/mail/mail-app-helpers";

const log = createLogger("compose-draft-autosave");
const AUTOSAVE_DEBOUNCE_MS = 2000;

function clearPendingSave(
  timeoutRef: RefObject<ReturnType<typeof setTimeout> | null>,
) {
  if (timeoutRef.current) {
    clearTimeout(timeoutRef.current);
    timeoutRef.current = null;
  }
}

type ComposeDraftAutosaveInput = {
  client: StalwartJmapClient | null;
  session: JmapSession | null;
  unlockedVault: UserKeyVault | null;
  mailboxes: Array<{ id: string; role?: string | null }>;
  identities: Array<{
    id: string;
    email: string;
    name?: string | null;
  }>;
  fallbackFromEmail: string;
  mailServerPolicy?: MailServerPolicy | null;
  enabled: boolean;
  onDraftSaved?: (input: {
    savedDraftId: string;
    previousDraftId: string | null;
    preview: JmapEmailMessage;
  }) => void;
};

export function useComposeDraftAutosave(input: ComposeDraftAutosaveInput) {
  const {
    client,
    session,
    unlockedVault,
    mailboxes,
    identities,
    fallbackFromEmail,
    mailServerPolicy,
    onDraftSaved,
    enabled,
  } = input;
  const { isComposeOpen, isFullCompose } = useMailComposeChrome();
  const composeActive = isComposeOpen || isFullCompose;
  const {
    composeTo,
    composeCc,
    composeBcc,
    composeSubject,
    composeBody,
    composeHtmlBody,
    selectedIdentityId,
  } = useMailCompose();
  const inflightSaveRef = useRef<Promise<string | null> | null>(null);
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSavedDataRef = useRef<string>("");

  const saveDraftOnce = async (bridge = getMailComposeBridge()): Promise<string | null> => {
    if (!bridge || !client || !session || !unlockedVault) return null;

    const composeSessionId = bridge.getComposeSessionId();
    // Another message may have been opened while this one was being saved.
    const isStillOpen = () => bridge.getComposeSessionId() === composeSessionId;
    const draft = bridge.getDraft();
    const toAddresses = splitRecipientList(draft.to);
    const ccAddresses = splitRecipientList(draft.cc);
    const bccAddresses = splitRecipientList(draft.bcc);
    // A plain-text message keeps its last rich HTML only for switching back, so the draft stores its text alone.
    const { textBody: plainBody, htmlBody: htmlForDraft } = resolveOutgoingComposeBodies({
      body: draft.body,
      htmlBody: draft.plainTextMode ? "" : draft.htmlBody,
    });

    if (!bridge.hasUserContent()) {
      return bridge.getDraftIdRef();
    }

    const previousDraftId = bridge.getDraftIdRef();
    const payloadKey = JSON.stringify({
      to: toAddresses,
      cc: ccAddresses,
      bcc: bccAddresses,
      subject: draft.subject,
      body: plainBody,
      htmlBody: htmlForDraft ?? "",
      identityId: draft.identityId,
      draftId: previousDraftId,
    });

    if (payloadKey === lastSavedDataRef.current) {
      return previousDraftId;
    }

    const draftsMailboxId = getPrimaryMailboxId(mailboxes, "drafts");
    if (!draftsMailboxId) return null;

    const sizeError = validateOutgoingJmapMessage(
      {
        subject: draft.subject.trim() || "(No subject)",
        textBody: plainBody,
        htmlBody: htmlForDraft,
      },
      mailServerPolicy ?? null,
    );
    if (sizeError) {
      bridge.setDraftSaveStatus("error");
      return null;
    }

    const identity = findMailSender(identities, draft.identityId) ?? identities[0];
    const fromEmail = identity?.email ?? fallbackFromEmail;
    const fromName = identity?.name ?? null;
    const answersMasked = draft.replyContext?.answersMasked ?? false;

    bridge.setDraftSaveStatus("saving");

    const persistDraft = async () => {
      const ciphertext = await sealMailForSelf(
        { text: plainBody, html: htmlForDraft },
        createMailSealer({ client, session, unlockedVault }),
      );
      const savedDraftId = await client.saveDraft(session, {
        draftsMailboxId,
        fromEmail,
        fromName,
        to: toAddresses,
        cc: ccAddresses.length ? ccAddresses : undefined,
        bcc: bccAddresses.length ? bccAddresses : undefined,
        subject: draft.subject.trim() || "(No subject)",
        ciphertext,
        inReplyTo: draft.replyContext?.inReplyTo,
        references: draft.replyContext?.references,
        previousDraftId: previousDraftId ?? undefined,
        answersMasked,
      });

      if (isStillOpen()) {
        bridge.setDraftId(savedDraftId);
        lastSavedDataRef.current = payloadKey;
        bridge.acknowledgeSavedDraft(draft);
        bridge.setDraftSaveStatus("saved");
        window.setTimeout(() => {
          if (isStillOpen()) bridge.setDraftSaveStatus("idle");
        }, 2000);
      }

      onDraftSaved?.({
        savedDraftId,
        previousDraftId,
        preview: {
          id: savedDraftId,
          subject: draft.subject.trim() || "(No subject)",
          preview: (plainBody || draft.subject.trim() || "(No subject)").slice(
            0,
            256,
          ),
          receivedAt: new Date().toISOString(),
          keywords: { $draft: true, ...(answersMasked ? { [MASKED_REPLY_KEYWORD]: true } : {}) },
          mailboxIds: { [draftsMailboxId]: true },
          from: [{ email: fromEmail, ...(fromName ? { name: fromName } : {}) }],
          to: toAddresses.map((email) => ({ email })),
        },
      });

      return savedDraftId;
    };
    return persistDraft().catch((error: unknown) => {
      log.error("Failed to auto-save draft", error);
      if (isStillOpen()) bridge.setDraftSaveStatus("error");
      return null;
    });
  };

  const cancelPendingSave = () => clearPendingSave(saveTimeoutRef);

  const saveDraft = (): Promise<string | null> => {
    const previous = inflightSaveRef.current;
    const promise = (async () => {
      if (previous) {
        try {
          await previous;
        } catch {
          /* prior failure already surfaced */
        }
      }
      return saveDraftOnce();
    })();
    inflightSaveRef.current = promise;
    promise.finally(() => {
      if (inflightSaveRef.current === promise) {
        inflightSaveRef.current = null;
      }
    });
    return promise;
  };

  const settleDraftSave = async (): Promise<string | null> => {
    cancelPendingSave();
    // A prior failure already surfaced through the save status.
    return (await inflightSaveRef.current?.catch(() => null)) ?? null;
  };

  const flushDraftSave = async (bridge = getMailComposeBridge()): Promise<string | null> => {
    await settleDraftSave();
    return saveDraftOnce(bridge);
  };

  // Re-registered every commit, so the compose bridge always reaches this render's save functions.
  useEffect(() => {
    registerComposeDraftSaver({
      save: saveDraft,
      flush: flushDraftSave,
      settle: settleDraftSave,
      cancelPending: cancelPendingSave,
    });
    return () => registerComposeDraftSaver(null);
  });

  const autosave = useEffectEvent(() => {
    void saveDraft().catch((error) => {
      log.error("Failed to auto-save draft", error);
    });
  });

  // Going to Calendar or Home closes the message without asking, so it goes to Drafts, or out when it was being sent.
  const saveOnLeave = useEffectEvent(() => {
    const id = "compose-draft-saved";
    // Its Open button works only in Mail.
    toast.dismiss(id);
    const bridge = getMailComposeBridge();
    if (!bridge || !client || !composeActive || isAuthNavigationPending()) return;
    const composeSessionId = bridge.getComposeSessionId();
    const sending = findComposeSend(composeSessionId);
    const losesFiles = bridge.hasUnsavedFiles();
    if (!sending && !losesFiles && !(bridge.isComposeDirty() && bridge.hasUserContent())) return;
    if (sending) continueMailSendInBackground(`compose:${composeSessionId}`);
    const save = async () => {
      if (await sending) return;
      const savedDraftId = await flushDraftSave(bridge);
      if (!savedDraftId && bridge.hasUserContent()) toast.error("Couldn't save draft", { id });
      else if (losesFiles) toast.error(savedDraftId ? "Draft saved without its attachments" : "Attachments aren't saved with drafts", { id });
      else toast("Draft saved", { id });
    };
    save().catch((error: unknown) => log.error("Failed to save the draft on leaving", error));
  });
  useLayoutEffect(() => () => saveOnLeave(), []);

  useUnsavedWorkCheck(() => {
    if (inflightSaveRef.current) return true;
    const bridge = getMailComposeBridge();
    if (!composeActive || !bridge) return false;
    return (
      bridge.hasUnsavedFiles() ||
      (bridge.isComposeDirty() && bridge.hasUserContent())
    );
  });

  useEffect(() => {
    clearPendingSave(saveTimeoutRef);
    if (!enabled || !composeActive) return;
    if (!getMailComposeBridge()?.isComposeDirty()) return;

    const hasContent =
      composeTo.trim() ||
      composeCc.trim() ||
      composeBcc.trim() ||
      composeSubject.trim() ||
      composeBody.trim() ||
      composeHtmlBody.trim();
    if (!hasContent) return;

    const timeout = setTimeout(() => {
      saveTimeoutRef.current = null;
      autosave();
    }, AUTOSAVE_DEBOUNCE_MS);
    saveTimeoutRef.current = timeout;
    return () => clearTimeout(timeout);
  }, [
    composeTo,
    composeCc,
    composeBcc,
    composeSubject,
    composeBody,
    composeHtmlBody,
    selectedIdentityId,
    enabled,
    composeActive,
  ]);

  return { saveDraft, flushDraftSave, inflightSaveRef };
}
