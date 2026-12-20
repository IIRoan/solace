import { decodeHtmlEntities, stripHtmlTags } from "./html-text";
import { ATTRIBUTE_PATTERN, attributeValueOf, readHtmlTree, VOID_TAGS, type HtmlElement } from "./mail-html-tree";
import { decodeMailHtmlEntities } from "./mail-html-entities";
import { getLinkHost, splitTextLinks, stripTrackingParams, TEXT_LINK_LIMIT } from "./mail-links";
import {
  matchKnownTracker,
  normalizeMailImageUrl,
  type EmailTrackerSummary,
} from "./mail-trackers";
import {
  decodeCssEscapes,
  sanitizeUntrustedEmailHtml,
} from "./sanitize-email-html";

export interface ProcessEmailHtmlOptions {
  html: string;
  isDark: boolean;
  blockTrackingPixels: boolean;
  blockRemoteImages?: boolean;
  /** Dark canvas that email whites are translated onto; defaults to the reader canvas. */
  canvasColor?: string;
  /** Takes off the mail's own canvas, border and gutters, because the reader's page frames it. */
  flattenFrame?: boolean;
  /** Returns a replacement href for a link (shown originals go in `title`), or null to keep it. */
  rewriteLink?: (link: { href: string; text: string }) => string | null;
}

export interface BuildEmailHtmlDocumentOptions {
  processedHtml: string;
  isDark: boolean;
  blockRemoteImages: boolean;
  mobileViewport?: boolean;
  /** Page background behind the message; defaults to the reader canvas. */
  canvasColor?: string;
  /** Space between the page's edge and the message; 16px 20px when left out. */
  padding?: string;
  /** Base size for mail that sets none; 14 when left out. */
  fontSize?: number;
}

const DARK_CANVAS = "#1a1a1a";
const DARK_TEXT = "#e0e0e0";
const DARK_SCHEME_PATTERN = /prefers-color-scheme\s*:\s*dark/i;
const DARK_MEDIA_BLOCK_PATTERN =
  /@media[^{]{0,256}prefers-color-scheme\s*:\s*dark[^{]{0,256}\{(?:[^{}]|\{[^{}]*\})*\}/gi;
const SCHEME_FEATURE_PATTERN = /\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)/gi;
const COLOR_DECLARATION_PATTERN =
  /((?:^|[\s;{])(color|background(?:-color|-image)?|border(?:-(?:top|right|bottom|left))?(?:-color)?|outline(?:-color)?)\s*:)([^;}]*)/gi;
const COLOR_TOKEN_PATTERN =
  /url\([^)]*(?:\)|$)|#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|rgba?\([^)]*(?:\)|$)|\b[a-z]+\b/gi;
const STYLE_ATTRIBUTE_VALUE_PATTERN = /(\sstyle\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi;
const COLOR_ATTRIBUTE_VALUE_PATTERN =
  /(\s(bgcolor|color)\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
const MARKUP_TOKEN_PATTERN =
  /<!--[\s\S]*?-->|<(\/?)([a-z][a-z0-9-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>/gi;
const MIN_TEXT_CONTRAST = 4.5;
const NAMED_COLORS: Record<string, [number, number, number]> = {
  white: [255, 255, 255],
  black: [0, 0, 0],
  windowtext: [0, 0, 0],
  whitesmoke: [245, 245, 245],
  gainsboro: [220, 220, 220],
  lightgray: [211, 211, 211],
  lightgrey: [211, 211, 211],
  silver: [192, 192, 192],
  darkgray: [169, 169, 169],
  darkgrey: [169, 169, 169],
  gray: [128, 128, 128],
  grey: [128, 128, 128],
  dimgray: [105, 105, 105],
  dimgrey: [105, 105, 105],
};

type Rgba = [number, number, number, number];

function parseCssColor(token: string): Rgba | null {
  const value = token.toLowerCase();
  const named = NAMED_COLORS[value];
  if (named) return [...named, 1];
  if (value.startsWith("#")) {
    const hex = value.length <= 5 ? value.slice(1).replace(/./g, "$&$&") : value.slice(1);
    const channels = hex.match(/../g)?.map((pair) => Number.parseInt(pair, 16)) ?? [];
    const [r = 0, g = 0, b = 0, a = 255] = channels;
    return [r, g, b, a / 255];
  }
  const parts = value.match(/^rgba?\(([^)]*)\)$/)?.[1]?.split(/[\s,/]+/).filter(Boolean);
  if (!parts || parts.length < 3) return null;
  const channel = (part: string, scale: number) =>
    part.endsWith("%") ? (Number.parseFloat(part) / 100) * scale : Number.parseFloat(part);
  const rgba: Rgba = [
    channel(parts[0] ?? "", 255),
    channel(parts[1] ?? "", 255),
    channel(parts[2] ?? "", 255),
    parts[3] === undefined ? 1 : channel(parts[3], 1),
  ];
  return rgba.every(Number.isFinite) ? rgba : null;
}

function toLinear(channel: number): number {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function fromLinear(value: number): number {
  const encoded = value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, encoded)) * 255);
}

function toOklab(r: number, g: number, b: number): [number, number, number] {
  const [lr, lg, lb] = [toLinear(r), toLinear(g), toLinear(b)];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function fromOklab(lightness: number, a: number, b: number): [number, number, number] {
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

type Rgb = [number, number, number];

const WHITE: Rgb = [255, 255, 255];
const CANVAS_LIGHTNESS = toOklab(...(parseCssColor(DARK_CANVAS)?.slice(0, 3) as Rgb))[0];
const TEXT_LIGHTNESS = toOklab(...(parseCssColor(DARK_TEXT)?.slice(0, 3) as Rgb))[0];

function formatColor([r, g, b]: Rgb, alpha: number): string {
  if (alpha < 1) return `rgba(${r}, ${g}, ${b}, ${Number(alpha.toFixed(3))})`;
  return `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

function contrastRatio(first: Rgb, second: Rgb): number {
  const luminance = ([r, g, b]: Rgb) => 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
  const [light, dark] = [luminance(first), luminance(second)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

/** White lands on the dark canvas and black on the dark text color; hue is kept. */
function invertLightness(rgb: Rgb, canvasLightness = CANVAS_LIGHTNESS): Rgb {
  const [lightness, a, b] = toOklab(...rgb);
  const inverted = canvasLightness + (1 - lightness) * (TEXT_LIGHTNESS - canvasLightness);
  const chroma = lightness > 0 ? Math.min(1, inverted / lightness) : 1;
  return fromOklab(inverted, a * chroma, b * chroma);
}

function canvasLightnessOf(canvas: string | undefined): number {
  const rgb = canvas ? opaqueColor(canvas) : null;
  return rgb ? toOklab(...rgb)[0] : CANVAS_LIGHTNESS;
}

function opaqueColor(token: string): Rgb | null {
  const rgba = parseCssColor(token);
  return rgba && rgba[3] >= 0.5 ? [rgba[0], rgba[1], rgba[2]] : null;
}

/** Translates a background or border color for the dark reader. */
export function darkenCssColor(token: string, canvasLightness = CANVAS_LIGHTNESS): string {
  const rgba = parseCssColor(token);
  return rgba ? formatColor(invertLightness([rgba[0], rgba[1], rgba[2]], canvasLightness), rgba[3]) : token;
}

/** Translates a text color, then walks its lightness away from the translated background until it reaches AA contrast. */
export function darkenTextColor(
  token: string,
  background = "#ffffff",
  canvasLightness = CANVAS_LIGHTNESS,
): string {
  const rgba = parseCssColor(token);
  if (!rgba) return token;
  const darkBackground = invertLightness(opaqueColor(background) ?? WHITE, canvasLightness);
  const inverted = invertLightness([rgba[0], rgba[1], rgba[2]], canvasLightness);
  if (contrastRatio(inverted, darkBackground) >= MIN_TEXT_CONTRAST) return formatColor(inverted, rgba[3]);
  const [lightness, a, b] = toOklab(...inverted);
  const step = contrastRatio(WHITE, darkBackground) >= contrastRatio([0, 0, 0], darkBackground) ? 0.02 : -0.02;
  let candidate = inverted;
  for (let next = lightness + step; next >= 0 && next <= 1; next += step) {
    candidate = fromOklab(next, a, b);
    if (contrastRatio(candidate, darkBackground) >= MIN_TEXT_CONTRAST) break;
  }
  return formatColor(candidate, rgba[3]);
}

function darkenCssColors(css: string, background: string, canvasLightness: number): string {
  return css.replace(
    COLOR_DECLARATION_PATTERN,
    (_match, prefix: string, property: string, value: string) =>
      prefix +
      value.replace(COLOR_TOKEN_PATTERN, (token) => {
        if (token.toLowerCase().startsWith("url(")) return token;
        return property.toLowerCase() === "color"
          ? darkenTextColor(token, background, canvasLightness)
          : darkenCssColor(token, canvasLightness);
      }),
  );
}

function attributeValue(double?: string, single?: string, bare?: string): string {
  return decodeHtmlEntities(double ?? single ?? bare ?? "").trim();
}

function declaredBackground(attributes: string): string | null {
  for (const [, , name = "", ...value] of attributes.matchAll(COLOR_ATTRIBUTE_VALUE_PATTERN)) {
    const token = attributeValue(...value);
    if (name.toLowerCase() === "bgcolor" && opaqueColor(token)) return token;
  }
  for (const [, , double, single] of attributes.matchAll(STYLE_ATTRIBUTE_VALUE_PATTERN)) {
    for (const [, , property = "", value = ""] of attributeValue(double, single).matchAll(COLOR_DECLARATION_PATTERN)) {
      if (!property.toLowerCase().startsWith("background")) continue;
      const token = value.match(COLOR_TOKEN_PATTERN)?.find((candidate) => opaqueColor(candidate));
      if (token) return token;
    }
  }
  return null;
}

function darkenTagColors(tag: string, background: string, canvasLightness: number): string {
  return tag
    .replace(STYLE_ATTRIBUTE_VALUE_PATTERN, (_match, prefix: string, double?: string, single?: string) =>
      double !== undefined
        ? `${prefix}"${darkenCssColors(double, background, canvasLightness)}"`
        : `${prefix}'${darkenCssColors(single ?? "", background, canvasLightness)}'`,
    )
    .replace(
      COLOR_ATTRIBUTE_VALUE_PATTERN,
      (_match, prefix: string, name: string, double?: string, single?: string, bare?: string) => {
        const token = attributeValue(double, single, bare);
        const darkened =
          name.toLowerCase() === "bgcolor"
            ? darkenCssColor(token, canvasLightness)
            : darkenTextColor(token, background, canvasLightness);
        return `${prefix}"${darkened}"`;
      },
    );
}

/** Tracks the background each element paints on so text is translated against it; images keep their own plates. */
function darkenEmailColors(html: string, canvasLightness: number): string {
  const open: { name: string; background: string }[] = [];
  return html
    .replace(STYLE_BLOCK_PATTERN, (block, css: string) => block.replace(css, () => darkenCssColors(css, "#ffffff", canvasLightness)))
    .replace(
      MARKUP_TOKEN_PATTERN,
      (token, closing: string | undefined, rawName: string | undefined, attributes = "", selfClosing = "") => {
        if (!rawName) return token;
        const name = rawName.toLowerCase();
        if (closing) {
          let index = open.length - 1;
          while (index >= 0 && open[index]?.name !== name) index -= 1;
          if (index >= 0) open.length = index;
          return token;
        }
        if (name === "img") return token;
        const background = declaredBackground(attributes) ?? open.at(-1)?.background ?? "#ffffff";
        if (!VOID_TAGS.has(name) && !selfClosing) open.push({ name, background });
        return darkenTagColors(token, background, canvasLightness);
      },
    );
}

export function processEmailHtml(options: ProcessEmailHtmlOptions): string {
  return processEmailHtmlInternal(options);
}

/** `onBlockedTracker` gets the host of each remote tracker removed: a known endpoint of any size, or a tiny remote image. */
function processEmailHtmlInternal(
  {
    html,
    isDark,
    blockTrackingPixels,
    blockRemoteImages = false,
    canvasColor,
    flattenFrame = false,
    rewriteLink,
  }: ProcessEmailHtmlOptions,
  onBlockedTracker?: (host: string) => void,
): string {
  // The transforms below run on sanitized markup, where every `<` starts a closed tag, so hostile input cannot make their regexes quadratic.
  let processed = sanitizeUntrustedEmailHtml(extractBodyHtml(html), { profile: "reader" });

  if (blockTrackingPixels || blockRemoteImages) {
    processed = processed.replace(IMG_TAG_PATTERN, (tag, attributes: string) => {
      const src = attributeValueOf(attributes, "src");
      if (blockTrackingPixels) {
        const knownHost = matchKnownTracker(src);
        if (knownHost || isTrackingPixelTag(tag)) {
          const host = knownHost ?? (isRemoteUrl(src) ? getLinkHost(normalizeMailImageUrl(src)) : null);
          if (host) onBlockedTracker?.(host);
          return "";
        }
      }
      if (blockRemoteImages && isRemoteUrl(src)) return "";
      return tag;
    });
  }

  if (blockTrackingPixels) {
    processed = stripMarkupCssTrackers(processed, onBlockedTracker);
  }

  processed = rewriteEmailAnchors(linkifyEmailText(processed), rewriteLink);

  const keepsOwnDarkColors = isDark && DARK_SCHEME_PATTERN.test(html);
  if (flattenFrame) processed = flattenEmailFrame(dropViewportHeights(processed), keepsOwnDarkColors);

  if (isDark && !keepsOwnDarkColors && !onBlockedTracker) {
    processed = darkenEmailColors(processed, canvasLightnessOf(canvasColor));
  } else if (!isDark) {
    processed = processed.replace(DARK_MEDIA_BLOCK_PATTERN, "");
  }

  let unresolved: string;
  do {
    unresolved = processed;
    processed = unresolved.replace(STYLE_BLOCK_PATTERN, (block) => resolveSchemeQueries(block, isDark));
  } while (processed !== unresolved);

  // Always last: nothing after this point may reintroduce untrusted markup.
  return sanitizeUntrustedEmailHtml(processed, { profile: "reader" });
}

/** The media query follows the system, which need not match the app's theme. */
function resolveSchemeQueries(css: string, isDark: boolean): string {
  return css.replace(SCHEME_FEATURE_PATTERN, (_feature, scheme: string) =>
    (scheme.toLowerCase() === "dark") === isDark ? "(min-width:0px)" : "(max-width:0px)",
  );
}

type FrameElement = Pick<HtmlElement, "name" | "attributes">;
type FrameRule = { selectors: string[]; declarations: string; dark: boolean };

const FRAME_TAGS = new Set(["table", "tbody", "tr", "td", "div", "center", "section", "main", "article"]);
const UNSTYLED_FRAME = "background:none!important;border:0!important;border-spacing:0!important;border-radius:0!important;box-shadow:none!important;margin:0!important;padding:0!important;width:100%!important;min-width:0!important;max-width:none!important;height:auto!important;min-height:0!important";
const VIEWPORT_HEIGHT_PATTERN = /\b[\d.]+[dsl]?v(?:h|b|min|max)\b/gi;
const BACKGROUND_DECLARATION_PATTERN = /(?:^|[\s;])background(?:-color|-image)?\s*:\s*([^;]*)/gi;

/** The frame grows to its content, so a height taken from the frame would grow it again. */
function dropViewportHeights(html: string): string {
  const drop = (css: string) => css.replace(VIEWPORT_HEIGHT_PATTERN, "auto");
  let previous: string;
  let current = html;
  do {
    previous = current;
    current = previous.replace(STYLE_BLOCK_PATTERN, (block, css: string) => block.replace(css, () => drop(css)));
  } while (current !== previous);
  return current.replace(STYLE_ATTRIBUTE_VALUE_PATTERN, (attribute) => drop(attribute));
}

/** Flat list of style rules; only dark-scheme media blocks are entered, and every step moves forward so hostile CSS stays linear. */
function readFrameRules(css: string, dark = false): FrameRule[] {
  const rules: FrameRule[] = [];
  let index = 0;
  for (;;) {
    const open = css.indexOf("{", index);
    if (open === -1) return rules;
    const prelude = (css.slice(index, open).split(";").at(-1) ?? "").trim();
    let close = css.indexOf("}", open);
    if (prelude.startsWith("@")) {
      let depth = 1;
      for (close = open + 1; close < css.length && depth > 0; close += 1) {
        if (css[close] === "{") depth += 1;
        else if (css[close] === "}") depth -= 1;
      }
      if (!dark && DARK_SCHEME_PATTERN.test(prelude)) rules.push(...readFrameRules(css.slice(open + 1, close - 1), true));
      index = close;
      continue;
    }
    if (close === -1) return rules;
    rules.push({ selectors: prelude.toLowerCase().split(","), declarations: css.slice(open + 1, close), dark });
    index = close + 1;
  }
}

/** Ancestors are ignored, so a rule counts as soon as its last simple selector fits. */
function frameSelectorMatches(selector: string, name: string, classes: ReadonlySet<string>): boolean {
  const compound = selector.trim().split(/[\s>+~]+/).at(-1) ?? "";
  const parts = compound.match(/^([a-z][a-z0-9]*)?((?:\.[\w-]+)*)$/);
  if (!parts || !compound) return false;
  if (parts[1] && parts[1] !== name) return false;
  return (parts[2] ?? "").split(".").filter(Boolean).every((wanted) => classes.has(wanted));
}

/** What an element declares, weakest first. */
function frameDeclarations(element: FrameElement, rules: readonly FrameRule[]): string[] {
  const classes = new Set(attributeValueOf(element.attributes, "class").toLowerCase().split(/\s+/).filter(Boolean));
  const matching = rules.filter((rule) => rule.selectors.some((selector) => frameSelectorMatches(selector, element.name, classes)));
  const ranked = (dark: boolean, important: boolean) =>
    matching.filter((rule) => rule.dark === dark && /!\s*important/i.test(rule.declarations) === important).map((rule) => rule.declarations);
  const bgcolor = attributeValueOf(element.attributes, "bgcolor");
  return [
    bgcolor ? `background:${bgcolor}` : "",
    ...ranked(false, false),
    ...ranked(true, false),
    attributeValueOf(element.attributes, "style"),
    ...ranked(false, true),
    ...ranked(true, true),
  ];
}

/** The color an element paints, null for none, or "unknown" for an image or a color this cannot read. */
function frameBackground(element: FrameElement, rules: readonly FrameRule[]): string | null {
  if (attributeValueOf(element.attributes, "background").trim()) return "unknown";
  let background: string | null = null;
  for (const declarations of frameDeclarations(element, rules)) {
    for (const [, declared = ""] of declarations.matchAll(BACKGROUND_DECLARATION_PATTERN)) {
      const value = declared.replace(/!\s*important/i, "").trim();
      if (!value) continue;
      if (/url\(|gradient\(|image-set\(/i.test(value)) return "unknown";
      const color = value.match(COLOR_TOKEN_PATTERN)?.find((token) => parseCssColor(token));
      if (color) background = opaqueColor(color) ? color : "unknown";
      else if (!/^(?:none|transparent|inherit|initial|unset|0)\b/i.test(value)) return "unknown";
    }
  }
  return background;
}

function isHiddenFrameElement(element: FrameElement, rules: readonly FrameRule[]): boolean {
  return frameDeclarations(element, rules).some((declarations) =>
    /(?:^|[\s;])(?:display\s*:\s*none|mso-hide\s*:\s*all|max-height\s*:\s*0(?:px)?\s*(?:;|!|$))/i.test(declarations),
  );
}

/** A near-white canvas (near-black for mail with its own dark colors) gives way to the page; any other color becomes the page's. */
function flattenEmailFrame(html: string, keepsOwnDarkColors: boolean): string {
  const css = [...html.matchAll(STYLE_BLOCK_PATTERN)].map((block) => block[1] ?? "").join("\n").replace(/\/\*[\s\S]*?(?:\*\/|$)/g, "");
  const rules = readFrameRules(css).filter((rule) => keepsOwnDarkColors || !rule.dark);
  const bodyBackground = frameBackground({ name: "body", attributes: "" }, rules);
  if (bodyBackground === "unknown") return html;

  let canvas = bodyBackground;
  let frame = readHtmlTree(html);
  const wrappers: HtmlElement[] = [];
  while (!frame.hasText) {
    const visible = frame.children.filter(
      (child) => child.name !== "style" && child.name !== "br" && !isHiddenFrameElement(child, rules),
    );
    const only = visible[0];
    if (visible.length !== 1 || !only || !FRAME_TAGS.has(only.name)) break;
    const background = frameBackground(only, rules);
    if (background === "unknown") break;
    canvas = background ?? canvas;
    wrappers.push(only);
    frame = only;
  }

  const rgb = canvas ? opaqueColor(canvas) : null;
  const [lightness, a, b] = rgb ? toOklab(...rgb) : [keepsOwnDarkColors ? 0 : 1, 0, 0];
  const blends = Math.hypot(a, b) <= 0.025 && (keepsOwnDarkColors ? lightness <= 0.36 : lightness >= 0.93);
  if (!blends && keepsOwnDarkColors) return html;

  let out = "";
  let last = 0;
  for (const wrapper of wrappers) {
    const style = attributeValueOf(wrapper.attributes, "style");
    const attributes = wrapper.attributes.replace(/\sstyle\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+)/i, "");
    out += `${html.slice(last, wrapper.start)}<${wrapper.name}${attributes} style="${escapeAttributeValue(style ? `${style};${UNSTYLED_FRAME}` : UNSTYLED_FRAME)}">`;
    last = wrapper.contentStart;
  }
  out += html.slice(last);
  return `${out}<style>html body{background:${blends ? "transparent" : canvas}!important}</style>`;
}

const ANCHOR_TAG_PATTERN =
  /<(\/?)a((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*\/?>/gi;
const LINK_TEXT_MAX_LENGTH = 512;
const LINK_TITLE_MAX_LENGTH = 200;

function escapeAttributeValue(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Browsers keep `&name=` literal inside attributes, so a query key such as `&tab=` must not decode to a tab. */
function decodeAttributeUrl(raw: string): string {
  return decodeHtmlEntities(raw.replace(/&(?=[a-z]+[=0-9])/gi, "&amp;"));
}

function linkText(html: string): string {
  return decodeHtmlEntities(stripHtmlTags(html)).replace(/\s+/g, " ").trim().slice(0, LINK_TEXT_MAX_LENGTH);
}

type EmailLinkRewrite = ProcessEmailHtmlOptions["rewriteLink"];

/** Tracking parameters always go; a rewrite also moves the original href into `title`, since hover would show only the replacement. */
function rewriteAnchorAttributes(
  attributes: string,
  readText: () => string,
  rewriteLink: EmailLinkRewrite,
): string | null {
  const parsed = [...attributes.matchAll(ATTRIBUTE_PATTERN)].map((attribute) => ({
    name: (attribute[1] ?? "").toLowerCase(),
    value: decodeAttributeUrl(attribute[2] ?? attribute[3] ?? attribute[4] ?? ""),
  }));
  const href = parsed.find((attribute) => attribute.name === "href")?.value;
  if (href === undefined) return null;
  const stripped = stripTrackingParams(href);
  const replacement = rewriteLink ? rewriteLink({ href: stripped, text: readText() }) : null;
  if (replacement === null && stripped === href) return null;
  const rewritten = replacement === null
    ? parsed.map((attribute) => (attribute.name === "href" ? { name: "href", value: stripped } : attribute))
    : [
        ...parsed.filter((attribute) => attribute.name !== "href" && attribute.name !== "title"),
        { name: "href", value: replacement },
        { name: "title", value: stripped.slice(0, LINK_TITLE_MAX_LENGTH) },
      ];
  return rewritten
    .map((attribute) => ` ${attribute.name}="${escapeAttributeValue(attribute.value)}"`)
    .join("");
}

const UNLINKED_TEXT_TAGS = new Set(["a", "button", "option", "script", "select", "style", "textarea", "title"]);

function linkifyTextRun(html: string, maxLinks: number): { html: string; links: number } {
  const parts = splitTextLinks(decodeMailHtmlEntities(html), maxLinks);
  const links = parts.filter((part) => part.href).length;
  if (links === 0) return { html, links };
  const linked = parts
    .map(({ text, href }) =>
      href ? `<a href="${escapeAttributeValue(href)}">${escapeAttributeValue(text)}</a>` : escapeAttributeValue(text),
    )
    .join("");
  return { html: linked, links };
}

/** Addresses written as plain text become links, so they reach the same link checks as the sender's own anchors. */
function linkifyEmailText(html: string): string {
  let out = "";
  let last = 0;
  let unlinkedDepth = 0;
  let budget = TEXT_LINK_LIMIT;
  const linkify = (text: string) => {
    if (unlinkedDepth > 0 || budget === 0) return text;
    const run = linkifyTextRun(text, budget);
    budget -= run.links;
    return run.html;
  };
  for (const match of html.matchAll(MARKUP_TOKEN_PATTERN)) {
    out += linkify(html.slice(last, match.index)) + match[0];
    last = match.index + match[0].length;
    const name = match[2]?.toLowerCase();
    if (name && UNLINKED_TEXT_TAGS.has(name) && !match[4]) {
      unlinkedDepth = Math.max(0, unlinkedDepth + (match[1] ? -1 : 1));
    }
  }
  return out + linkify(html.slice(last));
}

/** One scan records every anchor tag and link text runs to the next one, so an unclosed `<a>` cannot make this quadratic. */
function rewriteEmailAnchors(html: string, rewriteLink: EmailLinkRewrite): string {
  const tags = [...html.matchAll(ANCHOR_TAG_PATTERN)];
  let out = "";
  let last = 0;
  tags.forEach((match, index) => {
    out += html.slice(last, match.index);
    last = match.index + match[0].length;
    const textEnd = tags[index + 1]?.index ?? html.length;
    const textStart = last;
    const attributes = match[1]
      ? null
      : rewriteAnchorAttributes(match[2] ?? "", () => linkText(html.slice(textStart, textEnd)), rewriteLink);
    out += attributes === null ? match[0] : `<a${attributes}>`;
  });
  return out + html.slice(last);
}

/** Remote images are allowed only once the user opted in for this message or sender. */
export function buildEmailContentSecurityPolicy(allowRemoteImages: boolean): string {
  const imgSrc = allowRemoteImages ? "data: blob: cid: https: http:" : "data: blob: cid:";
  return [
    "default-src 'none'",
    "script-src 'none'",
    `img-src ${imgSrc}`,
    "style-src 'unsafe-inline'",
    "font-src data:",
    "connect-src 'none'",
    "media-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
}

export function buildEmailHtmlDocument({
  processedHtml,
  isDark,
  blockRemoteImages,
  mobileViewport,
  canvasColor,
  padding = "16px 20px",
  fontSize = 14,
}: BuildEmailHtmlDocumentOptions): string {
  const csp = `<meta http-equiv="Content-Security-Policy" content="${buildEmailContentSecurityPolicy(!blockRemoteImages)}">`;
  const scheme = isDark ? "dark" : "light";
  const bg = canvasColor ?? (isDark ? DARK_CANVAS : "#fff");
  const fg = isDark ? DARK_TEXT : "#111";
  const linkColor = isDark ? "#8ab4f8" : "#2563eb";
  const quoteBorder = isDark ? "#444" : "#d4d4d4";
  const quoteColor = isDark ? "#9aa0a6" : "#666";
  // Lock in-page pinch zoom on native — the message ScrollView owns zoom/pan so
  // WKWebView/Android WebView cannot steal the gesture with scroll disabled.
  const viewport = mobileViewport
    ? `<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">`
    : "";
  // break-word (not anywhere / word-break:break-word): break only over-long tokens, and keep each word's min-content width so table columns are not crushed to a single character (vertical "Qty"/"Total" / stacked €960.00).
  // Inline and important, so a mail's own body or div rule cannot move the message off the page's padding.
  const content = `<div style="display:flow-root!important;margin:0!important;padding:${padding}!important">${processedHtml}</div>`;
  // A mail's own color scheme would follow the system instead of the app's theme and paint an opaque canvas.
  const pageStyles = `<style>html:root{color-scheme:${scheme}!important}html,html body{${mobileViewport ? "" : "width:auto!important;"}min-width:0!important;max-width:none!important;height:auto!important;min-height:0!important;margin:0!important;padding:0!important}html{overflow:${mobileViewport ? "hidden" : "auto hidden"}!important}html body{overflow:visible!important}</style>`;
  const layoutStyles = `table{max-width:100%;table-layout:auto}td,th{overflow-wrap:break-word;word-break:normal}pre{white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;max-width:100%}`;
  const richTextStyles = `ul,ol{margin:0 0 1em;padding-left:1.5em}ul{list-style-type:disc}ol{list-style-type:decimal}li{margin:0.25em 0}li>p{margin:0}blockquote{margin:0 0 1em;padding-left:12px;border-left:3px solid ${quoteBorder};color:${quoteColor}}a{color:${linkColor};text-decoration:underline}u{text-decoration:underline}s,strike,del{text-decoration:line-through}strong,b{font-weight:600}em,i{font-style:italic}`;

  return `<!DOCTYPE html><html><head><meta charset="utf-8">${viewport}<meta name="color-scheme" content="${scheme}">${csp}<meta name="referrer" content="no-referrer"><base target="_blank"><style>*{box-sizing:border-box}html,body{margin:0;padding:0;color-scheme:${scheme}}body{background:${bg};font-family:system-ui,-apple-system,"Helvetica Neue",sans-serif;font-size:${fontSize}px;line-height:1.6;color:${fg};overflow-wrap:break-word}img{max-width:100%;height:auto}${layoutStyles}${richTextStyles}p{margin:0 0 1em}p:last-child{margin:0}p:has(+style:last-child){margin:0}</style></head><body>${content}${pageStyles}</body></html>`;
}

const elementPatterns = {
  body: /<body\b[^<>]*>/i,
  head: /<head\b[^<>]*>/i,
};

/** Content of the first `name` element, found with bounded scans because this runs on unsanitized mail. */
function elementContent(html: string, lowerHtml: string, name: keyof typeof elementPatterns): string | null {
  const open = elementPatterns[name].exec(html);
  if (!open) return null;
  const start = open.index + open[0].length;
  const end = lowerHtml.indexOf(`</${name}`, start);
  return end === -1 ? null : html.slice(start, end);
}

function extractBodyHtml(html: string): string {
  const lowerHtml = html.toLowerCase();
  const body = elementContent(html, lowerHtml, "body");
  if (body === null) return html;

  const headStyles =
    elementContent(html, lowerHtml, "head")?.match(/<style\b[^<>]*>[\s\S]*?(?:<\/style\s*>|$)/gi) ?? [];
  return headStyles.join("") + body;
}

function isRemoteUrl(value: string): boolean {
  return /^https?:/i.test(normalizeMailImageUrl(value));
}

/** `@import` and `@font-face` stay blocked by the style-src/font-src policy, so only image URLs count. */
function cssHasRemoteUrl(css: string): boolean {
  const normalized = decodeCssEscapes(css)
    .replace(/@import[^;]*;?/gi, "")
    .replace(/@font-face\s*\{[^}]*(?:\}|$)/gi, "");
  for (const match of normalized.matchAll(CSS_URL_PATTERN)) {
    if (isRemoteUrl(match[1] ?? match[2] ?? match[3] ?? "")) return true;
  }
  for (const imageSet of normalized.matchAll(CSS_IMAGE_SET_PATTERN)) {
    for (const match of (imageSet[1] ?? "").matchAll(CSS_STRING_PATTERN)) {
      if (isRemoteUrl(match[1] ?? match[2] ?? "")) return true;
    }
  }
  return false;
}

const STYLE_BLOCK_PATTERN = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
const CSS_URL_PATTERN = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*(?:\)|$)/gi;
const CSS_IMAGE_SET_PATTERN = /image-set\(([^)]*)(?:\)|$)/gi;
const CSS_STRING_PATTERN = /"([^"]*)"|'([^']*)'/g;

/** Known trackers in `url()`/`image-set()` become `none`, read with escapes decoded as the browser fetches them; untouched CSS is returned as is. */
function stripCssTrackers(css: string, onBlockedTracker?: (host: string) => void): string {
  let found = false;
  const strip = (token: string, url: string): string => {
    const host = matchKnownTracker(url);
    if (!host) return token;
    found = true;
    onBlockedTracker?.(host);
    return "none";
  };
  const stripped = decodeCssEscapes(css)
    .replace(CSS_URL_PATTERN, (token, double?: string, single?: string, bare?: string) => strip(token, double ?? single ?? bare ?? ""))
    .replace(CSS_IMAGE_SET_PATTERN, (imageSet) =>
      imageSet.replace(CSS_STRING_PATTERN, (token, double?: string, single?: string) => strip(token, double ?? single ?? "")),
    );
  // Decoding can turn `\3c ` back into `<`, which must not reach markup as a tag.
  return found ? stripped.replace(/</g, "\\3c ") : css;
}
const IMG_TAG_PATTERN =
  /<img\b((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*\/?>/gi;
const TAG_PATTERN =
  /<([a-z][a-z0-9-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*\/?>/gi;
const BACKGROUND_ATTRIBUTE_TAGS = new Set([
  "table", "thead", "tbody", "tfoot", "tr", "td", "th",
]);

/** Repeats until stable, so no rewrite can leave a tracker that another pass would still find. */
function stripMarkupCssTrackers(html: string, onBlockedTracker?: (host: string) => void): string {
  let previous: string;
  let current = html;
  do {
    previous = current;
    current = stripMarkupCssTrackersOnce(previous, onBlockedTracker);
  } while (current !== previous);
  return current;
}

function stripMarkupCssTrackersOnce(html: string, onBlockedTracker?: (host: string) => void): string {
  let previous: string;
  let current = html;
  do {
    previous = current;
    current = previous.replace(STYLE_BLOCK_PATTERN, (block, css: string) =>
      block.replace(css, () => stripCssTrackers(css, onBlockedTracker)),
    );
  } while (current !== previous);
  return current
    .replace(TAG_PATTERN, (tag, name: string, attributes: string) => {
      let changed = false;
      const kept = [...attributes.matchAll(ATTRIBUTE_PATTERN)].flatMap((attribute) => {
        const attributeName = (attribute[1] ?? "").toLowerCase();
        const value = decodeHtmlEntities(attribute[2] ?? attribute[3] ?? attribute[4] ?? "");
        const knownHost =
          attributeName === "background" && BACKGROUND_ATTRIBUTE_TAGS.has(name.toLowerCase()) ? matchKnownTracker(value) : null;
        if (knownHost) {
          onBlockedTracker?.(knownHost);
          changed = true;
          return [];
        }
        const css = attributeName === "style" ? stripCssTrackers(value, onBlockedTracker) : value;
        if (css === value) return [` ${attribute[0]}`];
        changed = true;
        return [` style="${escapeAttributeValue(css)}"`];
      });
      return changed ? `<${name}${kept.join("")}>` : tag;
    });
}

function sanitizedHtmlHasRemoteContent(html: string): boolean {
  for (const block of html.matchAll(STYLE_BLOCK_PATTERN)) {
    if (cssHasRemoteUrl(block[1] ?? "")) return true;
  }
  const markup = html.replace(STYLE_BLOCK_PATTERN, "");
  for (const [, rawName = "", rawAttributes = ""] of markup.matchAll(TAG_PATTERN)) {
    const tag = rawName.toLowerCase();
    for (const attribute of rawAttributes.matchAll(ATTRIBUTE_PATTERN)) {
      const name = (attribute[1] ?? "").toLowerCase();
      const value = decodeHtmlEntities(attribute[2] ?? attribute[3] ?? attribute[4] ?? "");
      if (name === "src" && tag === "img" && isRemoteUrl(value)) return true;
      if (name === "background" && BACKGROUND_ATTRIBUTE_TAGS.has(tag) && isRemoteUrl(value)) {
        return true;
      }
      if (name === "style" && cssHasRemoteUrl(value)) return true;
    }
  }
  return false;
}

/** One sanitize pass: whether the message would fetch http(s) content once allowed, and the trackers that stay blocked regardless. */
export function analyzeEmailHtml(
  options: Omit<ProcessEmailHtmlOptions, "blockRemoteImages" | "rewriteLink">,
): { hasRemoteContent: boolean; trackers: EmailTrackerSummary } {
  if (!options.html.trim()) return { hasRemoteContent: false, trackers: { count: 0, hosts: [] } };
  const hosts: string[] = [];
  const processed = processEmailHtmlInternal({ ...options, blockRemoteImages: false }, (host) => hosts.push(host));
  return {
    hasRemoteContent: sanitizedHtmlHasRemoteContent(processed),
    trackers: { count: hosts.length, hosts: [...new Set(hosts)].sort() },
  };
}

function isTrackingPixelTag(tag: string): boolean {
  const width = parseCssSize(getAttribute(tag, "width")) ?? parseStyleSize(tag, "width");
  const height = parseCssSize(getAttribute(tag, "height")) ?? parseStyleSize(tag, "height");

  if (width == null && height == null) return false;
  return (width != null && width > 0 && width <= 2) || (height != null && height > 0 && height <= 2);
}

function attributePattern(name: string): RegExp {
  return new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
}

const attributePatterns = {
  width: attributePattern("width"),
  height: attributePattern("height"),
  style: attributePattern("style"),
};

function getAttribute(tag: string, name: keyof typeof attributePatterns): string | null {
  const match = tag.match(attributePatterns[name]);
  return match?.[1] ?? match?.[2] ?? match?.[3] ?? null;
}

function sizePattern(name: string): RegExp {
  return new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([0-9.]+)\\s*(?:px)?`, "i");
}

const sizePatterns = {
  width: sizePattern("width"),
  height: sizePattern("height"),
};

function parseStyleSize(tag: string, prop: keyof typeof sizePatterns): number | null {
  const style = getAttribute(tag, "style");
  if (!style) return null;

  const match = style.match(sizePatterns[prop]);
  return parseCssSize(match?.[1] ?? null);
}

function parseCssSize(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
}
