import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "@jest/globals";

type Rgba = [number, number, number, number];
type Vars = Record<string, string>;

const REPO = join(__dirname, "../../../..");
const WEB_CSS = readFileSync(join(REPO, "apps/web/app/globals.css"), "utf8");
const MAIL_CSS = readFileSync(join(REPO, "packages/ui/src/solace/theme.css"), "utf8");

function encode(linear: number): number {
  const x = Math.min(1, Math.max(0, linear));
  return x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
}

function oklchToRgba(l: number, c: number, h: number, alpha: number): Rgba {
  const rad = (h * Math.PI) / 180;
  return oklabToRgba([l, c * Math.cos(rad), c * Math.sin(rad)], alpha);
}

type Oklab = [number, number, number];

function oklabToRgba([l, a, b]: Oklab, alpha = 1): Rgba {
  const lc = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const mc = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const sc = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    encode(4.0767416621 * lc - 3.3077115913 * mc + 0.2309699292 * sc),
    encode(-1.2684380046 * lc + 2.6097574011 * mc - 0.3413193965 * sc),
    encode(-0.0041960863 * lc - 0.7034186147 * mc + 1.707614701 * sc),
    alpha,
  ];
}

function rgbaToOklab([r, g, b]: Rgba): Oklab {
  const [lr, lg, lb] = [r, g, b].map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as Oklab;
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ];
}

function parseColor(raw: string, vars: Vars): Rgba {
  const value = raw.trim();
  const ref = value.match(/^var\((--[\w-]+)\)$/);
  if (ref?.[1]) return parseColor(resolve(vars, ref[1]), vars);
  const oklch = value.match(/^oklch\(([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)$/);
  if (oklch) return oklchToRgba(Number(oklch[1]), Number(oklch[2]), Number(oklch[3]), oklch[4] ? Number(oklch[4]) : 1);
  const hex = value.match(/^#([0-9a-f]{6})$/i);
  if (hex?.[1]) {
    const n = parseInt(hex[1], 16);
    return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1];
  }
  const rgb = value.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/);
  if (rgb) return [Number(rgb[1]) / 255, Number(rgb[2]) / 255, Number(rgb[3]) / 255, rgb[4] ? Number(rgb[4]) : 1];
  throw new Error(`Unparseable color ${value}`);
}

function resolve(vars: Vars, name: string): string {
  const value = vars[name];
  if (value === undefined) throw new Error(`Undefined token ${name}`);
  return value;
}

function block(css: string, selector: RegExp): Vars {
  const match = selector.exec(css);
  if (!match) throw new Error(`Missing block ${selector}`);
  const start = css.indexOf("{", match.index);
  let depth = 0;
  let end = start;
  for (; end < css.length; end++) {
    if (css[end] === "{") depth++;
    else if (css[end] === "}" && --depth === 0) break;
  }
  const vars: Vars = {};
  for (const [, name, value] of css.slice(start + 1, end).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    if (name && value) vars[name] = value.replace(/\s+/g, " ").trim();
  }
  return vars;
}

function composite(fg: Rgba, bg: Rgba): Rgba {
  return [0, 1, 2].map((i) => (fg[i] ?? 0) * fg[3] + (bg[i] ?? 0) * (1 - fg[3])).concat(1) as Rgba;
}

function luminance([r, g, b]: Rgba): number {
  const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrast(vars: Vars, fg: string, bg: string, page: string): number {
  const base = parseColor(resolve(vars, page), vars);
  const background = composite(parseColor(resolve(vars, bg), vars), base);
  const foreground = composite(parseColor(resolve(vars, fg), vars), background);
  return ratio(foreground, background);
}

function ratio(foreground: Rgba, background: Rgba): number {
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

const webLight = block(WEB_CSS, /^:root\s*\{/m);
const webDark = { ...webLight, ...block(WEB_CSS, /^\.dark\s*\{/m) };
const mailLightBlock = block(MAIL_CSS, /^html:has\(\[data-solace\]/m);
const mailLight = { ...webLight, ...mailLightBlock };
const mailDark = { ...webDark, ...mailLightBlock, ...block(MAIL_CSS, /^html\.dark:has/m) };

const EVENTS = ["sky", "violet", "orange", "rose", "emerald", "red", "cyan", "lime", "amber", "indigo", "pink", "teal"];
const SURFACES = ["--background", "--card", "--popover", "--muted"];

const WEB_TEXT: Array<[string, string[]]> = [
  ["--foreground", ["--background", "--card", "--popover"]],
  ["--muted-foreground", [...SURFACES, "--hover", "--input"]],
  ["--accent", [...SURFACES, "--hover"]],
  ["--accent-foreground", ["--accent"]],
  ["--secondary-foreground", ["--secondary"]],
  ["--hover-foreground", ["--hover"]],
  ["--destructive", [...SURFACES, "--hover"]],
  ["--destructive-foreground", ["--destructive"]],
  ["--success", SURFACES],
  ["--warning", SURFACES],
  ["--info", SURFACES],
];
const WEB_NON_TEXT: Array<[string, string[]]> = [
  ["--input-border", ["--background", "--card", "--popover"]],
  ["--ring", ["--background", "--card", "--popover"]],
];
const MAIL_BACKGROUNDS = ["--bg-main-container", "--bg-l2-solid", "--bg-l3-solid", "--bg-cell-unread", "--bg-cell-hover", "--bg-cell-active"];
const MAIL_TEXT = ["--text-primary", "--text-secondary", "--text-tertiary", "--text-link", "--text-destructive"];
const MAIL_LABELS = ["orange", "green", "pink", "yellow", "blue", "red", "dark-blue"].map((c) => `--accent-${c}-primary`);

/** One `property: color-mix(in oklab, var(--event-color) N%, other)` of an event chip rule, for a picked colour. */
function chipColor(selector: string, property: string, color: Rgba, vars: Vars): Rgba {
  const start = WEB_CSS.indexOf(`\n${selector} {`);
  const rule = WEB_CSS.slice(start, WEB_CSS.indexOf("}", start));
  const mix = new RegExp(`[\\s;{]${property}: color-mix\\(in oklab, var\\(--event-color\\) (\\d+)%, (.+)\\);`).exec(rule);
  if (start < 0 || !mix?.[1] || !mix[2]) throw new Error(`Missing ${property} in ${selector}`);
  const share = Number(mix[1]) / 100;
  const from = rgbaToOklab(color);
  const other = rgbaToOklab(parseColor(mix[2], vars));
  return oklabToRgba(from.map((v, i) => v * share + (other[i] ?? 0) * (1 - share)) as Oklab);
}

// Feeds and old events carry any hex colour, so the corners of the gamut count as much as the palette.
const PICKED = ["#000000", "#ffffff", "#ffff00", "#0000ff", "#00ff00", "#ff0000", "#00ffff", "#ff00ff", "#808080"];

function cases(pairs: Array<[string, string[]]>) {
  return pairs.flatMap(([fg, bgs]) => bgs.map((bg) => [fg, bg] as const));
}

describe.each([
  ["light", webLight],
  ["dark", webDark],
])("web tokens (%s)", (_theme, vars) => {
  it.each(cases(WEB_TEXT))("%s on %s reaches 4.5:1 (1.4.3)", (fg, bg) => {
    expect(contrast(vars, fg, bg, "--background")).toBeGreaterThanOrEqual(4.5);
  });

  it("sets the signed-out notice apart from the page and keeps its text at 4.5:1", () => {
    const tint = /bg-accent\/(\d+)/.exec(readFileSync(join(REPO, "apps/web/components/auth-notice.tsx"), "utf8"));
    const page = parseColor(resolve(vars, "--background"), vars);
    const [r, g, b] = parseColor(resolve(vars, "--accent"), vars);
    const surface = composite([r, g, b, Number(tint?.[1]) / 100], page);
    expect(ratio(surface, page)).toBeGreaterThanOrEqual(1.2);
    expect(ratio(parseColor(resolve(vars, "--foreground"), vars), surface)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(cases(WEB_NON_TEXT))("%s on %s reaches 3:1 (1.4.11)", (fg, bg) => {
    expect(contrast(vars, fg, bg, "--background")).toBeGreaterThanOrEqual(3);
  });
});

describe.each([
  ["light", mailLight],
  ["dark", mailDark],
])("mail tokens (%s)", (_theme, vars) => {
  it.each(MAIL_BACKGROUNDS.flatMap((bg) => [...MAIL_TEXT, ...MAIL_LABELS].map((fg) => [fg, bg] as const)))(
    "%s on %s reaches 4.5:1 (1.4.3)",
    (fg, bg) => {
      expect(contrast(vars, fg, bg, "--bg-main-container")).toBeGreaterThanOrEqual(4.5);
    },
  );
});

describe.each([
  ["light", webLight, ""],
  ["dark", webDark, ".dark "],
])("event chips (%s)", (_theme, vars, prefix) => {
  const colors = [...EVENTS.map((name) => `var(--event-${name})`), ...PICKED];

  it.each(colors)("the title and time on a %s chip reach 4.5:1 (1.4.3)", (value) => {
    const color = parseColor(value, vars);
    const chip = chipColor(`${prefix}.event-chip`, "background-color", color, vars);
    for (const text of [".event-chip", ".event-chip-time"]) {
      expect(ratio(chipColor(`${prefix}${text}`, "color", color, vars), chip)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(colors)("the text on an open %s chip reaches 4.5:1 (1.4.3)", (value) => {
    const start = WEB_CSS.indexOf("\n.event-chip[data-selected] {");
    const rule = WEB_CSS.slice(start, WEB_CSS.indexOf("}", start));
    const bounds = /clamp\(([\d.]+), l, ([\d.]+)\)/.exec(rule);
    const text = /[\s;{]color: ([^;]+);/.exec(rule);
    if (!bounds || !text?.[1]) throw new Error("Missing the open chip's colours");
    const [l, a, b] = rgbaToOklab(parseColor(value, vars));
    const lightness = Math.min(Number(bounds[2]), Math.max(Number(bounds[1]), l));
    expect(ratio(parseColor(text[1], vars), oklabToRgba([lightness, a, b]))).toBeGreaterThanOrEqual(4.5);
  });
});
