import type { EmailAppearance } from "@workspace/calendar-core/mail-display-settings";
import * as z from "@workspace/calendar-core/zod";

/** What the reader pipeline learned about one message, before any remote content loads. */
export type MailReaderAnalysis = {
  hasRemoteContent: boolean;
  trackers: { count: number; hosts: string[] };
  hasQuote: boolean;
  designed: boolean;
  renderedDark: boolean;
};

export type MailReaderInput = {
  html: string;
  appIsDark: boolean;
  emailAppearance: EmailAppearance;
  /** The reader's per-message dark/original toggle. */
  flipped: boolean;
  blockRemoteImages: boolean;
  blockTrackingPixels: boolean;
  /** Dark surface the mail's light colors are translated onto. */
  darkCanvas: string;
};

export type MailReaderFrameStyle = {
  /** Page background behind the mail; transparent lets the host's surface show. */
  canvas: string;
  padding: string;
  fontSize: number;
};

export type MailReaderRenderPayload = {
  page: string;
  input: MailReaderInput;
  frame: MailReaderFrameStyle;
  /** Used instead of `frame` when the mail keeps its light look in a dark app. */
  lightFrame?: MailReaderFrameStyle;
  quotesShown: boolean;
};

const pageSchema = z.string().min(1).max(200);

const analysisSchema = z.strictObject({
  hasRemoteContent: z.boolean(),
  trackers: z.strictObject({
    count: z.number().int().min(0).max(100_000),
    hosts: z.array(z.string().max(253)).max(1_000),
  }),
  hasQuote: z.boolean(),
  designed: z.boolean(),
  renderedDark: z.boolean(),
});

const messageSchema = z.discriminatedUnion("type", [
  z.strictObject({ page: pageSchema, type: z.literal("boot") }),
  z.strictObject({ page: pageSchema, type: z.literal("ready") }),
  z.strictObject({ page: pageSchema, type: z.literal("height"), height: z.number().int().min(0).max(1_000_000) }),
  z.strictObject({
    page: pageSchema,
    type: z.literal("link"),
    href: z.string().max(16_384),
    text: z.string().max(512),
  }),
  z.strictObject({ page: pageSchema, type: z.literal("analysis"), analysis: analysisSchema }),
]);

export type MailReaderMessage = z.infer<typeof messageSchema>;

/** WebView messages are untrusted input: anything that does not parse is dropped. */
export function parseMailReaderMessage(data: string): MailReaderMessage | null {
  try {
    const parsed = messageSchema.safeParse(JSON.parse(data));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The shell's policy is inherited by the mail frame, which narrows images further with its own policy. */
const SHELL_CSP = [
  "default-src 'none'",
  "script-src 'none'",
  "img-src data: blob: https: http:",
  "style-src 'unsafe-inline'",
  "font-src data:",
  "connect-src 'none'",
  "media-src 'none'",
  "object-src 'none'",
  "frame-src 'self' about:",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

/** Native host page: the reader script is injected by the WebView and renders the mail into the script-less frame; Android needs `hiddenUntilLoaded`, see the reader script. */
export function buildMailReaderShellDocument({ hiddenUntilLoaded = false } = {}): string {
  const hidden = hiddenUntilLoaded ? ' aria-hidden="true" data-hidden-until-loaded="true"' : "";
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no"><meta http-equiv="Content-Security-Policy" content="${SHELL_CSP}"><meta name="referrer" content="no-referrer"><style>html,body{margin:0;padding:0;background:transparent;overflow:hidden}</style></head><body style="height:100dvh"><iframe${hidden} sandbox="allow-same-origin" title="Email body" style="display:block;width:100%;height:100%;border:0"></iframe></body></html>`;
}

export function mailReaderRenderScript(payload: MailReaderRenderPayload): string {
  return `window.__solaceMailReader&&window.__solaceMailReader.render(${JSON.stringify(payload)});true;`;
}

export function mailReaderQuotesScript(page: string, shown: boolean): string {
  return `window.__solaceMailReader&&window.__solaceMailReader.setQuotesShown(${JSON.stringify(page)},${shown});true;`;
}

export function mailReaderBootScript(page: string): string {
  return `window.__solaceMailReader&&window.__solaceMailReader.boot(${JSON.stringify(page)});true;`;
}
