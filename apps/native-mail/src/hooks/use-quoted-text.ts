import { useState } from "react";
import { splitHtmlQuote, splitPlaintextQuote } from "@workspace/calendar-core";

/** The body to show: the reply itself until the reader asks for the mail it quotes. */
export function useQuotedText(messageId: string, html: string | null | undefined, text: string | null | undefined) {
  const [shownFor, setShownFor] = useState<string | null>(null);
  const shown = shownFor === messageId;
  const htmlSplit = html ? splitHtmlQuote(html) : null;
  const textSplit = text ? splitPlaintextQuote(text) : null;

  return {
    html: shown ? html : htmlSplit?.html,
    text: shown ? text : textSplit?.body,
    hasQuote: htmlSplit ? htmlSplit.hasQuote : Boolean(textSplit?.quote),
    shown,
    toggle: () => setShownFor(shown ? null : messageId),
  };
}
