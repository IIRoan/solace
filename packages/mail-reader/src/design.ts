const PAINT_NONE = 0;
const PAINT_WHITE = 1;
const PAINT_COLOR = 2;
const PAINT_IMAGE = 3;

/** Inline elements only tint words (highlights, text buttons), so their backgrounds never mark a layout. */
const INLINE = new Set(["a", "abbr", "b", "big", "br", "cite", "code", "em", "font", "i", "img", "kbd", "label", "mark", "q", "s", "small", "span", "strike", "strong", "sub", "sup", "u"]);
const SCAN_LIMIT = 20_000;
const CSS_LIMIT = 256 * 1024;
/** Wider than any signature or quick table, narrower than a newsletter column. */
const LAYOUT_WIDTH = 480;
/** One painted box is a callout or a table header; two make a layout. */
const PAINTED_BLOCKS = 2;

const LIGHT_ONLY_CSS = /color-scheme\s*:\s*(?:light\s+only|only\s+light)\b/i;
const RESPONSIVE_CSS = /@media[^{]{0,200}\((?:max|min)-(?:device-)?width/i;
const BACKGROUND = /background(?:-color|-image)?\s*:\s*([^;}]{0,300})/gi;
const IMAGE_VALUE = /url\(|gradient\(/;
const COLOR_TOKEN = /#[0-9a-f]{3,8}\b|(?:rgb|hsl)a?\([^)]{0,60}\)/;
const NO_PAINT = /^(?:|none|transparent|inherit|initial|unset|revert|currentcolor|#[0-9a-f]{3}0|#[0-9a-f]{6}00|(?:rgb|hsl)a?\(.*[,/]\s*0(?:\.0*)?%?\s*\))$/;
const WHITE = /^(?:white|#fff(?:f|fff|fffff)?|rgba?\(255,255,255(?:,1(?:\.0*)?)?\))$/;
const PIXEL_ATTRIBUTE = /^\s*(\d+(?:\.\d+)?)\s*(?:px)?\s*$/i;
const STYLE_WIDTH = /(?:^|[;\s])(?:max-)?width\s*:\s*(\d+(?:\.\d+)?)(px|pt)/i;
const AUTO_MARGIN = /margin(?:-left)?\s*:[^;]{0,60}\bauto\b/i;

function paintOf(raw: string): number {
  const value = raw.replace(/!\s*important/i, "").trim().toLowerCase();
  if (IMAGE_VALUE.test(value)) return PAINT_IMAGE;
  const color = COLOR_TOKEN.exec(value)?.[0] ?? (/^[a-z]+$/.test(value) ? value : "");
  if (NO_PAINT.test(color)) return PAINT_NONE;
  return WHITE.test(color.replace(/\s+/g, "")) ? PAINT_WHITE : PAINT_COLOR;
}

function strongestPaint(values: string[]): number {
  return values.reduce((paint, value) => Math.max(paint, paintOf(value)), PAINT_NONE);
}

function backgroundValues(css: string): string[] {
  return Array.from(css.matchAll(BACKGROUND), (match) => match[1] ?? "");
}

function fixedWidth(element: Element, style: string): number {
  const attribute = PIXEL_ATTRIBUTE.exec(element.getAttribute("width") ?? "");
  if (attribute) return Number(attribute[1]);
  const declared = STYLE_WIDTH.exec(style);
  if (!declared) return 0;
  return Number(declared[1]) * (declared[2]?.toLowerCase() === "pt" ? 4 / 3 : 1);
}

function isCentered(element: Element, style: string): boolean {
  const parent = element.parentElement;
  return (
    element.getAttribute("align")?.toLowerCase() === "center" ||
    AUTO_MARGIN.test(style) ||
    parent?.localName === "center" ||
    parent?.getAttribute("align")?.toLowerCase() === "center"
  );
}

/** Cells painted in one row are one band, so a shaded table header counts once. */
function paintedArea(element: Element): Element {
  const parent = element.parentElement;
  return (element.localName === "td" || element.localName === "th") && parent?.localName === "tr" ? parent : element;
}

/** True when the sender painted and laid out the mail, so recoloring it for dark mode would damage it. */
export function isDesignedMail(root: Element, options: { bodyBackground: string | null; css: string; lightOnly: boolean }): boolean {
  if (options.lightOnly) return true;
  if (options.bodyBackground && paintOf(options.bodyBackground) >= PAINT_COLOR) return true;
  const css = options.css.slice(0, CSS_LIMIT);
  if (LIGHT_ONLY_CSS.test(css) || RESPONSIVE_CSS.test(css) || strongestPaint(backgroundValues(css)) >= PAINT_COLOR) return true;

  const nestedTables = root.querySelector("td table, th table") !== null;
  const painted = new Set<Element>();
  const elements = root.querySelectorAll("*");
  const count = Math.min(elements.length, SCAN_LIMIT);
  for (let index = 0; index < count; index += 1) {
    const element = elements[index];
    if (!element || INLINE.has(element.localName)) continue;
    const style = element.getAttribute("style") ?? "";
    const paint = element.getAttribute("background")
      ? PAINT_IMAGE
      : strongestPaint([element.getAttribute("bgcolor") ?? "", ...backgroundValues(style)]);
    if (paint === PAINT_IMAGE) return true;
    if (paint === PAINT_COLOR) {
      painted.add(paintedArea(element));
      if (painted.size >= PAINTED_BLOCKS) return true;
    }
    const framed = paint !== PAINT_NONE || nestedTables || isCentered(element, style) || element.getAttribute("role") === "presentation";
    if (framed && fixedWidth(element, style) >= LAYOUT_WIDTH) return true;
  }
  return false;
}
