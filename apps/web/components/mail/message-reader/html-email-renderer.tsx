import { useEffect, useRef, useState } from "react";
import {
  buildReaderFrameDocument,
  connectMailReaderFrame,
  type MailReaderFrameControls,
  type PreparedMailReader,
} from "@workspace/mail-reader";
import { usePrefersReducedMotion } from "@workspace/ui/hooks";
import { cn } from "@workspace/ui/lib/utils";
import { fadeInMailReaderContent } from "@/components/mail/mail-app/mail-reader-transition";
import { READER_PAGE_PADDING } from "./constants";

const FRAME_STYLE = { canvas: "transparent", padding: READER_PAGE_PADDING, fontSize: 16 };

export function HtmlEmailRenderer({
  prepared,
  quotesShown,
  onClick,
}: {
  prepared: PreparedMailReader;
  quotesShown: boolean;
  /** Hears clicks in the frame; a browser that keeps them from the page follows the link instead. */
  onClick: (event: MouseEvent) => void;
}) {
  const [hasLoaded, setHasLoaded] = useState(false);
  const [height, setHeight] = useState<number | null>(null);
  const controlsRef = useRef<MailReaderFrameControls | null>(null);
  const prefersReducedMotion = usePrefersReducedMotion();
  // Quotes start hidden and are toggled inside the frame, so showing them never reloads the mail.
  const srcDoc = buildReaderFrameDocument({
    html: prepared.html,
    renderedDark: prepared.analysis.renderedDark,
    blockRemoteImages: prepared.blockRemoteImages,
    quotesShown: false,
    style: FRAME_STYLE,
  });

  useEffect(() => {
    controlsRef.current?.setQuotesShown(quotesShown);
  }, [quotesShown]);

  useEffect(() => () => controlsRef.current?.dispose(), []);

  // The frame paints nothing until its document loads, so it stays hidden over the page and fades in once.
  return (
    // Same-origin only so the page can wire and size the mail; without allow-scripts nothing in the frame can run.
    <iframe
      srcDoc={srcDoc}
      title="Email body"
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      onLoad={(event) => {
        const frame = event.currentTarget;
        controlsRef.current?.dispose();
        controlsRef.current = connectMailReaderFrame(frame, { onHeight: setHeight });
        controlsRef.current?.setQuotesShown(quotesShown);
        frame.contentDocument?.addEventListener("click", onClick);
        if (hasLoaded) return;
        setHasLoaded(true);
        fadeInMailReaderContent(frame, prefersReducedMotion);
      }}
      style={height === null ? undefined : { height }}
      className={cn("block w-full border-0", height === null && "h-40", !hasLoaded && "opacity-0")}
    />
  );
}
