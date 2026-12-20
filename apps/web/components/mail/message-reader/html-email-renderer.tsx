import { useEffect, useRef, useState } from "react";
import {
  buildEmailHtmlDocument,
  processEmailHtml,
} from "@workspace/calendar-core/mail-html";
import { nativeDarkTheme } from "@workspace/design-tokens";
import { usePrefersReducedMotion } from "@workspace/ui/hooks";
import { cn } from "@workspace/ui/lib/utils";
import { fadeInMailReaderContent } from "@/components/mail/mail-app/mail-reader-transition";
import { READER_PAGE_PADDING } from "./constants";
import { useMailLinkRewriter } from "./use-mail-link-rewriter";

/** The mail's own height plus a sideways scrollbar, which takes its room from the frame. */
function frameContentHeight(frame: HTMLIFrameElement): number | null {
  const root = frame.contentDocument?.documentElement;
  const body = frame.contentDocument?.body;
  const view = frame.contentWindow;
  if (!root || !body || !view) return null;
  const content = Math.max(root.getBoundingClientRect().height, body.scrollHeight);
  return Math.ceil(content) + Math.max(0, view.innerHeight - root.clientHeight);
}

export function HtmlEmailRenderer({
  html,
  blockRemoteImages,
  blockTrackingPixels,
  confirmExternalLinks,
  isDark,
}: {
  html: string;
  blockRemoteImages: boolean;
  blockTrackingPixels: boolean;
  confirmExternalLinks: boolean;
  isDark: boolean;
}) {
  const [hasLoaded, setHasLoaded] = useState(false);
  const [height, setHeight] = useState<number | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const prefersReducedMotion = usePrefersReducedMotion();
  const rewriteLink = useMailLinkRewriter(html, confirmExternalLinks);
  const srcDoc = buildEmailHtmlDocument({
    processedHtml: processEmailHtml({
      html,
      isDark,
      blockTrackingPixels,
      blockRemoteImages,
      canvasColor: nativeDarkTheme.colors.popover,
      flattenFrame: true,
      rewriteLink,
    }),
    blockRemoteImages,
    isDark,
    canvasColor: "transparent",
    padding: READER_PAGE_PADDING,
    fontSize: 16,
  });

  useEffect(() => () => observerRef.current?.disconnect(), []);

  const followContentHeight = (frame: HTMLIFrameElement) => {
    const measure = () => setHeight(frameContentHeight(frame));
    observerRef.current?.disconnect();
    measure();
    const root = frame.contentDocument?.documentElement;
    if (!root) return;
    observerRef.current = new ResizeObserver(measure);
    observerRef.current.observe(root);
  };

  // The frame paints nothing until its document loads, so it stays hidden over the page and fades in once.
  return (
    // Same-origin only so the page can be as tall as the mail; without allow-scripts nothing in the frame can run.
    <iframe
      srcDoc={srcDoc}
      title="Email body"
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      onLoad={(event) => {
        followContentHeight(event.currentTarget);
        if (hasLoaded) return;
        setHasLoaded(true);
        fadeInMailReaderContent(event.currentTarget, prefersReducedMotion);
      }}
      style={height === null ? undefined : { height }}
      className={cn("block w-full border-0", height === null && "h-40", !hasLoaded && "opacity-0")}
    />
  );
}
