import { base64ToBytes, bytesToBinaryText } from "./byte-encoding";
import { htmlPartToText, plainPartToHtml } from "./mail-body-parts";
import { mailFileName } from "./mail-file-name";
import { embedCidPictures } from "./mail-inline-pictures";
import {
  clipMailText,
  MAX_MAIL_DISPLAY_CHARACTERS,
  MAX_MAIL_DISPLAY_HTML_CHARACTERS,
  MAX_MAIL_MIME_BYTES,
  MAX_MAIL_MIME_HEADER_BYTES,
  readMailMimeLeaves,
  type MailMimeLeaf,
} from "./mail-mime-limits";
import {
  getPgpMimeEnvelopeContentType,
  hasMailKeyFileHint,
  PGP_PUBLIC_KEY_BEGIN,
  resolveNestedPgpMimeCiphertext,
} from "./mail-pgp-layers";
import { looksLikeMimeMessage } from "./outgoing-mime";

export type ParsedMailAttachment = {
  filename: string | null;
  mimeType: string;
  content: Uint8Array<ArrayBuffer>;
  /** The HTML already shows this picture where the sender placed it. */
  shownInline?: true;
  /** A nameless calendar part, which belongs to the message; it is a file only when no invitation is shown from it. */
  unlisted?: true;
};

export type ParsedMailContent = {
  text: string | null;
  html: string | null;
  attachments: ParsedMailAttachment[];
  /** Decoding stopped at a limit, so the text or HTML is shorter than the message. */
  truncated: boolean;
};

export type MailTextLimits = { text: number; html: number };

export const MAIL_DISPLAY_TEXT_LIMITS: MailTextLimits = {
  text: MAX_MAIL_DISPLAY_CHARACTERS,
  html: MAX_MAIL_DISPLAY_HTML_CHARACTERS,
};

/** A draft is refused rather than shortened, so its HTML keeps the size drafts were always allowed. */
export const MAIL_DRAFT_TEXT_LIMITS: MailTextLimits = {
  text: MAX_MAIL_DISPLAY_CHARACTERS,
  html: MAX_MAIL_MIME_BYTES,
};

const MAX_HEADER_VALUE_CHARACTERS = 8192;
const ENCODED_WORD = /=\?([\w\-*]+)\?([QqBb])\?([^?]*)\?=/g;
const ENCODED_WORD_RUN =
  /=\?[\w\-*]+\?[QqBb]\?[^?]*\?=(?:\s*=\?[\w\-*]+\?[QqBb]\?[^?]*\?=)*/g;

type DecodedBytes = { bytes: Uint8Array<ArrayBuffer>; truncated: boolean };

type LeafHeaders = {
  type: string;
  charset: string;
  flowed: boolean;
  delSp: boolean;
  encoding: string;
  disposition: string;
  filename: string | null;
  contentId: string;
  isProtectedHeaders: boolean;
};

function hexNibble(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}

/** Quoted-printable to bytes in one pass that stops at `maxBytes`; literal non-ASCII text becomes UTF-8. */
function decodeQuotedPrintable(
  raw: string,
  start: number,
  end: number,
  maxBytes: number,
): DecodedBytes {
  const length = end - start;
  const widest =
    maxBytes > length && /[^\x00-\x7f]/.test(raw.slice(start, end))
      ? length * 3
      : length;
  const capacity = Math.min(maxBytes, widest);
  const bytes = new Uint8Array(capacity);
  let written = 0;
  let offset = start;
  while (offset < end) {
    const code = raw.charCodeAt(offset);
    const next = offset + 1 < end ? raw.charCodeAt(offset + 1) : 10;
    if (code === 13 && next === 10) {
      offset += 1;
      continue;
    }
    if (code === 61) {
      if (next === 10) {
        offset += 2;
        continue;
      }
      const afterNext = offset + 2 < end ? raw.charCodeAt(offset + 2) : 10;
      if (next === 13 && afterNext === 10) {
        offset += 3;
        continue;
      }
      const high = hexNibble(next);
      const low = hexNibble(afterNext);
      if (high >= 0 && low >= 0) {
        if (written >= capacity) break;
        bytes[written++] = (high << 4) | low;
        offset += 3;
        continue;
      }
    }
    if (code < 0x80) {
      if (written >= capacity) break;
      bytes[written++] = code;
      offset += 1;
      continue;
    }
    let point = raw.codePointAt(offset) ?? 0xfffd;
    const units = point > 0xffff ? 2 : 1;
    if (point >= 0xd800 && point <= 0xdfff) point = 0xfffd;
    const width = point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    if (written + width > capacity) break;
    if (width === 4) {
      bytes[written++] = 0xf0 | (point >> 18);
      bytes[written++] = 0x80 | ((point >> 12) & 0x3f);
    } else if (width === 3) bytes[written++] = 0xe0 | (point >> 12);
    else bytes[written++] = 0xc0 | (point >> 6);
    if (width > 2) bytes[written++] = 0x80 | ((point >> 6) & 0x3f);
    bytes[written++] = 0x80 | (point & 0x3f);
    offset += units;
  }
  return {
    bytes: written === capacity ? bytes : bytes.slice(0, written),
    truncated: offset < end,
  };
}

/** Base64 to bytes, reading only as much input as `maxBytes` needs; characters outside the alphabet are skipped. */
function decodeBase64(
  raw: string,
  start: number,
  end: number,
  maxBytes: number,
): DecodedBytes {
  const maxCharacters = Math.ceil(maxBytes / 3) * 4;
  let encoded = "";
  let offset = start;
  while (offset < end && encoded.length <= maxCharacters) {
    const window = Math.min(end - offset, maxCharacters + 4);
    encoded += raw
      .slice(offset, offset + window)
      .replace(/[^A-Za-z0-9+/]+/g, "");
    offset += window;
  }
  const truncated = encoded.length > maxCharacters;
  if (truncated) encoded = encoded.slice(0, maxCharacters);
  if (encoded.length % 4 === 1) encoded = encoded.slice(0, -1);
  try {
    return {
      bytes: base64ToBytes(encoded + "=".repeat((4 - (encoded.length % 4)) % 4)),
      truncated,
    };
  } catch {
    return { bytes: new TextEncoder().encode(encoded), truncated };
  }
}

function decodeBytes(bytes: Uint8Array, charset: string): string {
  try {
    return new TextDecoder(charset || "utf-8").decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

function percentDecode(value: string): Uint8Array<ArrayBuffer> {
  const bytes: number[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const high = hexNibble(value.charCodeAt(index + 1));
    const low = hexNibble(value.charCodeAt(index + 2));
    if (value.charAt(index) === "%" && high >= 0 && low >= 0) {
      bytes.push((high << 4) | low);
      index += 2;
    } else bytes.push(...new TextEncoder().encode(value.charAt(index)));
  }
  return new Uint8Array(bytes);
}

/** RFC 2047 words; adjacent words in one charset are joined as bytes, so a character split across them survives. */
function decodeEncodedWords(value: string): string {
  return value.replace(ENCODED_WORD_RUN, (run) => {
    let decoded = "";
    let charset = "";
    let bytes: number[] = [];
    const flush = () => {
      if (bytes.length > 0)
        decoded += decodeBytes(new Uint8Array(bytes), charset);
      bytes = [];
    };
    for (const word of run.matchAll(ENCODED_WORD)) {
      const wordCharset = (word[1] ?? "").split("*")[0] ?? "";
      if (wordCharset.toLowerCase() !== charset.toLowerCase()) flush();
      charset = wordCharset;
      const text = (word[3] ?? "").replace(/_/g, " ");
      const part =
        (word[2] ?? "").toUpperCase() === "B"
          ? decodeBase64(text, 0, text.length, Infinity)
          : decodeQuotedPrintable(text, 0, text.length, Infinity);
      bytes.push(...part.bytes);
    }
    flush();
    return decoded;
  });
}

function readStructuredHeader(input: string): {
  value: string;
  params: Map<string, string>;
} {
  const fields: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < input.length; index += 1) {
    const char = input.charAt(index);
    if (quoted && char === "\\" && index + 1 < input.length) {
      index += 1;
      field += input.charAt(index);
    } else if (char === '"') quoted = !quoted;
    else if (char === ";" && !quoted) {
      fields.push(field);
      field = "";
    } else field += char;
  }
  fields.push(field);
  const params = new Map<string, string>();
  for (const entry of fields.slice(1)) {
    const equals = entry.indexOf("=");
    if (equals > 0)
      params.set(
        entry.slice(0, equals).trim().toLowerCase(),
        entry.slice(equals + 1).trim(),
      );
  }
  return { value: (fields[0] ?? "").trim().toLowerCase(), params };
}

/** A parameter with its RFC 2231 charset and continuation forms (`name*`, `name*0`, `name*1*`) resolved. */
function readParameter(
  params: Map<string, string>,
  name: string,
): string | null {
  const pieces: { index: number; value: string }[] = [];
  let charset = "utf-8";
  params.forEach((value, key) => {
    const match = /^(.*?)\*(?:(\d+)\*?)?$/.exec(key);
    if (!match || match[1] !== name) return;
    const index = Number(match[2] ?? 0);
    const extended = /^([^']*)'[^']*'(.*)$/.exec(value);
    if (index === 0 && key.endsWith("*") && extended) {
      charset = extended[1] || "utf-8";
      pieces.push({ index, value: extended[2] ?? "" });
    } else pieces.push({ index, value });
  });
  if (pieces.length === 0) return params.get(name) || null;
  pieces.sort((left, right) => left.index - right.index);
  return decodeBytes(
    percentDecode(pieces.map((piece) => piece.value).join("")),
    charset,
  );
}

function headerPattern(name: string): RegExp {
  return new RegExp(`^[^\\S\\n]*${name}[^\\S\\n]*:(.*)$`, "im");
}

const headerPatterns = {
  "content-type": headerPattern("content-type"),
  "content-disposition": headerPattern("content-disposition"),
  "content-transfer-encoding": headerPattern("content-transfer-encoding"),
  "content-id": headerPattern("content-id"),
};

function headerValue(headers: string, name: keyof typeof headerPatterns): string | null {
  const match = headerPatterns[name].exec(headers);
  return match
    ? (match[1] ?? "").trim().slice(0, MAX_HEADER_VALUE_CHARACTERS)
    : null;
}

function readLeafHeaders(block: string): LeafHeaders {
  const headers = block.replace(/\n[ \t]+/g, " ");
  const typeValue = headerValue(headers, "content-type");
  const type = readStructuredHeader(typeValue ?? "text/plain");
  const disposition = readStructuredHeader(
    headerValue(headers, "content-disposition") ?? "",
  );
  const filename =
    readParameter(disposition.params, "filename") ??
    readParameter(type.params, "name");
  return {
    type: type.value,
    charset: type.params.get("charset") ?? "utf-8",
    flowed: /^flowed$/i.test(type.params.get("format") ?? ""),
    delSp: /^yes$/i.test(type.params.get("delsp") ?? ""),
    encoding:
      (headerValue(headers, "content-transfer-encoding") ?? "")
        .toLowerCase()
        .split(/[^\w-]/)[0] ?? "",
    disposition: disposition.value,
    filename: mailFileName(filename && decodeEncodedWords(filename), type.value),
    contentId: headerValue(headers, "content-id") ?? "",
    isProtectedHeaders: type.value === "text/rfc822-headers" && type.params.has("protected-headers"),
  };
}

/** Decrypted mail as text; a part sent as is in an older character set is read in that one instead of as UTF-8. */
export function decodeMailPlaintext(bytes: Uint8Array): string {
  const text = new TextDecoder().decode(bytes);
  // Only bytes that are no UTF-8 and the escapes of ISO-2022-JP need their part's character set.
  const decoded = /[\ufffd\x1b]/.test(text) ? (decodeByPartCharset(bytes) ?? text) : text;
  return decoded.replace(/\r\n/g, "\n");
}

function decodeByPartCharset(bytes: Uint8Array): string | null {
  let decoded = "";
  let offset = 0;
  const readTo = (end: number, charset: string) => {
    decoded += decodeBytes(bytes.subarray(offset, end), charset);
    offset = end;
  };
  try {
    for (const leaf of readMailMimeLeaves(bytesToBinaryText(bytes))) {
      const { encoding, charset } = readLeafHeaders(leaf.headers);
      readTo(leaf.bodyStart, "utf-8");
      readTo(leaf.end, encoding === "base64" || encoding === "quoted-printable" ? "utf-8" : charset);
    }
  } catch {
    // Not a message this parser can read, so it has no parts to decode.
    return null;
  }
  readTo(bytes.length, "utf-8");
  return decoded;
}

const CONTROL_TYPES = new Set([
  "application/pgp-encrypted",
  "application/pgp-keys",
  "application/pgp-signature",
  "application/pkcs7-signature",
  "application/x-pkcs7-signature",
]);

/** Invitations often travel only as a calendar part beside the text; without a name it is part of the message. */
function isInvitationPart({ type, filename }: LeafHeaders): boolean {
  return type === "text/calendar" && !filename;
}

/** Parts that are no file of their own: signatures and keys, protected headers, and the AMP copy of a body. */
function isControlPart(leaf: MailMimeLeaf, headers: LeafHeaders): boolean {
  const { type } = headers;
  return (
    CONTROL_TYPES.has(type) ||
    type.startsWith("multipart/") ||
    headers.isProtectedHeaders ||
    (!headers.filename && leaf.alternative > 0 && type.startsWith("text/") && !isInvitationPart(headers))
  );
}

/** RFC 3676 format=flowed: a line ending in a space continues on the next one, except the "-- " signature separator. */
function unfoldFlowedText(text: string, delSp: boolean): string {
  const lines: string[] = [];
  let pieces: string[] = [];
  let length = 0;
  let open = false;
  for (const line of text.split("\n")) {
    const last = pieces[pieces.length - 1] ?? "";
    const soft =
      open &&
      last.endsWith(" ") &&
      !(length === 3 && pieces.join("") === "-- ");
    if (!soft) {
      if (open) lines.push(pieces.join(""));
      pieces = [];
      length = 0;
      open = true;
    } else if (delSp) {
      pieces[pieces.length - 1] = last.slice(0, -1);
      length -= 1;
      if (last.length === 1) pieces.pop();
    }
    if (line) {
      pieces.push(line);
      length += line.length;
    }
  }
  if (open) lines.push(pieces.join(""));
  return lines.join("\n").replace(/^ /gm, "");
}

/** Decodes at most `maxCharacters` of a text part and reports whether the part held more. */
function decodeLeafText(
  raw: string,
  leaf: MailMimeLeaf,
  headers: LeafHeaders,
  maxCharacters: number,
): { value: string; truncated: boolean } {
  const { bodyStart: start, end } = leaf;
  let value: string;
  let truncated: boolean;
  if (
    headers.encoding === "base64" ||
    headers.encoding === "quoted-printable"
  ) {
    const maxBytes = maxCharacters * 3 + 3;
    const decoded =
      headers.encoding === "base64"
        ? decodeBase64(raw, start, end, maxBytes)
        : decodeQuotedPrintable(raw, start, end, maxBytes);
    value = decodeBytes(decoded.bytes, headers.charset);
    truncated = decoded.truncated;
  } else {
    const windowEnd = Math.min(end, start + maxCharacters * 2 + 2);
    value = raw.slice(start, windowEnd).replace(/\r\n/g, "\n");
    truncated = windowEnd < end;
  }
  if (headers.flowed) value = unfoldFlowedText(value, headers.delSp);
  return {
    value: clipMailText(value, maxCharacters),
    truncated: truncated || value.length > maxCharacters,
  };
}

function decodeLeafBytes(
  raw: string,
  leaf: Pick<MailMimeLeaf, "bodyStart" | "end">,
  encoding: string,
): Uint8Array<ArrayBuffer> {
  if (encoding === "base64")
    return decodeBase64(raw, leaf.bodyStart, leaf.end, Infinity).bytes;
  if (encoding === "quoted-printable")
    return decodeQuotedPrintable(raw, leaf.bodyStart, leaf.end, Infinity).bytes;
  return new TextEncoder().encode(
    raw.slice(leaf.bodyStart, leaf.end).replace(/\r\n/g, "\n"),
  );
}

/** Reads a MIME message from offsets, decoding no more body text than `limits` allows; attachments are decoded whole. */
export function parseMailMimeContent(
  raw: string,
  limits: MailTextLimits = MAIL_DISPLAY_TEXT_LIMITS,
): ParsedMailContent {
  type TextGroup = { plain: string[]; html: string[] };
  const groups: TextGroup[] = [];
  const alternatives = new Map<number, TextGroup>();
  const files: { contentId: string; file: ParsedMailAttachment }[] = [];
  let textLeft = limits.text;
  let htmlLeft = limits.html;
  let hasPlain = false;
  let hasHtml = false;
  let htmlDropped = false;
  let truncated = false;
  for (const leaf of readMailMimeLeaves(raw)) {
    const headers = readLeafHeaders(leaf.headers);
    const isHtml = headers.type === "text/html";
    if (
      headers.disposition !== "attachment" &&
      (isHtml || headers.type === "text/plain")
    ) {
      let group = alternatives.get(leaf.alternative);
      if (!group) {
        group = { plain: [], html: [] };
        groups.push(group);
        if (leaf.alternative) alternatives.set(leaf.alternative, group);
      }
      const decoded = decodeLeafText(
        raw,
        leaf,
        headers,
        isHtml ? htmlLeft : textLeft,
      );
      // A nested part whose headers end in a blank line has a body line even when that line is empty.
      const hasBodyLine =
        leaf.bodyStart < leaf.end ||
        (leaf.depth > 0 && /(?:^|\n)\n$/.test(leaf.headers));
      // Identity and quoted-printable parts end with a line break, so joined parts keep a blank line between them.
      const chunk =
        decoded.truncated || headers.encoding === "base64" || !hasBodyLine
          ? decoded.value
          : `${decoded.value}\n`;
      if (isHtml) {
        hasHtml = true;
        htmlLeft -= decoded.value.length;
        if (decoded.truncated) htmlDropped = true;
        group.html.push(chunk);
      } else {
        hasPlain = true;
        textLeft -= decoded.value.length;
        group.plain.push(chunk);
      }
      if (decoded.truncated) truncated = true;
    } else if (
      headers.disposition === "attachment" ||
      !isControlPart(leaf, headers)
    ) {
      files.push({
        contentId: headers.contentId,
        file: {
          mimeType: headers.type || "application/octet-stream",
          content: decodeLeafBytes(raw, leaf, headers.encoding),
          ...(headers.disposition !== "attachment" && isInvitationPart(headers)
            ? { filename: "invite.ics", unlisted: true }
            : { filename: headers.filename }),
        },
      });
    }
  }
  const join = (
    own: "plain" | "html",
    convert: (value: string) => string,
  ): string => {
    const other = own === "plain" ? "html" : "plain";
    const chunks: string[] = [];
    for (const group of groups)
      chunks.push(
        ...(group[own].length > 0 ? group[own] : group[other].map(convert)),
      );
    return chunks.join("\n");
  };
  const text = hasPlain ? join("plain", htmlPartToText) : "";
  const html = hasHtml && !htmlDropped ? join("html", plainPartToHtml) : "";
  const shownText = text ? text.trim() : null;
  const shownHtml = html ? html.trim() : null;
  const htmlFits = (shownHtml?.length ?? 0) <= limits.html;
  return {
    text: shownText === null ? null : clipMailText(shownText, limits.text),
    html: shownHtml !== null && htmlFits ? embedCidPictures(shownHtml, files, limits.html) : null,
    attachments: files.map(({ file }) => file),
    truncated: truncated || !htmlFits || (shownText?.length ?? 0) > limits.text,
  };
}

/** Bounded reader content for a decrypted payload; one that is not MIME is its own text. */
export function parseDecryptedMailContent(
  plaintext: string,
  limits: MailTextLimits = MAIL_DISPLAY_TEXT_LIMITS,
): ParsedMailContent {
  if (looksLikeMimeMessage(plaintext))
    return parseMailMimeContent(plaintext, limits);
  return {
    text: clipMailText(plaintext, limits.text),
    html: null,
    attachments: [],
    truncated: plaintext.length > limits.text,
  };
}

const MAX_MIME_SIGNATURE_CHARACTERS = 16 * 1024;
const MAX_MIME_KEY_CHARACTERS = 64 * 1024;
const PGP_SIGNATURE_BEGIN = "-----BEGIN PGP SIGNATURE-----";
const PGP_SIGNATURE_END = "-----END PGP SIGNATURE-----";

export type MailMimeSignedParts = {
  /** Part one exactly as signed, with CRLF line ends. */
  signedText: string;
  armoredSignature: string;
  /** Part one as the entity the reader shows. */
  content: string;
};

/** A part's header block with LF line ends, or an empty block when the part starts with its body. */
function splitMimeHeaders(raw: string, start: number, end: number): { headers: string; bodyStart: number } {
  const window = raw.slice(start, Math.min(end, start + MAX_MAIL_MIME_HEADER_BYTES + 4));
  const leadingBlank = /^\r?\n/.exec(window);
  if (leadingBlank) return { headers: "", bodyStart: start + leadingBlank[0].length };
  const separator = /\r?\n\r?\n/.exec(window);
  if (!separator) return { headers: "", bodyStart: end };
  return {
    headers: window.slice(0, separator.index).replace(/\r\n/g, "\n"),
    bodyStart: start + separator.index + separator[0].length,
  };
}

/** The two parts of an RFC 3156 PGP multipart/signed entity; null when the content is not one, throws when it is malformed. */
export function readMailMimeSignedParts(raw: string): MailMimeSignedParts | null {
  const top = splitMimeHeaders(raw, 0, raw.length);
  const type = readStructuredHeader(headerValue(top.headers.replace(/\n[ \t]+/g, " "), "content-type") ?? "");
  if (type.value !== "multipart/signed" || type.params.get("protocol")?.toLowerCase() !== "application/pgp-signature") return null;
  readMailMimeLeaves(raw);
  const boundary = type.params.get("boundary");
  if (!boundary) throw new Error("Signed MIME parts are invalid.");
  const opening = `--${boundary}`;
  const parts: { start: number; end: number }[] = [];
  let partStart: number | null = null;
  let closed = false;
  for (let cursor = top.bodyStart; cursor < raw.length && !closed; ) {
    const found = raw.indexOf("\n", cursor);
    const lineEnd = found < 0 ? raw.length : found;
    const rest = raw.startsWith(opening, cursor) ? raw.slice(cursor + opening.length, lineEnd).trimEnd() : null;
    if (rest === "" || rest === "--") {
      if (partStart !== null) {
        let end = cursor;
        if (end > partStart && raw.charCodeAt(end - 1) === 10) end -= 1;
        if (end > partStart && raw.charCodeAt(end - 1) === 13) end -= 1;
        parts.push({ start: partStart, end });
      }
      closed = rest === "--";
      partStart = lineEnd + 1;
    }
    cursor = lineEnd + 1;
  }
  const [signedPart, signaturePart] = parts;
  if (!closed || parts.length !== 2 || !signedPart || !signaturePart) throw new Error("Signed MIME parts are invalid.");
  const signature = splitMimeHeaders(raw, signaturePart.start, signaturePart.end);
  const signatureHeaders = readLeafHeaders(signature.headers);
  if (signatureHeaders.type !== "application/pgp-signature" || signaturePart.end - signature.bodyStart > MAX_MIME_SIGNATURE_CHARACTERS * 2)
    throw new Error("Signed MIME signature part is invalid.");
  const armoredSignature = new TextDecoder()
    .decode(decodeLeafBytes(raw, { bodyStart: signature.bodyStart, end: signaturePart.end }, signatureHeaders.encoding))
    .trim();
  if (
    armoredSignature.length > MAX_MIME_SIGNATURE_CHARACTERS ||
    !armoredSignature.startsWith(PGP_SIGNATURE_BEGIN) ||
    !armoredSignature.endsWith(PGP_SIGNATURE_END) ||
    armoredSignature.indexOf(PGP_SIGNATURE_BEGIN, 1) >= 0
  )
    throw new Error("Signed MIME signature part is invalid.");
  const content = raw.slice(signedPart.start, signedPart.end);
  return { signedText: content.replace(/\r?\n/g, "\r\n"), armoredSignature, content };
}

/** A signature below an unsigned wrapper cannot vouch for the entire message. */
export function hasNestedMailSignature(raw: string): boolean {
  return /application\/pgp-signature/i.test(raw) &&
    readMailMimeLeaves(raw).some((leaf) => readLeafHeaders(leaf.headers).type === "application/pgp-signature");
}

/** Older stored messages may have a generic attachment type or a filename without its extension. */
export function readMailMimeKeyPart(raw: string): string | Uint8Array<ArrayBuffer> | null {
  // Only rule out obvious misses here. readLeafHeaders handles encoded and continued names.
  if (!/application\/pgp-keys|\b(?:file)?name\s*[=*]|content-disposition\s*:\s*attachment/i.test(raw)) return null;
  let candidate: string | Uint8Array<ArrayBuffer> | null = null;
  for (const leaf of readMailMimeLeaves(raw)) {
    const headers = readLeafHeaders(leaf.headers);
    // A detached signature left inside this entity was never verified as multipart/signed.
    if (headers.type === "application/pgp-signature") return null;
    const namedKey = headers.type === "application/pgp-keys" || hasMailKeyFileHint(headers.filename);
    if (!namedKey && (headers.disposition !== "attachment" || headers.type === "message/rfc822")) continue;
    if (leaf.end - leaf.bodyStart > MAX_MIME_KEY_CHARACTERS * 2) {
      if (namedKey) return null;
      continue;
    }
    const bytes = decodeLeafBytes(raw, leaf, headers.encoding);
    const armor = new TextDecoder().decode(bytes).trim();
    if (!namedKey && !armor.startsWith(PGP_PUBLIC_KEY_BEGIN)) continue;
    // Never choose among multiple key files, even if a candidate cannot be decoded.
    if (candidate !== null || bytes.length > MAX_MIME_KEY_CHARACTERS) return null;
    candidate = armor.startsWith(PGP_PUBLIC_KEY_BEGIN) ? armor : bytes;
  }
  return candidate;
}

/** The armored inner message of an RFC 3156 envelope, or null when the payload is not one. */
export function extractNestedPgpMimeCiphertext(raw: string): string | null {
  const contentType = getPgpMimeEnvelopeContentType(raw);
  if (!contentType) return null;
  const leaves = readMailMimeLeaves(raw);
  if (leaves.some((leaf) => leaf.depth !== 1))
    throw new Error("Encrypted MIME control parts are invalid.");
  return resolveNestedPgpMimeCiphertext({
    contentType,
    parts: leaves.map((leaf) => {
      const headers = readLeafHeaders(leaf.headers);
      return {
        type: headers.type,
        body: decodeLeafText(raw, leaf, headers, Infinity).value,
      };
    }),
  });
}
