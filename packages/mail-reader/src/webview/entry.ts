import { buildReaderFrameDocument, PAGE_ATTRIBUTE } from "../frame-document";
import { prepareMailReader } from "../prepare";
import type { MailReaderMessage, MailReaderRenderPayload } from "../protocol";
import { connectMailReaderFrame, type MailReaderFrameControls } from "../runtime";

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage: (data: string) => void };
    __solaceMailReader?: {
      boot: (page: string) => void;
      render: (payload: MailReaderRenderPayload) => void;
      setQuotesShown: (page: string, shown: boolean) => void;
    };
  }
}

function post(message: MailReaderMessage): void {
  window.ReactNativeWebView?.postMessage(JSON.stringify(message));
}

/** Android's WebView can keep an empty accessibility tree for good when a screen reader looks into the frame while it loads, so the frame is shown to one this long after. */
const REVEAL_AFTER_MS = 300;

type Rendered = { page: string; controls: MailReaderFrameControls | null; quotesShown: boolean };

let current: Rendered | null = null;

function render(payload: MailReaderRenderPayload): void {
  const frame = document.querySelector("iframe");
  if (!frame || current?.page === payload.page) return;
  current?.controls?.dispose();
  const entry: Rendered = { page: payload.page, controls: null, quotesShown: payload.quotesShown };
  current = entry;
  const { page } = payload;
  const prepared = prepareMailReader(payload.input);
  post({ page, type: "analysis", analysis: prepared.analysis });
  const { hiddenUntilLoaded } = frame.dataset;
  if (hiddenUntilLoaded) frame.setAttribute("aria-hidden", "true");
  frame.onload = () => {
    if (current !== entry || frame.contentDocument?.documentElement.getAttribute(PAGE_ATTRIBUTE) !== page) return;
    entry.controls = connectMailReaderFrame(frame, {
      minZoom: 0,
      onHeight: (height) => post({ page, type: "height", height }),
      onLink: (link) => post({ page, type: "link", ...link }),
    });
    entry.controls?.setQuotesShown(entry.quotesShown);
    post({ page, type: "ready" });
    if (!hiddenUntilLoaded) return;
    setTimeout(() => {
      if (current === entry) frame.removeAttribute("aria-hidden");
    }, REVEAL_AFTER_MS);
  };
  const { renderedDark } = prepared.analysis;
  frame.srcdoc = buildReaderFrameDocument({
    html: prepared.html,
    renderedDark,
    blockRemoteImages: prepared.blockRemoteImages,
    quotesShown: payload.quotesShown,
    page,
    style: payload.input.appIsDark && !renderedDark && payload.lightFrame ? payload.lightFrame : payload.frame,
  });
}

window.__solaceMailReader = {
  boot: (page) => post({ page, type: "boot" }),
  render,
  setQuotesShown: (page, shown) => {
    if (current?.page !== page) return;
    current.quotesShown = shown;
    current.controls?.setQuotesShown(shown);
  },
};
