import { nativeDarkTheme, nativeLightTheme } from "@workspace/design-tokens";
import { CALENDAR_COLORS } from "../components/event/color-picker-utils";
import {
  isNamedCalendarColor,
  isValidCalendarColorValue,
  mixHexInOklch,
  resolveCalendarSwatchColor,
  resolveCalendarSwatchForeground,
  resolveEventBlockColor,
} from "./calendar-color-utils";

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const channel = parseInt(hex.slice(i, i + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [low = 0, high = 0] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

/** Every named color plus a coarse walk of the whole picker cube. */
const PICKABLE_COLORS = [
  ...CALENDAR_COLORS,
  ...["00", "33", "66", "99", "cc", "ff"].flatMap((r, _, steps) =>
    steps.flatMap((g) => steps.map((b) => `#${r}${g}${b}`)),
  ),
];

const THEMES = [
  ["light", nativeLightTheme],
  ["dark", nativeDarkTheme],
] as const;

function lightness(hex: string): number {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return channels.reduce((sum, value) => sum + value, 0) / 3;
}

describe("calendar-color-utils", () => {
  describe("isNamedCalendarColor", () => {
    it("accepts a known named color", () => {
      expect(isNamedCalendarColor("blue")).toBe(true);
    });

    it("rejects an unknown name", () => {
      expect(isNamedCalendarColor("not-a-color")).toBe(false);
    });

    it("rejects hex values (not named)", () => {
      expect(isNamedCalendarColor("#ffffff")).toBe(false);
    });
  });

  describe("isValidCalendarColorValue", () => {
    it("accepts named colors", () => {
      expect(isValidCalendarColorValue("blue")).toBe(true);
    });

    it("accepts 6-digit hex", () => {
      expect(isValidCalendarColorValue("#1a2b3c")).toBe(true);
    });

    it("accepts 3-digit hex", () => {
      expect(isValidCalendarColorValue("#abc")).toBe(true);
    });

    it("trims surrounding whitespace before validating", () => {
      expect(isValidCalendarColorValue("  blue  ")).toBe(true);
      expect(isValidCalendarColorValue("  #abc  ")).toBe(true);
    });

    it("rejects invalid hex and garbage", () => {
      expect(isValidCalendarColorValue("#12")).toBe(false);
      expect(isValidCalendarColorValue("rgb(0,0,0)")).toBe(false);
      expect(isValidCalendarColorValue("")).toBe(false);
    });
  });

  describe("resolveCalendarSwatchColor", () => {
    it("falls back to blue swatch for empty/nullish values", () => {
      const fallback = resolveCalendarSwatchColor("blue", nativeLightTheme);
      expect(resolveCalendarSwatchColor(null, nativeLightTheme)).toBe(fallback);
      expect(resolveCalendarSwatchColor(undefined, nativeLightTheme)).toBe(
        fallback,
      );
      expect(resolveCalendarSwatchColor("   ", nativeLightTheme)).toBe(fallback);
    });

    it.each(THEMES)("keeps named swatches distinct and 3:1 on the %s sheet", (_, theme) => {
      const swatches = CALENDAR_COLORS.map((color) =>
        resolveCalendarSwatchColor(color, theme),
      );
      expect(new Set(swatches).size).toBe(CALENDAR_COLORS.length);
      for (const swatch of swatches) {
        expect(contrast(swatch, theme.colors.card)).toBeGreaterThanOrEqual(3);
      }
    });

    it("returns raw hex values unchanged", () => {
      expect(resolveCalendarSwatchColor("#123abc", nativeLightTheme)).toBe(
        "#123abc",
      );
    });

    it("falls back to blue for unrecognised values", () => {
      expect(resolveCalendarSwatchColor("bogus", nativeLightTheme)).toBe(
        resolveCalendarSwatchColor("blue", nativeLightTheme),
      );
    });

    it("maps the web sky alias to blue", () => {
      expect(resolveCalendarSwatchColor("sky", nativeLightTheme)).toBe(
        resolveCalendarSwatchColor("blue", nativeLightTheme),
      );
    });
  });

  describe("resolveCalendarSwatchForeground", () => {
    it.each(THEMES)("keeps the check mark 3:1 on every %s swatch", (_, theme) => {
      for (const color of PICKABLE_COLORS) {
        expect(
          contrast(
            resolveCalendarSwatchColor(color, theme),
            resolveCalendarSwatchForeground(color, theme),
          ),
        ).toBeGreaterThanOrEqual(3);
      }
    });
  });

  describe("mixHexInOklch", () => {
    it("returns the input color at full weight", () => {
      expect(mixHexInOklch("#3366ff", 1, { l: 0.5, c: 0, h: 0 })).toBe(
        "#3366ff",
      );
    });

    it("returns the base color at zero weight", () => {
      expect(mixHexInOklch("#3366ff", 0, { l: 1, c: 0, h: 0 })).toBe(
        "#ffffff",
      );
    });
  });

  describe("resolveEventBlockColor", () => {
    it("uses the named palette for named colors", () => {
      expect(resolveEventBlockColor("red", nativeLightTheme)).toMatchObject(
        nativeLightTheme.colors.calendar.red,
      );
    });

    it("falls back to blue for missing or unknown colors, like web", () => {
      const blue = resolveEventBlockColor("blue", nativeLightTheme);
      expect(resolveEventBlockColor(undefined, nativeLightTheme)).toEqual(blue);
      expect(resolveEventBlockColor("bogus", nativeLightTheme)).toEqual(blue);
      expect(resolveEventBlockColor("sky", nativeLightTheme)).toEqual(blue);
    });

    it.each(THEMES)("keeps title and time above 4.5:1 for any picked color in %s", (_, theme) => {
      for (const color of PICKABLE_COLORS) {
        const { bg, fg, time } = resolveEventBlockColor(color, theme);
        expect(contrast(bg, fg)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(bg, time)).toBeGreaterThanOrEqual(4.5);
      }
    });

    it("tints hex colors light in the light theme", () => {
      const { bg, fg } = resolveEventBlockColor("#1d4ed8", nativeLightTheme);
      expect(bg).not.toBe("#1d4ed8");
      expect(lightness(bg)).toBeGreaterThan(200);
      expect(lightness(fg)).toBeLessThan(lightness(bg));
    });

    it("tints hex colors dark in the dark theme", () => {
      const { bg, fg } = resolveEventBlockColor("#1d4ed8", nativeDarkTheme);
      expect(lightness(bg)).toBeLessThan(90);
      expect(lightness(fg)).toBeGreaterThan(lightness(bg));
    });
  });
});

it("reuses a colour only within its theme", () => {
  const light = resolveEventBlockColor("blue", nativeLightTheme);
  expect(resolveEventBlockColor("blue", nativeDarkTheme)).not.toEqual(light);
  expect(resolveEventBlockColor("blue", nativeLightTheme)).toBe(light);
  expect(resolveCalendarSwatchColor("blue", nativeDarkTheme)).not.toEqual(
    resolveCalendarSwatchColor("blue", nativeLightTheme),
  );
});
