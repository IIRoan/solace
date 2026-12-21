// Adapted from Aster Mail (github.com/Aster-Privacy/Aster-Mail), Copyright (c) 2026 Aster Communications Inc., AGPL-3.0-or-later; see packages/mail-reader/NOTICE.

export const BLOCKED_ATTRIBUTE = "data-solace-blocked";

const BLOCKED_LABEL = "Image blocked";
const LABEL_FONT_SIZE = 12;
const FONT = "system-ui, -apple-system, 'Segoe UI', sans-serif";
const PHOTO_PATH =
  "m2.25 15.75 5.159-5.159a2.25 2.25 0 0 1 3.182 0l5.159 5.159m-1.5-1.5 1.409-1.409a2.25 2.25 0 0 1 3.182 0l2.909 2.909m-18 3.75h16.5a1.5 1.5 0 0 0 1.5-1.5V6a1.5 1.5 0 0 0-1.5-1.5H3.75A1.5 1.5 0 0 0 2.25 6v12a1.5 1.5 0 0 0 1.5 1.5Zm10.5-11.25h.008v.008h-.008V8.25Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Z";

/** A translucent tint reads on whatever surface the mail paints behind the image. */
const TINTS = {
  light: { ink: "#000000", fill: 0.04, stroke: 0.09, text: "#5c616d" },
  dark: { ink: "#ffffff", fill: 0.06, stroke: 0.18, text: "#a3a3a3" },
} as const;

type Size = { width: number; height: number };

function pixelLength(value: string | null | undefined): number | undefined {
  if (!value || !/^\d+(?:\.\d+)?(?:px)?$/.test(value.trim())) return undefined;
  const number = Number.parseFloat(value);
  return Number.isFinite(number) && number > 0 ? Math.min(number, 4000) : undefined;
}

function styleLength(style: string, property: "width" | "height"): string | undefined {
  return new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, "i").exec(style)?.[1];
}

function placeholderSize(img: Element): Size {
  const style = img.getAttribute("style") ?? "";
  const width = pixelLength(styleLength(style, "width")) ?? pixelLength(img.getAttribute("width"));
  const height = pixelLength(styleLength(style, "height")) ?? pixelLength(img.getAttribute("height"));
  if (width !== undefined && height !== undefined) return { width, height };
  return { width: width ?? 120, height: height ?? 24 };
}

function xml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

function labelWidth(label: string): number {
  let width = 0;
  for (const character of label) {
    width += (character.codePointAt(0) ?? 0) >= 0x1100 ? LABEL_FONT_SIZE : LABEL_FONT_SIZE * 0.55;
  }
  return Math.ceil(width);
}

/** An SVG the size the sender gave the image, so a blocked newsletter keeps its layout. */
export function blockedImageSource(size: Size, dark: boolean): string {
  const tint = dark ? TINTS.dark : TINTS.light;
  const w = Math.max(size.width, 1);
  const h = Math.max(size.height, 1);
  const iconSize = Math.max(0, Math.min(w < 100 || h < 36 ? 16 : 24, w - 4, h - 4));
  const stacked = h >= 64;
  const textWidth = labelWidth(BLOCKED_LABEL);
  const showLabel = h >= 20 && w >= 110 && w >= (stacked ? textWidth : iconSize + 8 + textWidth) + 8;
  const groupWidth = showLabel && !stacked ? iconSize + 8 + textWidth : iconSize;
  const x = (w - groupWidth) / 2;
  const y = stacked && showLabel ? (h - iconSize - 26) / 2 : (h - iconSize) / 2;
  const icon =
    iconSize > 0
      ? `<svg x="${x}" y="${y}" width="${iconSize}" height="${iconSize}" viewBox="0 0 24 24" fill="none" stroke="${tint.text}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="${PHOTO_PATH}"/></svg>`
      : "";
  const text = showLabel
    ? `<text x="${stacked ? w / 2 : x + iconSize + 8}" y="${stacked ? y + iconSize + 22 : h / 2 + 4}" text-anchor="${stacked ? "middle" : "start"}" font-family="${xml(FONT)}" font-size="${LABEL_FONT_SIZE}" fill="${tint.text}">${BLOCKED_LABEL}</text>`
    : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><rect x="0.5" y="0.5" width="${Math.max(w - 1, 0)}" height="${Math.max(h - 1, 0)}" rx="${Math.min(10, w / 2, h / 2)}" fill="${tint.ink}" fill-opacity="${tint.fill}" stroke="${tint.ink}" stroke-opacity="${tint.stroke}"/>${icon}${text}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** Drops the remote source and records the size; `paintBlockedImages` draws the placeholder after the last sanitize. */
export function markBlockedImage(img: Element): void {
  const { width, height } = placeholderSize(img);
  const alt = img.getAttribute("alt")?.trim();
  const label = alt ? `${BLOCKED_LABEL}: ${alt}` : BLOCKED_LABEL;
  img.removeAttribute("src");
  img.setAttribute(BLOCKED_ATTRIBUTE, `${width}x${height}`);
  img.setAttribute("title", label.slice(0, 200));
  img.setAttribute("aria-label", label.slice(0, 200));
}

export function paintBlockedImages(root: ParentNode, dark: boolean): void {
  for (const img of root.querySelectorAll(`img[${BLOCKED_ATTRIBUTE}]`)) {
    const [width = 120, height = 24] = (img.getAttribute(BLOCKED_ATTRIBUTE) ?? "").split("x").map(Number);
    img.setAttribute("src", blockedImageSource({ width: width || 120, height: height || 24 }, dark));
  }
}
