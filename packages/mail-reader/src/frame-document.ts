import type { MailReaderFrameStyle } from "./protocol";

export const QUOTES_ATTRIBUTE = "data-solace-quotes";
export const PAGE_ATTRIBUTE = "data-solace-page";

/** Remote images are allowed only once the user opted in for this message or sender. */
export function buildReaderContentSecurityPolicy(allowRemoteImages: boolean): string {
  return [
    "default-src 'none'",
    "script-src 'none'",
    `img-src ${allowRemoteImages ? "data: blob: https: http:" : "data: blob:"}`,
    "style-src 'unsafe-inline'",
    "font-src data:",
    "connect-src 'none'",
    "media-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
}

/** The script-less document both apps load into the sandboxed frame; the reader's styles come last so mail cannot undo them. */
export function buildReaderFrameDocument(options: {
  html: string;
  renderedDark: boolean;
  blockRemoteImages: boolean;
  quotesShown: boolean;
  style: MailReaderFrameStyle;
  /** Names the render on native, so a late load of an earlier document is ignored. */
  page?: string;
}): string {
  const { html, renderedDark, blockRemoteImages, quotesShown, style, page } = options;
  const pageAttribute = page ? ` ${PAGE_ATTRIBUTE}="${page.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")}"` : "";
  const scheme = renderedDark ? "dark" : "light";
  const text = renderedDark ? "#e0e0e0" : "#111111";
  const link = renderedDark ? "#8ab4f8" : "#2563eb";
  const quoteBorder = renderedDark ? "#444444" : "#d4d4d4";
  const quoteText = renderedDark ? "#9aa0a6" : "#666666";
  // The host supplies a hex theme token or a transparent canvas and one or two pixel insets.
  // Emit only those values into the two style elements.
  const canvas = /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(style.canvas) ? style.canvas : "transparent";
  const padding = /^\d{1,3}px(?: \d{1,3}px)?$/.test(style.padding) ? style.padding : "0";
  const pixels = Number(style.fontSize);
  const fontSize = Number.isFinite(pixels) && pixels > 0 ? pixels : 16;
  const base = `*{box-sizing:border-box}html,body{margin:0;padding:0}body{background:${canvas};font-family:system-ui,-apple-system,"Helvetica Neue",sans-serif;font-size:${fontSize}px;line-height:1.6;color:${text};overflow-wrap:break-word;-webkit-text-size-adjust:100%}img{max-width:100%;height:auto}table{max-width:100%;table-layout:auto}td,th{overflow-wrap:break-word;word-break:normal}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-width:100%}ul,ol{margin:0 0 1em;padding-left:1.5em}li{margin:0.25em 0}li>p{margin:0}blockquote{margin:0 0 1em;padding-left:12px;border-left:3px solid ${quoteBorder};color:${quoteText}}a{color:${link};text-decoration:underline}p{margin:0 0 1em}p:last-child{margin:0}`;
  const reader = `html:root{color-scheme:${scheme}!important;height:auto!important;min-height:0!important;overflow:auto hidden!important}html body{height:auto!important;min-height:0!important;max-width:none!important;margin:0!important;padding:${padding}!important;overflow:visible!important}[data-solace-mail]{display:flow-root!important;margin:0!important;max-width:none!important}html[${QUOTES_ATTRIBUTE}="hidden"] [data-solace-quote]{display:none!important}`;
  return `<!DOCTYPE html><html ${QUOTES_ATTRIBUTE}="${quotesShown ? "shown" : "hidden"}"${pageAttribute}><head><meta charset="utf-8"><meta name="color-scheme" content="${scheme}"><meta http-equiv="Content-Security-Policy" content="${buildReaderContentSecurityPolicy(!blockRemoteImages)}"><meta name="referrer" content="no-referrer"><base target="_blank"><style>${base}</style></head><body>${html}<style>${reader}</style></body></html>`;
}
