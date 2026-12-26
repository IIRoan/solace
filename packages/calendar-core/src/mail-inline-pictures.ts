import { bytesToBase64 } from "./byte-encoding";
import { decodeMailHtmlEntities } from "./mail-html-entities";

export type PictureFile = { mimeType: string; content: Uint8Array; shownInline?: true };

/** Finds each image tag's start outside the elements the reader drops whole; every alternative also ends at the end of input. */
const IMAGE_OR_SKIPPED = /<!--[\s\S]*?(?:-->|$)|<(script|style|template|iframe|object|applet|noscript|noembed|noframes|textarea|select|title|xmp|svg|math)\b[\s\S]*?(?:<\/\1\s*>|$)|<img(?=[\s/])/gi;
/** One attribute as the HTML grammar reads it, always consuming input so hostile tags stay linear. */
const ATTRIBUTE = /[\s/]*([^\s/>=]+|=)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?/y;
const MAX_CID_SOURCE_CHARACTERS = 2000;

export function normalizeContentId(value: string): string {
  const id = value.trim().replace(/^<|>$/g, "");
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}

/** Replaces the source of each image that names a content id `urlFor` knows. */
function replaceCidSources(html: string, urlFor: (contentId: string) => string | undefined): string {
  const tags = new RegExp(IMAGE_OR_SKIPPED);
  const attributes = new RegExp(ATTRIBUTE);
  const pieces: string[] = [];
  let copied = 0;
  for (let tag = tags.exec(html); tag; tag = tags.exec(html)) {
    if (!/^<img$/i.test(tag[0])) continue;
    let hasSource = false;
    attributes.lastIndex = tags.lastIndex;
    for (let attribute = attributes.exec(html); attribute; attribute = attributes.exec(html)) {
      tags.lastIndex = attributes.lastIndex;
      if (hasSource || attribute[1]?.toLowerCase() !== "src") continue;
      hasSource = true;
      const value = attribute[2] ?? attribute[3] ?? attribute[4] ?? "";
      if (value.length > MAX_CID_SOURCE_CHARACTERS) continue;
      const contentId = /^\s*cid:([\s\S]+)$/i.exec(decodeMailHtmlEntities(value))?.[1];
      const url = contentId && urlFor(normalizeContentId(contentId));
      if (!url) continue;
      pieces.push(html.slice(copied, attribute.index), ` src="${url}"`);
      copied = attributes.lastIndex;
    }
  }
  return pieces.length > 0 ? pieces.join("") + html.slice(copied) : html;
}

/** The content ids an HTML body names for its pictures. */
export function readCidNames(html: string): Set<string> {
  const names = new Set<string>();
  replaceCidSources(html, (contentId) => {
    names.add(contentId);
    return undefined;
  });
  return names;
}

/** Only raster formats every browser draws, read from the bytes, so nothing active or mislabelled reaches the page. */
export function rasterImageType({ content, mimeType }: PictureFile): string | null {
  const start = String.fromCharCode(...content.subarray(0, 32));
  if (start.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (start.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (/^GIF8[79]a/.test(start)) return "image/gif";
  if (/^RIFF[\s\S]{4}WEBP/.test(start)) return "image/webp";
  // `mif1` names any HEIF picture, so its list of compatible brands must name AVIF.
  if (/^[\s\S]{4}ftyp(?:avi[fs]|mif1[\s\S]{4}(?:[\s\S]{4})*?avi[fs])/.test(start)) return "image/avif";
  return start.startsWith("BM") && /^image\/(?:x-ms-|x-)?bmp$/.test(mimeType) ? "image/bmp" : null;
}

/** Shows the pictures the HTML names by `cid:` in place while it stays within `maxCharacters`, and marks those files as shown. */
export function embedCidPictures(
  html: string,
  files: readonly { contentId: string; file: PictureFile }[],
  maxCharacters: number,
): string {
  if (!files.some(({ contentId }) => contentId)) return html;
  const uses = new Map<string, number>();
  replaceCidSources(html, (contentId) => {
    uses.set(contentId, (uses.get(contentId) ?? 0) + 1);
    return undefined;
  });
  const urls = new Map<string, string>();
  let room = maxCharacters - html.length;
  for (const { contentId, file } of files) {
    const id = normalizeContentId(contentId);
    const count = uses.get(id);
    if (!count || urls.has(id)) continue;
    const type = rasterImageType(file);
    if (!type) continue;
    const prefix = `data:${type};base64,`;
    const size = (` src=""`.length + prefix.length + Math.ceil(file.content.length / 3) * 4) * count;
    if (size > room) continue;
    room -= size;
    urls.set(id, prefix + bytesToBase64(file.content));
    file.shownInline = true;
  }
  return urls.size > 0 ? replaceCidSources(html, (contentId) => urls.get(contentId)) : html;
}
