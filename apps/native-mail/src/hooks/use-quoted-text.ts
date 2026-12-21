import { useState } from "react";
import { splitPlaintextQuote } from "@workspace/calendar-core";

/** Whether the reader shows the mail a reply quotes; HTML quotes are found and toggled inside the reader frame. */
export function useQuotedText(
  messageId: string,
  html: string | null | undefined,
  text: string | null | undefined,
  htmlHasQuote: boolean,
) {
  const [shownFor, setShownFor] = useState<string | null>(null);
  const shown = shownFor === messageId;
  const textSplit = text ? splitPlaintextQuote(text) : null;

  return {
    html: html || null,
    text: shown ? text : textSplit?.body,
    hasQuote: html ? htmlHasQuote : Boolean(textSplit?.quote),
    shown,
    toggle: () => setShownFor(shown ? null : messageId),
  };
}
