import { useEffect, useEffectEvent, type Dispatch } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import type { ComposeFormAction } from "@/lib/mail/compose-form";
import { attachForwardedFiles, listForwardedFiles } from "@/lib/mail/forwarded-files";
import type { MailDecryptResult } from "@/lib/mail/mail-crypto";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import type { JmapEmailMessage } from "@/lib/mail/types";

type ForwardedFilesInput = {
  /** A new forward whose compose settings are loaded; one that was brought back holds its files already. */
  forwards: boolean;
  runtime: MailRuntime | undefined;
  sourceMessage: JmapEmailMessage | null;
  stripImageMetadata: boolean;
  /** Send waits for what is read through this. */
  trackRead: (read: Promise<void>, failureMessage: string) => void;
  dispatch: Dispatch<ComposeFormAction>;
  setError: (message: string | null) => void;
};

/** Brings a forwarded mail's files along once, as soon as the mail is there. */
export function useForwardedFiles({
  forwards,
  runtime,
  sourceMessage,
  stripImageMetadata,
  trackRead,
  dispatch,
  setError,
}: ForwardedFilesInput) {
  const queryClient = useQueryClient();
  const start = useEffectEvent((signal: AbortSignal) => {
    if (!runtime || !sourceMessage) return;
    const decrypted = queryClient.getQueryData<MailDecryptResult>(QUERY_KEYS.mailDecrypted(sourceMessage.id));
    const read = listForwardedFiles(runtime, sourceMessage, decrypted).then((files) =>
      attachForwardedFiles(files, {
        runtime,
        messageId: sourceMessage.id,
        maxBytes: runtime.mailServerPolicy.limits.maxOutgoingAttachmentBytes,
        reportStripNotice: stripImageMetadata ? setError : null,
        signal,
        onAttach: (attachment) => dispatch({ type: "attach", attachment }),
        onError: setError,
      }),
    );
    trackRead(read, "Could not attach the original's files.");
  });
  const ready = Boolean(forwards && runtime && sourceMessage);
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    start(controller.signal);
    return () => controller.abort();
  }, [ready]);
}
