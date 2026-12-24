import { useQueryClient } from "@tanstack/react-query";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import type { MailDecryptResult } from "@/lib/mail/mail-crypto";
import { useEffect, useEffectEvent, useReducer } from "react";
import type { MailQuoteSource } from "@workspace/calendar-core";
import { getMailDraftSizeError } from "@workspace/calendar-core/mail-mime-limits";
import { classifyMessageEncryption, extractMessageBodies } from "@/lib/mail/message-security";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import { useUserTimeFormat } from "@workspace/native-core/hooks/use-user-time-format";
import { useUserTimezone } from "@workspace/native-core/hooks/use-user-timezone";
import {
  composeFormReducer,
  INITIAL_COMPOSE_FORM,
  type ComposeFields,
} from "@/lib/mail/compose-form";
import {
  composeReplyContext,
  decryptDraftFields,
  decryptQuoteSource,
  planComposeSeed,
  type ComposeSeedInput,
} from "@/lib/mail/compose-seed";

type ComposeFormInput = Omit<ComposeSeedInput, "dateOptions"> & {
  onClose: () => void;
};

export function useComposeForm({ onClose, ...seedInput }: ComposeFormInput) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const timezone = useUserTimezone();
  const timeFormat = useUserTimeFormat();
  // Files that were brought back are there before the text is, so closing meanwhile asks before it deletes them.
  const [form, dispatch] = useReducer(composeFormReducer, { ...INITIAL_COMPOSE_FORM, attachments: seedInput.params.restore?.attachments ?? [] });
  const { runtime, sourceMessage } = seedInput;
  const draftSizeError = sourceMessage && seedInput.params.mode === "draft" && classifyMessageEncryption(sourceMessage) === "plain"
    ? getMailDraftSizeError(extractMessageBodies(sourceMessage))
    : null;

  useEffect(() => {
    if (!draftSizeError) return;
    toast(draftSizeError, "error");
    onClose();
  }, [draftSizeError, onClose, toast]);

  // Seeded during render once the source message and settings are in, so the form never paints empty first.
  const seedPlan =
    form.seed || form.decrypting || draftSizeError
      ? null
      : planComposeSeed({ ...seedInput, dateOptions: { timeFormat, timezone } });
  if (seedPlan) dispatch({ type: "seed", plan: seedPlan, replyContext: composeReplyContext(seedInput.params, sourceMessage) });

  const finishDraftDecrypt = useEffectEvent(
    (fields: ComposeFields, decryptError: string | null) => {
      dispatch({ type: "decrypted", fields: decryptError ? null : fields });
      // An editor without the body would autosave over the encrypted draft, so it closes and leaves it intact.
      if (decryptError) {
        toast(decryptError, "error");
        onClose();
      }
    },
  );

  // A reply or forward whose source can't be decrypted still opens, with an empty quote instead of ciphertext.
  const finishSourceDecrypt = useEffectEvent((sourceContent: MailQuoteSource) => {
    const plan = planComposeSeed({
      ...seedInput,
      sourceContent,
      dateOptions: { timeFormat, timezone },
    });
    dispatch({ type: "decrypted", fields: plan?.kind === "fields" ? plan.fields : null });
  });

  const isDraft = seedInput.params.mode === "draft";
  const { plainTextMode } = seedInput;
  useEffect(() => {
    if (!form.decrypting || !runtime || !sourceMessage) return;
    let cancelled = false;
    if (isDraft) {
      void decryptDraftFields(runtime, sourceMessage, plainTextMode)
        .then(({ fields, error: decryptError }) => {
          if (!cancelled) finishDraftDecrypt(fields, decryptError);
        })
        .catch(() => undefined);
    } else {
      const cached = queryClient.getQueryData<MailDecryptResult>(QUERY_KEYS.mailDecrypted(sourceMessage.id));
      void decryptQuoteSource(runtime, sourceMessage, cached)
        .catch(() => ({ text: "", html: null }))
        .then((content) => {
          if (!cancelled) finishSourceDecrypt(content);
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [form.decrypting, isDraft, plainTextMode, queryClient, runtime, sourceMessage]);

  return [form, dispatch] as const;
}
