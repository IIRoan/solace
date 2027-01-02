"use client";

import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { closeOutgoing, returnOutgoingEditors, updateOutgoing } from "@/lib/mail/web-outgoing";
import { toast } from "@workspace/ui/lib/toast";
import {
  afterPaint,
  createMailSendSessionId,
  createMailSendScopeLifetime,
  discardMailSendAttempt,
  hasUnansweredMailSend,
  findMailSender,
  hasComposeUserContent,
  parseMailtoLink,
  composeHtmlToPlainText,
  htmlToPlainText,
  plainTextToComposeHtml,
  senderIdentityId,
  type ComposeTextFields,
  type MailQuoteSource,
  type MailServerLimits,
  type MailtoDraft,
  type QuotedDateOptions,
} from "@workspace/calendar-core";
import { useUnsavedWorkCheck } from "@/hooks/use-unsaved-work";
import type { JmapEmailMessage, JmapIdentity } from "@/lib/mail/types";
import { readMailComposeSettings } from "@/lib/mail/compose-settings";
import { hasInsertedComposeImage, resetComposeInlineImages } from "@/lib/mail/compose-inline-images";
import { resolveMailLink, takeMailLinkFragment, type MailLink } from "@/lib/mail/mail-link-handoff";
import type { QuotedInlineAttachment } from "@/lib/mail/compose-editor-utils";
import {
  cancelComposeDraftSave,
  composeBridgeRef,
  findComposeSend,
  flushComposeDraftSave,
  getComposeCloseActionsRef,
  settleComposeDraftSave,
} from "./mail-compose-bridge";
import {
  buildDraftSeed,
  buildForwardSeed,
  buildMailtoSeed,
  buildNewMessageSeed,
  buildOpenNewComposeSeed,
  buildReplySeed,
} from "./mail-compose-seed";
import {
  initialMailComposeState,
  mailComposeReducer,
  type MailComposeAction,
  type MailComposeState,
} from "./mail-compose-state";
import type {
  ComposeDraft,
  ComposeMode,
  DraftSaveStatus,
} from "./mail-compose-types";
import {
  buildComposeSnapshot,
  buildNewComposeBodies,
  toComposeDraft,
  type ComposeSnapshot,
} from "./mail-compose-utils";

/** Fallback content check for reopened drafts and unseeded composes. */
function hasSavableContent(draft: ComposeDraft): boolean {
  return Boolean(
    draft.to.trim() ||
    draft.cc.trim() ||
    draft.bcc.trim() ||
    draft.subject.trim() ||
    draft.body.trim() ||
    draft.htmlBody.trim(),
  );
}

function toComposeTextFields(draft: ComposeDraft): ComposeTextFields {
  return {
    to: draft.to,
    cc: draft.cc,
    bcc: draft.bcc,
    subject: draft.subject,
    // A plain-text message keeps its last rich HTML only for switching back, so its text is the body.
    body: !draft.plainTextMode && draft.htmlBody ? htmlToPlainText(draft.htmlBody) : draft.body,
  };
}

function patchAttachments(
  dispatch: Dispatch<MailComposeAction>,
  value: SetStateAction<File[]>,
) {
  dispatch({
    type: "updateAttachments",
    updater:
      typeof value === "function"
        ? (attachments) => value(attachments)
        : () => value,
  });
}

type RestoredDraft = { snapshot: ComposeDraft; draftId: string | null; recovery?: { id: string; sendAt: string | null } };

export function useMailComposeController({
  identities,
  mailServerLimits,
  quoteDateOptions,
}: {
  identities: JmapIdentity[];
  mailServerLimits: MailServerLimits;
  quoteDateOptions: QuotedDateOptions;
}) {
  const [state, dispatch] = useReducer(
    mailComposeReducer,
    initialMailComposeState,
    (initial) => ({
      ...initial,
      selectedIdentityId: identities[0]?.id ?? null,
    }),
  );
  const composeActive = state.isComposeOpen || state.isFullCompose;
  // Messages coming back from an undone send never replace the one being written.
  const [waitingRestores, setWaitingRestores] = useState<RestoredDraft[]>([]);
  const [preparingFiles, setPreparingFiles] = useState(0);
  const sendSessionIdRef = useRef<string | null>(null);
  const draftIdRef = useRef<string | null>(null);
  const baselineRef = useRef<ComposeSnapshot | null>(null);
  const seedTextRef = useRef<ComposeTextFields | null>(null);
  const explicitCloseRef = useRef(false);
  const afterSendRef = useRef<(() => void) | undefined>(undefined);
  const closingRef = useRef(false);
  const plainSwitchTextRef = useRef<string | null>(null);
  const forwardedFilesRef = useRef<ReadonlySet<File>>(new Set());
  useEffect(() => returnOutgoingEditors, []);
  const [sendLifetime] = useState(createMailSendScopeLifetime);
  useEffect(() => sendLifetime.activate(() => sendSessionIdRef.current ? `compose:${sendSessionIdRef.current}` : null), [sendLifetime]);

  const resolvedIdentityId =
    findMailSender(identities, state.selectedIdentityId)?.id ?? identities[0]?.id ?? null;
  // A plus address belongs to the message it was chosen for, so the next one starts from its identity.
  const startIdentityId = resolvedIdentityId && senderIdentityId(resolvedIdentityId);

  useEffect(() => {
    draftIdRef.current = state.draftId;
  }, [state.draftId]);

  const draft = toComposeDraft(
    {
      composeTo: state.composeTo,
      composeCc: state.composeCc,
      composeBcc: state.composeBcc,
      composeSubject: state.composeSubject,
      composeBody: state.composeBody,
      composeHtmlBody: state.composeHtmlBody,
      plainTextMode: state.plainTextMode,
      composeAttachments: state.composeAttachments,
      composeMode: state.composeMode,
      quotedAttachments: state.quotedAttachments,
      signatureChoice: state.signatureChoice,
      composeReplyContext: state.composeReplyContext,
    },
    resolvedIdentityId,
    state.draftId,
  );

  const draftRef = useRef(draft);
  // Before the autosave's own effect, which compares this draft with the saved one.
  useLayoutEffect(() => {
    draftRef.current = draft;
    if (composeActive && sendSessionIdRef.current) updateOutgoing(sendSessionIdRef.current, draft, state.scheduledSendAt);
  }, [draft, composeActive, state.scheduledSendAt]);

  // Takes what was saved, because the text may have changed while the save was under way.
  const acknowledgeSavedDraft = (saved: ComposeDraft) => {
    baselineRef.current = buildComposeSnapshot(saved);
  };

  const isComposeDirty = () => {
    const baseline = baselineRef.current;
    if (!baseline) return true;
    const current = buildComposeSnapshot(draftRef.current);
    return current.to !== baseline.to ||
      current.cc !== baseline.cc ||
      current.bcc !== baseline.bcc ||
      current.subject !== baseline.subject ||
      current.body !== baseline.body ||
      current.htmlBody !== baseline.htmlBody ||
      current.plainTextMode !== baseline.plainTextMode ||
      current.attachmentCount !== baseline.attachmentCount ||
      current.identityId !== baseline.identityId;
  };

  const hasUserContent = () => {
    const current = draftRef.current;
    const seed = seedTextRef.current;
    // An inserted or pasted image is content even when the text matches the seed.
    if (!current.plainTextMode && hasInsertedComposeImage(current.htmlBody)) return true;
    // A reopened draft already holds user content; only fresh composes compare against their seed.
    if (!seed || current.composeMode === "draft") {
      return hasSavableContent(current);
    }
    return hasComposeUserContent(toComposeTextFields(current), seed);
  };

  const hasUnsavedFiles = () => {
    const { attachments } = draftRef.current;
    return attachments.length > 0 &&
      (hasUserContent() || attachments.some((file) => !forwardedFilesRef.current.has(file)));
  };

  const closeCompose = (afterClose?: () => void) => {
    if (sendSessionIdRef.current) discardMailSendAttempt(`compose:${sendSessionIdRef.current}`);
    getComposeCloseActionsRef().current?.dismiss();
    afterClose?.();
  };

  const discardDraft = (draftId: string | null) => {
    if (draftId) getComposeCloseActionsRef().current?.discardDraft?.(draftId);
  };

  // Drops the copy autosaved while writing this message; a reopened draft was there before and stays.
  const discardAutosavedDraft = () => {
    if (draftRef.current.composeMode === "draft") return cancelComposeDraftSave();
    const storedDraftId = draftIdRef.current;
    settleComposeDraftSave()
      .then((savedDraftId) => discardDraft(savedDraftId ?? storedDraftId))
      .catch(() => discardDraft(storedDraftId));
  };

  const notifyDraftSaved = (draftId: string) => {
    toast("Draft saved", {
      id: "compose-draft-saved",
      action: {
        label: "Open",
        onClick: () =>
          getComposeCloseActionsRef().current?.openDraft?.(draftId),
      },
      cancel: { label: "Discard", onClick: () => discardDraft(draftId) },
    });
  };

  const saveDraftAndClose = async (afterClose?: () => void) => {
    const id = getComposeSessionId();
    const sending = findComposeSend(id);
    if (sending) afterSendRef.current = afterClose;
    const sent = await sending;
    if (sendSessionIdRef.current !== id) return;
    afterSendRef.current = undefined;
    if (sent) return closeCompose(afterClose);
    // A refused message stays open beside the toast that says why.
    if (sent === false) return;
    const savedDraftId = await flushComposeDraftSave();
    if (!savedDraftId && hasUserContent()) {
      // Keep compose open so a failed save never silently drops the message.
      toast.error("Couldn't save draft", {
        id: "compose-draft-saved",
        action: {
          label: "Discard",
          onClick: () => {
            discardDraft(draftIdRef.current);
            closeCompose(afterClose);
          },
        },
        cancel: undefined,
      });
      return;
    }
    const finishClose = () => {
      closeCompose(afterClose);
      if (savedDraftId) notifyDraftSaved(savedDraftId);
    };
    // Drafts are saved without file attachments, so dropping them needs explicit consent.
    if (hasUnsavedFiles()) {
      toast.error("Attachments aren't saved with drafts", {
        id: "compose-draft-saved",
        action: { label: "Close anyway", onClick: finishClose },
        cancel: undefined,
      });
      return;
    }
    finishClose();
  };

  const requestComposeClose = (afterClose?: () => void) => {
    const id = getComposeSessionId();
    const isSending = Boolean(findComposeSend(id));
    if (!isSending && hasUnansweredMailSend(`compose:${id}`)) {
      toast.error("This message may have been sent. Closing it stops checking for confirmation.", {
        action: { label: "Close anyway", onClick: () => {
          if (sendSessionIdRef.current === id && !findComposeSend(id)) {
            void saveDraftAndClose(afterClose).catch(() => toast.error("Couldn't save draft"));
          }
        } },
      });
      return false;
    }
    if (!isSending && !hasUserContent() && !hasUnsavedFiles()) {
      discardAutosavedDraft();
      return true;
    }
    if (!isSending && !isComposeDirty() && !hasUnsavedFiles()) {
      if (draftIdRef.current) notifyDraftSaved(draftIdRef.current);
      return true;
    }
    if (!closingRef.current) {
      closingRef.current = true;
      void saveDraftAndClose(afterClose)
        .catch(() => toast.error("Couldn't save draft"))
        .finally(() => {
          if (sendSessionIdRef.current === id) closingRef.current = false;
        });
    }
    return false;
  };

  /** Closes the message being written first, so opening another never replaces it. */
  const closeThenOpen = (open: () => void) => {
    if (!composeActive) open();
    else if (requestComposeClose(open)) closeCompose(open);
  };

  // A message that opens as plain text but carries rich HTML (a draft) gets that HTML back on switching to rich, unless edited.
  const rememberPlainSwitch = (draft: ComposeDraft) => {
    plainSwitchTextRef.current = draft.plainTextMode && draft.htmlBody.trim() ? draft.body : null;
  };

  const resetDraftRefs = (handedOff = false) => {
    if (!handedOff && sendSessionIdRef.current) {
      closeOutgoing(sendSessionIdRef.current);
      discardMailSendAttempt(`compose:${sendSessionIdRef.current}`);
    }
    afterSendRef.current = undefined;
    closingRef.current = false;
    sendSessionIdRef.current = createMailSendSessionId();
    setPreparingFiles(0);
    forwardedFilesRef.current = new Set();
    draftIdRef.current = null;
    baselineRef.current = null;
    seedTextRef.current = null;
    explicitCloseRef.current = false;
    plainSwitchTextRef.current = null;
  };

  const getComposeSessionId = () => {
    if (!sendSessionIdRef.current) sendSessionIdRef.current = createMailSendSessionId();
    return sendSessionIdRef.current;
  };

  const whilePreparing = async <Result,>(work: Promise<Result>): Promise<Result | null> => {
    const composeSession = getComposeSessionId();
    const ifCurrent = (settle: () => Result): Result | null => {
      if (sendSessionIdRef.current !== composeSession) return null;
      setPreparingFiles((count) => count - 1);
      return settle();
    };
    setPreparingFiles((count) => count + 1);
    return work.then(
      (result) => ifCurrent(() => result),
      (error: unknown) => ifCurrent(() => { throw error; }),
    );
  };

  const applySeed = (seed: {
    patch: Partial<MailComposeState>;
    identityId?: string | null;
  }) => {
    resetComposeInlineImages();
    resetDraftRefs();
    const seededDraft = toComposeDraft(
      { ...state, ...seed.patch },
      seed.identityId ?? startIdentityId,
      null,
    );
    // Baseline is the seeded state so an untouched reply/forward closes without saving a draft.
    baselineRef.current = buildComposeSnapshot(seededDraft);
    rememberPlainSwitch(seededDraft);
    seedTextRef.current = toComposeTextFields(seededDraft);
    dispatch({ type: "incrementSession" });
    dispatch({
      type: "patch",
      patch: {
        signatureChoice: undefined,
        scheduledSendAt: null,
        isComposeMinimized: false,
        ...seed.patch,
        selectedIdentityId: seed.identityId ?? startIdentityId,
      },
    });
  };

  const resetDraft = (handedOff = false) => {
    const openNext = afterSendRef.current;
    resetDraftRefs(handedOff);
    dispatch({
      type: "resetDraft",
      selectedIdentityId: identities[0]?.id ?? null,
      plainTextMode: readMailComposeSettings().plainTextMode,
    });
    openNext?.();
  };

  const clearCompose = () => {
    resetDraftRefs();
    resetComposeInlineImages();
    dispatch({
      type: "clearComposeFields",
      selectedIdentityId: identities[0]?.id ?? null,
      plainTextMode: readMailComposeSettings().plainTextMode,
    });
  };

  const dismissCompose = () => {
    clearCompose();
    dispatch({
      type: "patch",
      patch: { isComposeOpen: false, isFullCompose: false, isComposeMinimized: false },
    });
  };

  const openNewCompose = () => {
    const seed = buildOpenNewComposeSeed(identities, startIdentityId);
    applySeed(seed);
    const identity = findMailSender(identities, startIdentityId);
    const seeded = buildNewComposeBodies(identity);
    baselineRef.current = buildComposeSnapshot({
      ...toComposeDraft(
        {
          composeTo: "",
          composeCc: "",
          composeBcc: "",
          composeSubject: "",
          composeBody: seeded.body,
          composeHtmlBody: seeded.htmlBody,
          plainTextMode: seeded.plainTextMode,
          composeAttachments: [],
          composeMode: "new",
          quotedAttachments: [],
          composeReplyContext: null,
        },
        startIdentityId,
        null,
      ),
    });
  };

  const seedReply = (
    message: JmapEmailMessage,
    decrypted: MailQuoteSource | null,
    mode: "reply" | "reply-all" = "reply",
  ) => {
    closeThenOpen(() => applySeed(
      buildReplySeed(
        message,
        decrypted,
        identities,
        startIdentityId,
        quoteDateOptions,
        mode,
      ),
    ));
  };

  const seedForward = (
    message: JmapEmailMessage,
    decrypted: MailQuoteSource | null,
    loadFiles: () => Promise<File[]>,
  ) => {
    closeThenOpen(() => {
      applySeed(
        buildForwardSeed(
          message,
          decrypted,
          identities,
          startIdentityId,
          quoteDateOptions,
        ),
      );
      whilePreparing(loadFiles())
        .then((files) => {
          if (!files) return;
          forwardedFilesRef.current = new Set(files);
          patchAttachments(dispatch, (attached) => [...files, ...attached]);
        })
        .catch(() => toast.error("Could not attach the original's files."));
    });
  };

  const seedNewMessage = (recipient: {
    email: string;
    name?: string | null;
  }) => {
    closeThenOpen(() => applySeed(buildNewMessageSeed(recipient, identities, startIdentityId)));
  };

  const seedMailto = (draft: MailtoDraft) => {
    closeThenOpen(() => applySeed(buildMailtoSeed(draft, identities, startIdentityId)));
  };

  const openRestored = ({ snapshot, draftId, recovery }: RestoredDraft) => {
    resetDraftRefs();
    if (recovery) sendSessionIdRef.current = recovery.id;
    rememberPlainSwitch(snapshot);
    draftIdRef.current = draftId;
    dispatch({ type: "incrementSession" });
    dispatch({
      type: "patch",
      patch: {
        scheduledSendAt: recovery?.sendAt ?? null,
        composeTo: snapshot.to,
        composeCc: snapshot.cc,
        composeBcc: snapshot.bcc,
        composeSubject: snapshot.subject,
        composeBody: snapshot.body,
        composeHtmlBody: snapshot.htmlBody,
        plainTextMode: snapshot.plainTextMode,
        composeAttachments: snapshot.attachments,
        composeReplyContext: snapshot.replyContext,
        composeMode: snapshot.composeMode,
        signatureChoice: snapshot.signatureChoice,
        selectedIdentityId: snapshot.identityId,
        draftId,
        isComposeOpen: true,
        isComposeMinimized: false,
      },
    });
  };

  const restoreDraft = (snapshot: ComposeDraft, draftId: string | null, recovery?: RestoredDraft["recovery"]) => {
    if (!composeActive) {
      openRestored({ snapshot, draftId, recovery });
      return;
    }
    setWaitingRestores((queue) => [...queue, { snapshot, draftId, recovery }]);
    toast("Your message opens when you close this one.");
  };

  const openWaitingRestore = useEffectEvent(() => {
    const [next, ...rest] = waitingRestores;
    if (!next) return;
    setWaitingRestores(rest);
    openRestored(next);
  });
  const restoreWaits = waitingRestores.length > 0;
  useEffect(() => {
    if (!composeActive && restoreWaits) return afterPaint(() => openWaitingRestore());
  }, [composeActive, restoreWaits]);
  useUnsavedWorkCheck(() => restoreWaits);

  // A mailto link from another tab's message arrives as an opaque fragment id, resolved once this tab's identities load.
  const mailtoLinkIdRef = useRef<string | null>(null);
  const seedMailtoLink = useEffectEvent((link: MailLink | null) => {
    mailtoLinkIdRef.current = "";
    const draft = link ? parseMailtoLink(link.href) : null;
    if (draft) seedMailto(draft);
  });
  const hasIdentities = identities.length > 0;
  useEffect(() => {
    if (mailtoLinkIdRef.current === null) mailtoLinkIdRef.current = takeMailLinkFragment();
    const id = mailtoLinkIdRef.current;
    if (!hasIdentities || !id) return;
    let current = true;
    resolveMailLink(id).then(
      (link) => {
        if (current) seedMailtoLink(link);
      },
      () => {
        if (current) seedMailtoLink(null);
      },
    );
    return () => {
      current = false;
    };
  }, [hasIdentities]);

  const seedDraft = (
    message: JmapEmailMessage,
    overrides?: {
      plaintext?: string | null;
      html?: string | null;
    },
  ) => {
    const seed = buildDraftSeed(
      message,
      identities,
      startIdentityId,
      overrides,
    );
    applySeed(seed);
    if (seed.identityId) {
      draftIdRef.current = message.id;
    }
    baselineRef.current = buildComposeSnapshot(
      toComposeDraft(
        {
          composeTo: seed.patch.composeTo ?? "",
          composeCc: seed.patch.composeCc ?? "",
          composeBcc: seed.patch.composeBcc ?? "",
          composeSubject: seed.patch.composeSubject ?? "",
          composeBody: seed.patch.composeBody ?? "",
          composeHtmlBody: seed.patch.composeHtmlBody ?? "",
          plainTextMode: seed.patch.plainTextMode ?? false,
          composeAttachments: [],
          composeMode: (seed.patch.composeMode ?? "draft") as ComposeMode,
          quotedAttachments:
            (seed.patch.quotedAttachments as QuotedInlineAttachment[]) ?? [],
          composeReplyContext: seed.patch.composeReplyContext ?? null,
        },
        seed.identityId ?? null,
        message.id,
      ),
    );
  };

  useEffect(() => {
    composeBridgeRef.current = {
      getDraft: () => draftRef.current,
      getComposeSessionId,
      resetDraft,
      clearCompose,
      openNewCompose,
      seedReply,
      seedForward,
      seedNewMessage,
      restoreDraft,
      seedDraft,
      isComposeDirty,
      hasUserContent,
      hasUnsavedFiles,
      acknowledgeSavedDraft,
      getDraftIdRef: () => draftIdRef.current,
      setDraftId: (id) => {
        draftIdRef.current = id;
        dispatch({ type: "patch", patch: { draftId: id } });
      },
      setDraftSaveStatus: (status: DraftSaveStatus) => {
        dispatch({ type: "patch", patch: { draftSaveStatus: status } });
      },
    };
  });

  // Clear only on unmount: a per-render cleanup would null the bridge while child autosave effects run.
  useEffect(
    () => () => {
      composeBridgeRef.current = null;
    },
    [],
  );

  const fieldsValue = {
    composeTo: state.composeTo,
    setComposeTo: (value: string) => {
      dispatch({ type: "patch", patch: { composeTo: value } });
    },
    composeCc: state.composeCc,
    setComposeCc: (value: string) => {
      dispatch({ type: "patch", patch: { composeCc: value } });
    },
    composeBcc: state.composeBcc,
    setComposeBcc: (value: string) => {
      dispatch({ type: "patch", patch: { composeBcc: value } });
    },
    composeSubject: state.composeSubject,
    setComposeSubject: (value: string) => {
      dispatch({ type: "patch", patch: { composeSubject: value } });
    },
    composeBody: state.composeBody,
    setComposeBody: (value: string) => {
      dispatch({ type: "patch", patch: { composeBody: value } });
    },
    composeHtmlBody: state.composeHtmlBody,
    // An updater sees the latest body, so a late quoted-image load never overwrites typing that happened meanwhile.
    setComposeHtmlBody: (value: SetStateAction<string>) => {
      dispatch({ type: "updateHtmlBody", updater: typeof value === "function" ? value : () => value });
    },
    plainTextMode: state.plainTextMode,
    setPlainTextMode: (next: boolean) => {
      if (next === state.plainTextMode) return;
      if (next) {
        const plain = composeHtmlToPlainText(state.composeHtmlBody);
        plainSwitchTextRef.current = plain;
        dispatch({ type: "patch", patch: { plainTextMode: true, composeBody: plain || state.composeBody } });
        return;
      }
      // The rich body comes back as it was unless the plain text was edited, which then becomes the body.
      const edited =
        plainSwitchTextRef.current !== state.composeBody || !state.composeHtmlBody.trim();
      plainSwitchTextRef.current = null;
      const html = edited ? plainTextToComposeHtml(state.composeBody) : state.composeHtmlBody;
      dispatch({
        type: "patch",
        patch: { plainTextMode: false, composeHtmlBody: html, composeBody: htmlToPlainText(html) },
      });
    },
    composeAttachments: state.composeAttachments,
    setComposeAttachments: (value: SetStateAction<File[]>) => {
      patchAttachments(dispatch, value);
    },
    preparingFiles,
    whilePreparing,
    mailServerLimits,
    selectedIdentityId: resolvedIdentityId,
    setSelectedIdentityId: (id: string | null) => {
      dispatch({
        type: "patch",
        patch: { selectedIdentityId: id, signatureChoice: undefined },
      });
    },
    signatureChoice: state.signatureChoice,
    setSignatureChoice: (choice: string | null | undefined) => {
      dispatch({ type: "patch", patch: { signatureChoice: choice } });
    },
    scheduledSendAt: state.scheduledSendAt,
    setScheduledSendAt: (sendAt: string | null) => {
      dispatch({ type: "patch", patch: { scheduledSendAt: sendAt } });
    },
    draftSaveStatus: state.draftSaveStatus,
    setDraftSaveStatus: (status: DraftSaveStatus) => {
      dispatch({ type: "patch", patch: { draftSaveStatus: status } });
    },
    composeDraftId: state.draftId,
    clearCompose: () => {
      discardAutosavedDraft();
      clearCompose();
    },
    composeMode: state.composeMode,
    composeReplySource: state.composeReplyContext?.sourceMessage ?? null,
    composeDraftFrom: state.composeReplyContext?.draftFrom ?? null,
    composeAnswersMasked: state.composeReplyContext?.answersMasked ?? false,
    quotedAttachments: state.quotedAttachments,
    openNewCompose,
  };

  const chromeValue = {
    composeSessionId: state.composeSessionId,
    requestComposeClose,
    isComposeOpen: state.isComposeOpen,
    setIsComposeOpen: (open: boolean) => {
      dispatch({ type: "patch", patch: { isComposeOpen: open } });
    },
    isFullCompose: state.isFullCompose,
    setIsFullCompose: (open: boolean) => {
      dispatch({ type: "patch", patch: { isFullCompose: open } });
    },
    isComposeMinimized: state.isComposeMinimized,
    setIsComposeMinimized: (minimized: boolean) => {
      dispatch({ type: "patch", patch: { isComposeMinimized: minimized } });
    },
    dismissCompose,
  };

  return {
    fieldsValue,
    chromeValue,
  };
}
