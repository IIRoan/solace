import { useEffect, useEffectEvent, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { invitationByExternalIdQueryKey } from "@workspace/calendar-core";
import { loadMailInvitationEvent, type MailInvitationEvent } from "./mail-invitation-response";

type InvitationApi = Parameters<typeof loadMailInvitationEvent>[0];

interface OpenMessage {
  messageId?: string;
  uid: string;
  method?: string | null;
  icsContent?: string | null;
  pending?: ReturnType<InvitationApi["importInvitationIcs"]>;
  completed?: boolean;
}

export function useMailInvitationEvent(api: InvitationApi, {
  enabled, unwanted, messageId, uid, method, icsContent: carried, declined, notLoadedError: notLoaded, lookupError, onResult,
}: {
  enabled: boolean;
  /** Opening spam changes no calendar; answering its invitation still does. */
  unwanted: boolean;
  messageId?: string;
  uid: string | null;
  method?: string | null;
  icsContent?: string | null;
  declined: boolean;
  notLoadedError: string | null;
  lookupError: string;
  onResult: (uid: string, result: MailInvitationEvent, failed: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const icsContent = unwanted ? null : carried;
  const notLoadedError = unwanted ? null : notLoaded;
  const { data: existing, isFetching } = useQuery({
    queryKey: invitationByExternalIdQueryKey(uid || "disabled"),
    queryFn: () => uid ? api.getInvitationByExternalId(uid, { syncRemote: false }) : null,
    enabled: Boolean(enabled && uid),
  });
  const report = useEffectEvent(onResult);
  const opened = useRef<OpenMessage | null>(null);
  useEffect(() => {
    if (!uid) {
      opened.current = null;
      return;
    }
    // A refetch or Strict Mode replay can interrupt an import while the same message stays open.
    const last = opened.current;
    if (!last || last.uid !== uid || last.messageId !== messageId || last.method !== method || last.icsContent !== icsContent) {
      opened.current = { uid, messageId, method, icsContent };
    }
    const message = opened.current;
    if (!message || !enabled || isFetching) return;
    const importing = method === "CANCEL" || (!existing && !declined);
    if (importing && message.completed) return;

    let cancelled = false;
    void loadMailInvitationEvent({
      importInvitationIcs: (ics) => message.pending ??= api.importInvitationIcs(ics),
      getInvitationByExternalId: (id, options) => api.getInvitationByExternalId(id, options),
      sealImportedInvitationIfNeeded: (event) => api.sealImportedInvitationIfNeeded(event),
    }, queryClient, {
      inviteUid: uid,
      method,
      icsContent,
      existing: existing ?? null,
      declined,
      notLoadedError,
      isCancelled: () => cancelled,
    }).then((result) => {
      if (!result || cancelled) return;
      if (importing) message.completed = true;
      report(uid, result, false);
    }).catch((error: unknown) => {
      if (!cancelled) report(uid, { event: null, error: error instanceof Error ? error.message : lookupError }, true);
    });
    return () => {
      cancelled = true;
    };
  }, [api, queryClient, enabled, messageId, uid, method, icsContent, existing, declined, isFetching, notLoadedError, lookupError]);
}
