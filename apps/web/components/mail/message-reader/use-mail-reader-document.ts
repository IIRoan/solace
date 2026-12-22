import { nativeDarkTheme } from "@workspace/design-tokens";
import { prepareMailReader, type MailReaderInput } from "@workspace/mail-reader";
import { useMailLinkRewriter } from "./use-mail-link-rewriter";

/** Runs the shared reader pipeline for the open message, handing its links to the `/mail/link` check. */
export function useMailReaderDocument(input: Omit<MailReaderInput, "darkCanvas">, confirmExternalLinks: boolean) {
  const rewriteLink = useMailLinkRewriter(input.html, confirmExternalLinks);
  return prepareMailReader({ ...input, darkCanvas: nativeDarkTheme.colors.popover, rewriteLink });
}
