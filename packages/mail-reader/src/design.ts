// Adapted from Aster Mail (github.com/Aster-Privacy/Aster-Mail), Copyright (c) 2026 Aster Communications Inc., AGPL-3.0-or-later; see packages/mail-reader/NOTICE.

const PAINTED_BACKGROUND = /^(?:#[0-9a-f]|rgba?\(|hsla?\(|white\b|black\b|[a-z]+gr[ae]y\b)/i;
const INLINE_BACKGROUND = /background(?:-color)?\s*:\s*([^;]+)/gi;
const PAGE_BACKGROUND = /^(?:#f{3}|#f{6}|white|rgba?\(\s*255\s*,\s*255\s*,\s*255\s*(?:,\s*1(?:\.0+)?\s*)?\))$/i;
const TRANSPARENT = /^(?:transparent|rgba\([^)]*,\s*0(?:\.0+)?\s*\)|hsla\([^)]*,\s*0(?:\.0+)?\s*\)|#[0-9a-f]{3}0|#[0-9a-f]{6}00)$/i;
const BOX_PROPERTY = /^(?:padding(?:-[a-z]+)?|width|min-width|height|min-height)$/;
const ZERO_LENGTH = /^0(?:\.0+)?[a-z%]*$/i;
const LIGHT_ONLY_SCHEME = /color-scheme\s*:\s*(?:light\s+only|only\s+light)\b/i;
const FIXED_LAYOUT_WIDTH = /(?:^|;)\s*(?:min-)?width\s*:\s*[4-9]\d{2}px/i;
const CENTERED_CARD_WIDTH = /(?:^|;)\s*max-width\s*:\s*[3-9]\d{2}px/i;
const AUTO_MARGIN = /(?:^|;)\s*margin(?:-left|-right)?\s*:[^;]*\bauto\b/i;
const LAYOUT_TAGS = new Set(["TABLE", "THEAD", "TBODY", "TFOOT", "TR", "TD", "TH", "CENTER"]);
const INLINE_TAGS = new Set([
  "A", "SPAN", "MARK", "FONT", "B", "STRONG", "I", "EM", "U", "S", "STRIKE", "DEL", "INS", "SMALL", "BIG",
  "SUB", "SUP", "CODE", "KBD", "SAMP", "TT", "VAR", "ABBR", "CITE", "DFN", "Q", "TIME", "LABEL",
]);
const SMALL_TEXT_SHARE = 0.1;

function isPaintedBackground(value: string): boolean {
  const trimmed = value.trim();
  return PAINTED_BACKGROUND.test(trimmed) && !TRANSPARENT.test(trimmed);
}

function hasPaintedStyle(style: string): boolean {
  for (const match of style.matchAll(INLINE_BACKGROUND)) {
    if (isPaintedBackground(match[1] ?? "")) return true;
  }
  return false;
}

function textLength(node: Node): number {
  return (node.textContent ?? "").replace(/\s+/g, " ").trim().length;
}

function setsBoxLayout(style: string): boolean {
  return style.split(";").some((declaration) => {
    const separator = declaration.indexOf(":");
    if (separator === -1) return false;
    const property = declaration.slice(0, separator).trim().toLowerCase();
    const value = declaration.slice(separator + 1).trim().toLowerCase();
    if (property === "display") return value !== "inline";
    return BOX_PROPERTY.test(property) && !value.split(/\s+/).every((length) => ZERO_LENGTH.test(length));
  });
}

function isBox(element: Element, style: string): boolean {
  return (
    setsBoxLayout(style) ||
    element.hasAttribute("width") ||
    element.hasAttribute("height") ||
    element.querySelector("img, table") !== null
  );
}

function paintsDesign(element: Element, totalText: number): boolean {
  const style = element.getAttribute("style") ?? "";
  const bgcolor = element.getAttribute("bgcolor");
  const paintedByAttribute = Boolean(bgcolor && isPaintedBackground(bgcolor));
  if (!paintedByAttribute && !hasPaintedStyle(style)) return false;
  if (paintedByAttribute || LAYOUT_TAGS.has(element.tagName)) return true;
  if (isBox(element, style)) return true;
  if (INLINE_TAGS.has(element.tagName)) return false;
  return textLength(element) > totalText * SMALL_TEXT_SHARE;
}

/** Whether the sender painted a page of their own (a newsletter or a branded card) rather than writing plain text. */
export function isDesignedMail(root: Element, options: { bodyBackground: string | null; css: string; lightOnly: boolean }): boolean {
  if (options.lightOnly || LIGHT_ONLY_SCHEME.test(options.css)) return true;
  const { bodyBackground } = options;
  if (bodyBackground && isPaintedBackground(bodyBackground) && !PAGE_BACKGROUND.test(bodyBackground.trim())) return true;
  if (/background/i.test(options.css)) return true;

  const tables = root.querySelectorAll("table");
  if (tables.length > 2) return true;
  for (const table of tables) {
    if (table.hasAttribute("width") || table.hasAttribute("bgcolor") || table.hasAttribute("background")) return true;
  }

  const styled = root.querySelectorAll("[style], [bgcolor]");
  const totalText = textLength(root);
  for (const element of styled) {
    const style = element.getAttribute("style") ?? "";
    if (tables.length > 0 && FIXED_LAYOUT_WIDTH.test(style)) return true;
    if (CENTERED_CARD_WIDTH.test(style) && AUTO_MARGIN.test(style)) return true;
    if (paintsDesign(element, totalText)) return true;
  }
  return false;
}
