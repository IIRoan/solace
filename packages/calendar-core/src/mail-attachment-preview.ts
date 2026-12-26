import { rasterImageType } from "./mail-inline-pictures";

export type MailAttachmentPreviewKind = "image" | "pdf" | "text";

const MAX_TEXT_PREVIEW_CHARACTERS = 200_000;

/** Enough UTF-8 for every character a text preview shows and one more, so a longer file is recognised. */
export const MAX_TEXT_PREVIEW_BYTES = 3 * (MAX_TEXT_PREVIEW_CHARACTERS + 1);

/** The start of a text file, saying so when there is more. */
export function mailTextPreview(text: string): string {
  if (text.length <= MAX_TEXT_PREVIEW_CHARACTERS) return text;
  return `${text.slice(0, MAX_TEXT_PREVIEW_CHARACTERS)}\n\n[This preview ends here. Save the file to read the rest.]`;
}

const SAFE_IMAGE_MIME_TYPES = new Set([
  "image/avif",
  "image/bmp",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

const SAFE_IMAGE_EXTENSIONS = new Set([
  "avif",
  "bmp",
  "gif",
  "jpeg",
  "jpg",
  "png",
  "webp",
]);

const SAFE_TEXT_MIME_TYPES = new Set([
  "application/json",
  "application/ld+json",
  "application/xml",
  "text/csv",
  "text/markdown",
  "text/plain",
  "text/xml",
  "text/yaml",
]);

const SAFE_TEXT_EXTENSIONS = new Set([
  "conf",
  "csv",
  "ini",
  "json",
  "log",
  "md",
  "txt",
  "xml",
  "yaml",
  "yml",
]);

function normalizeAttachmentMimeType(type?: string | null): string {
  return type?.toLowerCase().split(";")[0]?.trim() ?? "";
}

function getAttachmentExtension(name?: string | null): string {
  const trimmed = name?.trim();
  if (!trimmed) {
    return "";
  }
  const dotIndex = trimmed.lastIndexOf(".");
  if (dotIndex < 0 || dotIndex === trimmed.length - 1) {
    return "";
  }
  return trimmed.slice(dotIndex + 1).toLowerCase();
}

export function resolveAttachmentPreviewKind(input: {
  name?: string | null;
  type?: string | null;
}): MailAttachmentPreviewKind | null {
  const mimeType = normalizeAttachmentMimeType(input.type);
  const extension = getAttachmentExtension(input.name);

  if (mimeType === "application/pdf" || extension === "pdf") {
    return "pdf";
  }

  if (
    SAFE_IMAGE_MIME_TYPES.has(mimeType) ||
    SAFE_IMAGE_EXTENSIONS.has(extension)
  ) {
    return "image";
  }

  if (
    SAFE_TEXT_MIME_TYPES.has(mimeType) ||
    SAFE_TEXT_EXTENSIONS.has(extension)
  ) {
    return "text";
  }

  return null;
}

/** How much of a file's start `sniffAttachmentPreviewType` reads; PDF readers accept the marker anywhere in it. */
export const ATTACHMENT_SNIFF_BYTES = 1024;

/** The type a picture or PDF preview may be shown as, read from the file's own bytes; null when they are no such file. */
export function sniffAttachmentPreviewType(
  kind: Exclude<MailAttachmentPreviewKind, "text">,
  content: Uint8Array,
): string | null {
  if (kind === "image") return rasterImageType({ content, mimeType: "image/bmp" });
  return String.fromCharCode(...content.subarray(0, ATTACHMENT_SNIFF_BYTES)).includes("%PDF-") ? "application/pdf" : null;
}
