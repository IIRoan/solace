export const BLOCKED_ATTRIBUTE = "data-solace-blocked";

const DEFAULT_WIDTH = 120;
const DEFAULT_HEIGHT = 24;
const MAX_SIDE = 4096;
const LABEL = "Image blocked";
const FONT_SIZE = 11;
/** Rendered width of the label at FONT_SIZE in a system UI font, rounded up. */
const LABEL_WIDTH = 78;
const ICON_SIZE = 14;
const MIN_ICON_SIZE = 8;
const GAP = 6;
const PADDING = 8;
const ALT_MAX_LENGTH = 200;
const PIXEL_ATTRIBUTE = /^\s*(\d+(?:\.\d+)?)\s*(?:px)?\s*$/i;
const SIZE_VALUE = /^(\d+)x(\d+)$/;

/** Each variant keeps its ink above 4.5:1 on its fill; the edge sets the box off from white or the dark canvas. */
const LIGHT = { fill: "#f1f1f3", edge: "#d3d3d8", ink: "#5f5f68" };
const DARK = { fill: "#2a2a2d", edge: "#45454a", ink: "#b0b0b8" };

function side(value: number, fallback: number): number {
  return Number.isFinite(value) && value >= 1 ? Math.min(Math.round(value), MAX_SIDE) : fallback;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

function declaredSide(img: Element, property: "width" | "height"): number {
  const attribute = PIXEL_ATTRIBUTE.exec(img.getAttribute(property) ?? "");
  if (attribute) return Number(attribute[1]);
  const style = new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*(\\d+(?:\\.\\d+)?)\\s*px`, "i").exec(img.getAttribute("style") ?? "");
  return style ? Number(style[1]) : Number.NaN;
}

/** A quiet rounded box with a picture icon, labelled only where the words fit. */
export function blockedImageSource(size: { width: number; height: number }, dark: boolean): string {
  const width = side(size.width, DEFAULT_WIDTH);
  const height = side(size.height, DEFAULT_HEIGHT);
  const { fill, edge, ink } = dark ? DARK : LIGHT;
  const labelled = width >= PADDING * 2 + ICON_SIZE + GAP + LABEL_WIDTH && height >= FONT_SIZE + PADDING;
  const icon = Math.min(ICON_SIZE, width - PADDING, height - PADDING);
  const left = labelled ? (width - ICON_SIZE - GAP - LABEL_WIDTH) / 2 : (width - icon) / 2;
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect x="0.5" y="0.5" width="${Math.max(width - 1, 0)}" height="${Math.max(height - 1, 0)}" rx="${round(Math.min(6, width / 4, height / 4))}" fill="${fill}" stroke="${edge}"/>`,
  ];
  if (icon >= MIN_ICON_SIZE) {
    parts.push(
      `<g transform="translate(${round(left)} ${round((height - icon) / 2)}) scale(${(icon / 24).toFixed(3)})" fill="none" stroke="${ink}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">`,
      `<rect x="2" y="4" width="20" height="16" rx="3"/><circle cx="8" cy="10" r="2"/><path d="M2 18l6-5 4 3 4-5 6 6"/></g>`,
    );
  }
  if (labelled) {
    parts.push(
      `<text x="${round(left + ICON_SIZE + GAP)}" y="${round(height / 2)}" dy="0.35em" font-family="system-ui,-apple-system,sans-serif" font-size="${FONT_SIZE}" fill="${ink}">${LABEL}</text>`,
    );
  }
  parts.push("</svg>");
  return `data:image/svg+xml,${encodeURIComponent(parts.join(""))}`;
}

/** Stops a remote image from loading and keeps the size and label its placeholder needs. */
export function markBlockedImage(img: Element): void {
  img.removeAttribute("src");
  const width = side(declaredSide(img, "width"), DEFAULT_WIDTH);
  const height = side(declaredSide(img, "height"), DEFAULT_HEIGHT);
  img.setAttribute(BLOCKED_ATTRIBUTE, `${width}x${height}`);
  const alt = img.getAttribute("alt")?.trim().slice(0, ALT_MAX_LENGTH);
  const label = alt ? `${LABEL}: ${alt}` : LABEL;
  img.setAttribute("title", label);
  img.setAttribute("aria-label", label);
}

export function paintBlockedImages(root: ParentNode, dark: boolean): void {
  for (const img of root.querySelectorAll(`img[${BLOCKED_ATTRIBUTE}]`)) {
    const [, width, height] = SIZE_VALUE.exec(img.getAttribute(BLOCKED_ATTRIBUTE) ?? "") ?? [];
    img.setAttribute("src", blockedImageSource({ width: Number(width), height: Number(height) }, dark));
  }
}
