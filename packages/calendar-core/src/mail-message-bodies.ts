import {
  hasMailKeyFileHint,
  isArmoredPgpText,
  PGP_PUBLIC_KEY_BEGIN,
  isCompleteArmoredPgpMessage,
} from "./mail-pgp-layers";
import { htmlPartToText, plainPartToHtml } from "./mail-body-parts";
import { mailFileName } from "./mail-file-name";
import { embedCidPictures, normalizeContentId, readCidNames, type PictureFile } from "./mail-inline-pictures";
import type {
  JmapAttachment,
  JmapBodyPartRef,
  JmapBodyStructure,
  JmapBodyValue,
  JmapMessageBody,
  JmapEmailMessage,
} from "./mail-jmap-types";
import type { MessageEncryptionState } from "./mail-types";
import { stripHtmlTags } from "./html-text";
import { MAX_MAIL_DISPLAY_HTML_CHARACTERS } from "./mail-mime-limits";

type BodyPart = { html: boolean; value: string; isTruncated: boolean };

/** The readable parts of one JMAP body list; either list may hold plain, HTML and media parts (RFC 8621 section 4.1.4). */
function readBodyParts(
  parts: JmapBodyPartRef[] | undefined,
  listType: string,
  bodyValues: Record<string, JmapBodyValue> | undefined,
): BodyPart[] {
  return (parts ?? []).flatMap((part) => {
    const type = part.type?.toLowerCase() ?? listType;
    const entry = part.partId ? bodyValues?.[part.partId] : undefined;
    if (typeof entry?.value !== "string" || (type !== "text/plain" && type !== "text/html")) return [];
    return [{ html: type === "text/html", value: entry.value, isTruncated: entry.isTruncated === true }];
  });
}

/** Null when no part has the wanted type, so text-only mail never counts as HTML and the reverse. */
function joinBodyParts(parts: BodyPart[], html: boolean): string | null {
  if (!parts.some((part) => part.html === html)) return null;
  const convert = html ? plainPartToHtml : htmlPartToText;
  if (parts.length === 1) return parts[0]?.value ?? null;
  return parts
    .map((part) => (part.html === html ? part.value : convert(part.value)).trim())
    .filter(Boolean)
    .join(html ? "\n" : "\n\n");
}

function firstBodyValue(message: JmapMessageBody): string | null {
  return Object.values(message.bodyValues ?? {}).find((entry) => entry.value)?.value ?? null;
}

/** Inline PGP is the whole first text part; armor beside other text is part of a readable mail. */
function readArmoredBody(message: JmapMessageBody): string | null {
  const [first] = readBodyParts(message.textBody, "text/plain", message.bodyValues);
  const value = first?.value ?? (message.htmlBody?.length ? null : firstBodyValue(message));
  return isArmoredPgpText(value) ? value : null;
}

function htmlToText(value: string): string {
  return stripHtmlTags(value).replace(/\s+/g, " ").trim();
}

export function extractMessageBodies(message: JmapMessageBody): {
  text: string | null;
  html: string | null;
  /** The server cut a part short, so the content is shorter than the message. */
  truncated?: true;
} {
  // Inline PGP lives in the text part; ignore any stale HTML preview from drafts.
  const armored = readArmoredBody(message);
  if (armored) return { text: armored, html: null };

  const textParts = readBodyParts(message.textBody, "text/plain", message.bodyValues);
  const htmlParts = readBodyParts(message.htmlBody, "text/html", message.bodyValues);
  const text = joinBodyParts(textParts, false);
  const html = joinBodyParts(htmlParts, true);
  if (text || html) {
    const truncated = [...textParts, ...htmlParts].some((part) => part.isTruncated);
    return { text, html, ...(truncated ? { truncated } : {}) };
  }

  const firstValue = firstBodyValue(message);

  if (!firstValue) {
    return { text: null, html: null };
  }

  if (firstValue.includes("<") && firstValue.includes(">")) {
    return {
      text: htmlToText(firstValue),
      html: firstValue,
    };
  }

  return {
    text: firstValue,
    html: null,
  };
}

function firstBodyBlobId(
  part: JmapBodyStructure | undefined,
  type?: string,
): string | null {
  if (!part) return null;
  if (part.blobId && (!type || part.type?.toLowerCase() === type))
    return part.blobId;
  for (const child of part.subParts ?? []) {
    const blobId = firstBodyBlobId(child, type);
    if (blobId) return blobId;
  }
  return null;
}

export function extractTextBodyBlobId(
  bodyStructure: JmapBodyStructure | undefined,
): string | null {
  return firstBodyBlobId(bodyStructure, "text/plain");
}

export function extractEncryptedBodyBlobId(
  message: JmapMessageBody,
): string | null {
  return extractMessageBodies(message).text?.trim()
    ? null
    : firstBodyBlobId(message.bodyStructure);
}

export async function resolveInlinePgpArmoredCiphertext(input: {
  message: JmapMessageBody;
  fetchBlob: (blobId: string) => Promise<string>;
}): Promise<string> {
  const { text } = extractMessageBodies(input.message);
  if (text && isCompleteArmoredPgpMessage(text)) {
    return text.trim();
  }

  const blobId =
    extractTextBodyBlobId(input.message.bodyStructure) ??
    extractEncryptedBodyBlobId(input.message);
  if (blobId) {
    const armored = (await input.fetchBlob(blobId)).trim();
    if (armored) {
      return armored;
    }
  }

  if (text?.trim()) {
    return text.trim();
  }

  throw new Error("No armored PGP body found in this message.");
}

export function extractPgpMimeCiphertextBlobId(
  bodyStructure: JmapBodyStructure | undefined,
): string | null {
  if (bodyStructure?.type?.toLowerCase() !== "multipart/encrypted") return null;
  // PGP/MIME: subParts[0] = version notice, subParts[1] = ciphertext blob
  return bodyStructure.subParts?.[1]?.blobId ?? null;
}

export function isPgpAttachment(attachment: {
  name?: string | null;
  type?: string | null;
}): boolean {
  const type = attachment.type?.toLowerCase() ?? "";
  const name = attachment.name?.toLowerCase() ?? "";
  return (
    type === "application/pgp-encrypted" ||
    type === "application/pgp-keys" ||
    type === "application/pgp-signature" ||
    name.endsWith(".asc") ||
    name.endsWith(".pgp") ||
    name.endsWith(".gpg")
  );
}

/** The one header that tells a list row its mail is encrypted; like the rest of the row it needs no body read. */
export const CONTENT_TYPE_JMAP_PROPERTY = "header:Content-Type:asText";

type ListedFile = Pick<JmapAttachment, "name" | "type" | "shownInline" | "unlisted">;

/** Whether decrypted mail holds a file worth a paperclip; a picture its HTML shows in place, such as a logo, is none. */
export function hasDecryptedFile(attachments: readonly ListedFile[] | null | undefined): boolean {
  return attachments?.some((file) => !file.shownInline && !file.unlisted && !isPgpAttachment(file)) ?? false;
}

/** Mail that opened but could not be parsed may hold a file, so it counts as if it does. */
export function decryptedMailHasFile(mail: { rawMimeFallback?: boolean; attachments?: readonly ListedFile[] | null }): boolean {
  return mail.rawMimeFallback === true || hasDecryptedFile(mail.attachments);
}

/** A sealed draft no editor may open: one it cannot read, or one that is only files, which would be saved over empty. */
export function isUneditableDraft(draft: {
  rawMimeFallback?: boolean;
  text: string | null;
  html?: string | null;
  attachments?: readonly unknown[] | null;
}): boolean {
  return draft.rawMimeFallback === true || (!draft.text && !draft.html && Boolean(draft.attachments?.length));
}

/** The server counts the envelope parts of encrypted mail as attachments, so its files are known only once this device decrypted it. */
export function messageHasVisibleAttachments(
  message: {
    hasAttachment?: boolean;
    attachments?: { name?: string | null; type?: string | null }[];
    bodyStructure?: JmapBodyStructure;
    [CONTENT_TYPE_JMAP_PROPERTY]?: string | null;
  },
  decryptedFile = false,
): boolean {
  const contentType = message.bodyStructure?.type ?? message[CONTENT_TYPE_JMAP_PROPERTY] ?? "";
  if (/^\s*multipart\/encrypted\b/i.test(contentType)) return decryptedFile;
  return message.attachments
    ? message.attachments.some((attachment) => !isPgpAttachment(attachment))
    : message.hasAttachment === true;
}

function isKeyOrSignature(attachment: { name?: string | null; type?: string | null }) {
  const type = attachment.type?.toLowerCase();
  if (type === "application/pgp-encrypted") return false;
  return type === "application/pgp-keys" || type === "application/pgp-signature" ||
    /^(?:public[ -]?key.*|signature)\.asc$/i.test(attachment.name ?? "");
}

/** A generic .asc may be encrypted data or a public key. Only the decoded attachment distinguishes them. */
export function resolveMailAttachmentEncryption(
  state: MessageEncryptionState,
  decoded?: readonly { name?: string | null; type?: string | null; content?: unknown }[] | null,
): MessageEncryptionState {
  if (state !== "unknown_encrypted" || !decoded) return state;
  const ambiguous = decoded.filter((part) => isPgpAttachment(part) && !isKeyOrSignature(part));
  if (ambiguous.length !== 1) return state;
  const part = ambiguous[0];
  if (!part?.name?.toLowerCase().endsWith(".asc") || part.type?.toLowerCase() === "application/pgp-encrypted" ||
      !(part.content instanceof Uint8Array)) return state;
  const prefix = new TextDecoder().decode(part.content.subarray(0, 64)).trimStart();
  return prefix.startsWith(PGP_PUBLIC_KEY_BEGIN) ? "plain" : state;
}

export function hasMailMimeSignature(message: JmapEmailMessage): boolean {
  const part = message.bodyStructure;
  return (part?.type?.toLowerCase() === "multipart/signed" &&
    part.subParts?.[1]?.type?.toLowerCase() === "application/pgp-signature") ||
    Boolean(message.attachments?.some((attachment) => attachment.type?.toLowerCase() === "application/pgp-signature"));
}

// Automatic reads load the complete original into memory in addition to the displayed JMAP body.
export const MAX_MAIL_ORIGINAL_BYTES = 8 * 1024 * 1024;

/** The original of a message to verify: a detached signature covers its bytes, never a reconstruction from JMAP body values. */
export function mailOriginalBlobId(message: JmapEmailMessage): string | null {
  const { size } = message;
  if (!message.blobId || !size || !Number.isSafeInteger(size) || size < 1 || size > MAX_MAIL_ORIGINAL_BYTES) return null;
  const type = message.bodyStructure?.type?.toLowerCase();
  if (type === "multipart/encrypted") return null;
  const candidate = message.attachments?.some((part) =>
    isKeyOrSignature(part) || (hasMailKeyFileHint(part.name) && part.type?.toLowerCase() !== "application/pgp-encrypted")
  );
  return hasMailMimeSignature(message) || candidate ? message.blobId : null;
}

/** Every file of a message under a safe name; JMAP names a picture placed between texts only in the body lists. */
export function withListedMailFiles<T extends JmapEmailMessage>(message: T): T {
  const attachments: JmapAttachment[] = [...(message.attachments ?? [])];
  const listed = new Set(attachments.map((part) => part.blobId));
  for (const { partId: _partId, ...part } of [...(message.textBody ?? []), ...(message.htmlBody ?? [])]) {
    if (!part.blobId || listed.has(part.blobId) || !part.type || /^text\/(?:plain|html)$/i.test(part.type)) continue;
    listed.add(part.blobId);
    attachments.push(part);
  }
  if (attachments.length === 0) return message;
  return { ...message, attachments: attachments.map((part) => ({ ...part, name: mailFileName(part.name, part.type) })) };
}

export function classifyMessageEncryption(
  message: JmapMessageBody & {
    attachments?: { type?: string | null; name?: string | null }[];
  },
): MessageEncryptionState {
  if (readArmoredBody(message)) return "inline_pgp";
  if (message.bodyStructure?.type?.toLowerCase() === "multipart/encrypted")
    return "pgp_mime";
  return message.attachments?.some((part) => isPgpAttachment(part) && !isKeyOrSignature(part))
    ? "unknown_encrypted"
    : "plain";
}

export type CidPicturePart = JmapAttachment & { blobId: string; cid: string };

/** The parts whose pictures the HTML of an unencrypted mail names by `cid:`; mail to verify takes its own from the original. */
export function listCidPictures(message: JmapEmailMessage): CidPicturePart[] {
  const parts = (message.attachments ?? []).filter((part): part is CidPicturePart => Boolean(part.cid && part.blobId));
  if (parts.length === 0 || classifyMessageEncryption(message) !== "plain" || mailOriginalBlobId(message)) return [];
  const names = readCidNames(extractMessageBodies(message).html ?? "");
  let room = MAX_MAIL_ORIGINAL_BYTES;
  return parts.filter(({ cid, size }) => {
    if ((size ?? 0) > room || !names.delete(normalizeContentId(cid))) return false;
    room -= size ?? 0;
    return true;
  });
}

/** An unencrypted mail's HTML with its loaded pictures in place, and its files with those pictures marked as shown. */
export function showCidPictures(
  message: JmapEmailMessage,
  loaded: ReadonlyMap<CidPicturePart, Uint8Array>,
): { html: string | null; attachments: JmapAttachment[] } {
  const { html } = extractMessageBodies(message);
  const pictures = Array.from(loaded, ([part, content]) => {
    const file: PictureFile = { mimeType: part.type?.toLowerCase() ?? "", content };
    return { part, contentId: part.cid, file };
  });
  const shownHtml = html && embedCidPictures(html, pictures, MAX_MAIL_DISPLAY_HTML_CHARACTERS);
  const shown = new Set<JmapAttachment>(pictures.flatMap(({ part, file }) => (file.shownInline ? [part] : [])));
  return {
    html: shownHtml,
    attachments: (message.attachments ?? []).map((part) => (shown.has(part) ? { ...part, shownInline: true } : part)),
  };
}
