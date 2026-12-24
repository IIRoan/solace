import { nativeDarkTheme } from "@workspace/design-tokens";
import { prepareMailReader, type MailReaderInput } from "@workspace/mail-reader";
import { useMailLinkRewriter } from "./use-mail-link-rewriter";

/** Runs the shared reader pipeline for the open message, handing its links to the `/mail/link` check. */
export function useMailReaderDocument(
  // Taken apart so the result is kept while these values stay the same; a caller's object is new on every render.
  { html, appIsDark, emailAppearance, flipped, blockRemoteImages, blockTrackingPixels }: Omit<MailReaderInput, "darkCanvas">,
  confirmExternalLinks: boolean,
) {
  const rewriteLink = useMailLinkRewriter(html, confirmExternalLinks);
  return prepareMailReader({
    html,
    appIsDark,
    emailAppearance,
    flipped,
    blockRemoteImages,
    blockTrackingPixels,
    darkCanvas: nativeDarkTheme.colors.popover,
    rewriteLink,
  });
}
