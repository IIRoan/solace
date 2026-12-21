import { useState } from "react";
import { resolveMailRendersDark, type EmailAppearance } from "@workspace/calendar-core";
import type { MailReaderAnalysis } from "@workspace/mail-reader/protocol";

/** Per-message appearance flip and the reader's analysis; the flip is never written back to the saved setting. */
export function useMailReaderAppearance(messageId: string, appIsDark: boolean, emailAppearance: EmailAppearance) {
  const [flippedMessageId, setFlippedMessageId] = useState<string | null>(null);
  const [readerAnalysis, setReaderAnalysis] = useState<{ messageId: string; analysis: MailReaderAnalysis } | null>(null);
  const flipped = flippedMessageId === messageId;
  const analysis = readerAnalysis?.messageId === messageId ? readerAnalysis.analysis : null;
  const renderedDark =
    analysis?.renderedDark ?? resolveMailRendersDark({ appIsDark, emailAppearance, designed: false, flipped });
  return {
    flipped,
    analysis,
    onAnalysis: (next: MailReaderAnalysis) => setReaderAnalysis({ messageId, analysis: next }),
    renderedDark,
    toggle: () => setFlippedMessageId(flipped ? null : messageId),
  };
}
