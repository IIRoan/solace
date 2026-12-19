import { useEffect, useEffectEvent, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  resolveOutgoingComposeBodies,
  sealMailForSelf,
  splitRecipientList,
} from "@workspace/calendar-core";
import { sanitizeContext } from "@workspace/calendar-core/report-redaction";
import { createLogger } from "@workspace/logger";
import { getPrimaryMailboxId } from "@/lib/mail/mail-helpers";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import { createMailSealer } from "@/lib/mail/outgoing-message-crypto";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";

const log = createLogger("native-compose-draft-autosave");
const AUTOSAVE_DEBOUNCE_MS = 2000;

export type DraftSaveStatus = "idle" | "saving" | "saved" | "error";

export type DraftSaveResult =
  | { status: "saved"; draftId: string }
  | { status: "empty" }
  | { status: "failed" };

type ComposeDraftAutosaveInput = {
  runtime: MailRuntime | undefined;
  enabled: boolean;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  body: string;
  /** The rich body; empty while composing plain text. */
  htmlBody: string;
  identityId: string | null;
  draftId: string | null;
  setDraftId: (id: string | null) => void;
  setDraftSaveStatus: (status: DraftSaveStatus) => void;
};

/** Whether the fields hold anything a draft can store, text or an inserted photo; drafts never keep attachments. */
export function hasDraftContent(
  fields: Pick<ComposeDraftAutosaveInput, "to" | "cc" | "bcc" | "subject" | "body"> & { htmlBody?: string },
): boolean {
  return (
    [fields.to, fields.cc, fields.bcc].some(
      (raw) => splitRecipientList(raw).length > 0,
    ) ||
    Boolean(fields.subject.trim()) ||
    Boolean(fields.body.trim()) ||
    // An inserted photo is content even in a body without text.
    /<img\b/i.test(fields.htmlBody ?? "")
  );
}

export function useComposeDraftAutosave(input: ComposeDraftAutosaveInput) {
  const inflightSaveRef = useRef<Promise<DraftSaveResult> | null>(null);
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSavedDataRef = useRef<string>("");
  const lastSavedDraftIdRef = useRef<string | null>(null);
  const savedDraftsMailboxIdRef = useRef<string | null>(null);
  const queryClient = useQueryClient();
  const draftHasContent = hasDraftContent(input);

  const saveDraftOnce = async (): Promise<DraftSaveResult> => {
    if (!draftHasContent) return { status: "empty" };
    if (!input.runtime) return { status: "failed" };

    const toAddresses = splitRecipientList(input.to);
    const ccAddresses = splitRecipientList(input.cc);
    const bccAddresses = splitRecipientList(input.bcc);
    const bodies = resolveOutgoingComposeBodies({ body: input.body, htmlBody: input.htmlBody });
    // A save queued behind an autosave runs with its render's draftId, which that autosave already replaced.
    const previousDraftId = lastSavedDraftIdRef.current ?? input.draftId;

    const payloadKey = JSON.stringify({
      to: toAddresses,
      cc: ccAddresses,
      bcc: bccAddresses,
      subject: input.subject,
      body: bodies.textBody,
      html: bodies.htmlBody ?? null,
      identityId: input.identityId,
    });

    if (previousDraftId && payloadKey === lastSavedDataRef.current) {
      return { status: "saved", draftId: previousDraftId };
    }

    const draftsMailboxId = getPrimaryMailboxId(
      input.runtime.mailboxes,
      "drafts",
    );
    if (!draftsMailboxId) return { status: "failed" };

    const identity =
      input.runtime.identities.find((entry) => entry.id === input.identityId) ??
      input.runtime.identities[0];
    const fromEmail =
      identity?.email ?? input.runtime.identities[0]?.email ?? "";
    const fromName = identity?.name ?? null;

    input.setDraftSaveStatus("saving");

    const { runtime } = input;
    const persistDraft = async (): Promise<DraftSaveResult> => {
      const ciphertext = await sealMailForSelf(
        { text: bodies.textBody, html: bodies.htmlBody },
        await createMailSealer(runtime),
      );
      const savedDraftId = await runtime.client.saveDraft(
        runtime.session,
        {
          draftsMailboxId,
          fromEmail,
          fromName,
          to: toAddresses,
          cc: ccAddresses.length ? ccAddresses : undefined,
          bcc: bccAddresses.length ? bccAddresses : undefined,
          subject: input.subject.trim() || "(No subject)",
          ciphertext,
          previousDraftId: previousDraftId ?? undefined,
        },
      );

      lastSavedDraftIdRef.current = savedDraftId;
      input.setDraftId(savedDraftId);
      lastSavedDataRef.current = payloadKey;
      savedDraftsMailboxIdRef.current = draftsMailboxId;
      input.setDraftSaveStatus("saved");
      setTimeout(() => input.setDraftSaveStatus("idle"), 2000);
      return { status: "saved", draftId: savedDraftId };
    };
    return persistDraft().catch((error: unknown): DraftSaveResult => {
      log.error("Failed to auto-save draft", sanitizeContext({ error }));
      input.setDraftSaveStatus("error");
      setTimeout(() => input.setDraftSaveStatus("idle"), 3000);
      return { status: "failed" };
    });
  };

  const saveDraft = (): Promise<DraftSaveResult> => {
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

  /** Drops a pending autosave and waits for one in flight, so a send replaces the draft that is actually stored. */
  const settleDraftSave = async (): Promise<string | null> => {
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = null;
    }
    await inflightSaveRef.current;
    return lastSavedDraftIdRef.current ?? input.draftId;
  };

  const autosave = useEffectEvent(() => {
    void saveDraft().catch((error) =>
      log.error("Draft autosave failed unexpectedly", sanitizeContext({ error })),
    );
  });

  useEffect(() => {
    if (!input.enabled || !input.runtime) {
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
        saveTimeoutRef.current = null;
      }
      return;
    }

    if (!draftHasContent) return;

    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
    }
    saveTimeoutRef.current = setTimeout(() => {
      saveTimeoutRef.current = null;
      autosave();
    }, AUTOSAVE_DEBOUNCE_MS);

    return () => {
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
      }
    };
  }, [
    draftHasContent,
    input.bcc,
    input.body,
    input.cc,
    input.enabled,
    input.htmlBody,
    input.identityId,
    input.runtime,
    input.subject,
    input.to,
  ]);

  // Each save replaces the draft id, so refresh the Drafts list once compose unmounts to reopen the latest copy.
  useEffect(
    () => () => {
      const refreshDrafts = () => {
        const draftsMailboxId = savedDraftsMailboxIdRef.current;
        if (!draftsMailboxId) return;
        void queryClient.invalidateQueries({
          queryKey: QUERY_KEYS.mailMessages(draftsMailboxId),
        });
      };
      const inflight = inflightSaveRef.current;
      // The save promise never rejects, so either settle path refreshes the Drafts list the same way.
      if (inflight) void inflight.then(refreshDrafts, refreshDrafts);
      else refreshDrafts();
    },
    [queryClient],
  );

  return { saveDraft, settleDraftSave, inflightSaveRef };
}
