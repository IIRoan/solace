/** Direction marks and overrides, zero-width and blank fillers: they show a name as something it is not. */
const HIDDEN_CHARACTERS =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff9-\ufffb]/g;
/** Joiners and variation selectors change the character before them; after a space they only hide padding. */
const PADDING_FILLERS = /([\s\u2800])[\u200c\u200d\ufe00-\ufe0f]+/g;
/** Tag characters are invisible except in flag emoji such as Scotland's. */
const TAG_CHARACTERS = /(\u{1f3f4}[\u{e0020}-\u{e007e}]+\u{e007f})|[\u{e0000}-\u{e007f}]/gu;

function fallbackName(type: string): string | null {
  if (type === "application/pdf") return "document.pdf";
  if (type === "message/rfc822") return "message.eml";
  if (!type.startsWith("image/")) return null;
  const extension = type.slice(6).replace(/^jpeg$/, "jpg").replace(/^svg\+xml$/, "svg");
  return /^[a-z0-9]{2,5}$/.test(extension) ? `image.${extension}` : "image";
}

/** The name a mail's file is shown and saved under; null when the sender gave none and the type suggests none. */
export function mailFileName(name: string | null | undefined, type: string | null | undefined): string | null {
  const cleaned = (name ?? "")
    .replace(HIDDEN_CHARACTERS, "")
    .replace(TAG_CHARACTERS, "$1")
    .replace(/[\t-\r\u2028\u2029]/g, " ")
    .replace(PADDING_FILLERS, "$1")
    .replace(/[\s\u2800]{2,}/g, " ")
    .replace(/[/\\]/g, "_")
    .trim();
  return /^[.\s\u2800]*$/.test(cleaned) ? fallbackName((type ?? "").toLowerCase()) : cleaned;
}
