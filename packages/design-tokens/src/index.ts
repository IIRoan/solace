export interface ColorScale {
  50: string;
  100: string;
  200: string;
  300: string;
  400: string;
  500: string;
  600: string;
  700: string;
  800: string;
  900: string;
  950: string;
}

export interface ShadowTokenValue {
  offsetX: number;
  offsetY: number;
  blurRadius: number;
  spreadRadius: number;
  color: string;
}

export type CalendarColor =
  | "blue"
  | "orange"
  | "violet"
  | "rose"
  | "emerald"
  | "red"
  | "cyan"
  | "lime"
  | "amber"
  | "indigo"
  | "pink"
  | "teal";

export interface CalendarColorValue {
  bg: string;
  fg: string;
}

export interface ThemeTokens {
  colors: {
    primary: ColorScale;
    background: string;
    foreground: string;
    card: string;
    cardForeground: string;
    popover: string;
    popoverForeground: string;
    primaryBase: string;
    primaryForeground: string;
    secondary: string;
    secondaryForeground: string;
    muted: string;
    mutedForeground: string;
    accent: string;
    accentForeground: string;
    destructive: string;
    destructiveForeground: string;
    success: string;
    overlay: string;
    border: string;
    input: string;
    ring: string;
    calendarWorkday: string;
    calendarWeekend: string;
    calendar: Record<CalendarColor, CalendarColorValue>;
  };
  spacing: Record<string, number>;
  typography: {
    fontFamily: { sans: string; mono: string };
    fontSize: Record<string, { size: number; lineHeight: number }>;
    fontWeight: Record<string, string>;
  };
  borderRadius: Record<string, number>;
  shadows: Record<string, ShadowTokenValue>;
}

const FONT_FAMILY_SANS =
  'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"';

const FONT_FAMILY_MONO =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';

const spacing: Record<string, number> = {
  "0": 0,
  "1": 4,
  "2": 8,
  "3": 12,
  "4": 16,
  "5": 20,
  "6": 24,
  "8": 32,
  "10": 40,
  "12": 48,
  "16": 64,
  "20": 80,
  "24": 96,
};

const typography: ThemeTokens["typography"] = {
  fontFamily: {
    sans: FONT_FAMILY_SANS,
    mono: FONT_FAMILY_MONO,
  },
  fontSize: {
    xs: { size: 12, lineHeight: 16 },
    sm: { size: 14, lineHeight: 20 },
    base: { size: 16, lineHeight: 24 },
    lg: { size: 18, lineHeight: 28 },
    xl: { size: 20, lineHeight: 28 },
    "2xl": { size: 24, lineHeight: 32 },
    "3xl": { size: 30, lineHeight: 36 },
    "4xl": { size: 36, lineHeight: 40 },
  },
  fontWeight: {
    normal: "400",
    medium: "500",
    semibold: "600",
    bold: "700",
  },
};

const borderRadius: Record<string, number> = {
  sm: 4,
  md: 6,
  lg: 8,
  xl: 12,
  "2xl": 18,
  sheet: 30,
  full: 9999,
};

const shadows: Record<string, ShadowTokenValue> = {
  "2xs": {
    offsetX: 0,
    offsetY: 1,
    blurRadius: 3,
    spreadRadius: 0,
    color: "rgba(0,0,0,0.05)",
  },
  xs: {
    offsetX: 0,
    offsetY: 1,
    blurRadius: 3,
    spreadRadius: 0,
    color: "rgba(0,0,0,0.05)",
  },
  sm: {
    offsetX: 0,
    offsetY: 1,
    blurRadius: 3,
    spreadRadius: 0,
    color: "rgba(0,0,0,0.1)",
  },
  DEFAULT: {
    offsetX: 0,
    offsetY: 1,
    blurRadius: 3,
    spreadRadius: 0,
    color: "rgba(0,0,0,0.1)",
  },
  md: {
    offsetX: 0,
    offsetY: 2,
    blurRadius: 4,
    spreadRadius: 0,
    color: "rgba(0,0,0,0.1)",
  },
  lg: {
    offsetX: 0,
    offsetY: 4,
    blurRadius: 6,
    spreadRadius: 0,
    color: "rgba(0,0,0,0.1)",
  },
  xl: {
    offsetX: 0,
    offsetY: 8,
    blurRadius: 10,
    spreadRadius: 0,
    color: "rgba(0,0,0,0.1)",
  },
  "2xl": {
    offsetX: 0,
    offsetY: 1,
    blurRadius: 3,
    spreadRadius: 0,
    color: "rgba(0,0,0,0.25)",
  },
};

const SUCCESS_LIGHT = "#00a05e";
const SUCCESS_DARK = "#19c77f";

export const lightTheme: ThemeTokens = {
  colors: {
    primary: {
      50: "oklch(0.98 0.005 42)",
      100: "oklch(0.95 0.01 42)",
      200: "oklch(0.90 0.02 42)",
      300: "oklch(0.80 0.03 42)",
      400: "oklch(0.65 0.035 42)",
      500: "oklch(0.4341 0.0392 41.9938)",
      600: "oklch(0.38 0.035 42)",
      700: "oklch(0.32 0.03 42)",
      800: "oklch(0.26 0.025 42)",
      900: "oklch(0.20 0.02 42)",
      950: "oklch(0.15 0.015 42)",
    },
    background: "oklch(0.957 0.006 80)",
    foreground: "oklch(0.22 0.008 70)",
    card: "oklch(0.993 0.002 80)",
    cardForeground: "oklch(0.22 0.008 70)",
    popover: "oklch(0.995 0.002 80)",
    popoverForeground: "oklch(0.22 0.008 70)",
    primaryBase: "oklch(0.4341 0.0392 41.9938)",
    primaryForeground: "oklch(1 0 0)",
    secondary: "oklch(0.92 0.0651 74.3695)",
    secondaryForeground: "oklch(0.3499 0.0685 40.8288)",
    muted: "oklch(0.925 0.008 80)",
    mutedForeground: "oklch(0.46 0.01 70)",
    accent: "oklch(0.918 0.008 80)",
    accentForeground: "oklch(0.22 0.008 70)",
    destructive: "oklch(0.6271 0.1936 33.339)",
    destructiveForeground: "oklch(1 0 0)",
    success: SUCCESS_LIGHT,
    overlay: "#000000",
    border: "oklch(0.865 0.008 80)",
    input: "oklch(0.835 0.009 80)",
    ring: "oklch(0.4341 0.0392 41.9938)",
    calendarWorkday: "oklch(0.993 0.002 80)",
    calendarWeekend: "oklch(0.979 0.004 80)",
    calendar: {
      blue: { bg: "oklch(0.89 0.065 250)", fg: "oklch(0.3 0.09 250)" },
      orange: { bg: "oklch(0.89 0.065 65)", fg: "oklch(0.3 0.09 65)" },
      violet: { bg: "oklch(0.89 0.065 285)", fg: "oklch(0.3 0.09 285)" },
      rose: { bg: "oklch(0.89 0.065 15)", fg: "oklch(0.3 0.09 15)" },
      emerald: { bg: "oklch(0.89 0.065 150)", fg: "oklch(0.3 0.09 150)" },
      red: { bg: "oklch(0.89 0.065 30)", fg: "oklch(0.3 0.09 30)" },
      cyan: { bg: "oklch(0.89 0.065 205)", fg: "oklch(0.3 0.09 205)" },
      lime: { bg: "oklch(0.89 0.065 135)", fg: "oklch(0.3 0.09 135)" },
      amber: { bg: "oklch(0.89 0.065 85)", fg: "oklch(0.3 0.09 85)" },
      indigo: { bg: "oklch(0.89 0.065 270)", fg: "oklch(0.3 0.09 270)" },
      pink: { bg: "oklch(0.89 0.065 345)", fg: "oklch(0.3 0.09 345)" },
      teal: { bg: "oklch(0.89 0.065 175)", fg: "oklch(0.3 0.09 175)" },
    },
  },
  spacing,
  typography,
  borderRadius,
  shadows,
};

export const darkTheme: ThemeTokens = {
  colors: {
    primary: {
      50: "oklch(0.98 0.01 66)",
      100: "oklch(0.96 0.02 66)",
      200: "oklch(0.94 0.035 66)",
      300: "oklch(0.9247 0.0524 66.1732)",
      400: "oklch(0.85 0.045 66)",
      500: "oklch(0.75 0.04 66)",
      600: "oklch(0.60 0.035 66)",
      700: "oklch(0.45 0.03 66)",
      800: "oklch(0.35 0.025 66)",
      900: "oklch(0.25 0.02 66)",
      950: "oklch(0.18 0.015 66)",
    },
    background: "oklch(0.158 0.004 70)",
    foreground: "oklch(0.955 0.006 80)",
    card: "oklch(0.208 0.005 70)",
    cardForeground: "oklch(0.955 0.006 80)",
    popover: "oklch(0.238 0.006 70)",
    popoverForeground: "oklch(0.955 0.006 80)",
    primaryBase: "oklch(0.9247 0.0524 66.1732)",
    primaryForeground: "oklch(0.2029 0.024 60)",
    secondary: "oklch(0.3163 0.019 63.6992)",
    secondaryForeground: "oklch(0.9247 0.0524 66.1732)",
    muted: "oklch(0.262 0.006 70)",
    mutedForeground: "oklch(0.68 0.009 75)",
    accent: "oklch(0.262 0.006 70)",
    accentForeground: "oklch(0.955 0.006 80)",
    destructive: "oklch(0.6271 0.1936 33.339)",
    destructiveForeground: "oklch(1 0 0)",
    success: SUCCESS_DARK,
    overlay: "#000000",
    border: "oklch(0.29 0.008 75)",
    input: "oklch(0.4017 0.008 75)",
    ring: "oklch(0.9247 0.0524 66.1732)",
    calendarWorkday: "oklch(0.208 0.005 70)",
    calendarWeekend: "oklch(0.195 0.005 70)",
    calendar: {
      blue: { bg: "oklch(0.39 0.08 250)", fg: "oklch(0.95 0.03 250)" },
      orange: { bg: "oklch(0.39 0.08 65)", fg: "oklch(0.95 0.03 65)" },
      violet: { bg: "oklch(0.39 0.08 285)", fg: "oklch(0.95 0.03 285)" },
      rose: { bg: "oklch(0.39 0.08 15)", fg: "oklch(0.95 0.03 15)" },
      emerald: { bg: "oklch(0.39 0.08 150)", fg: "oklch(0.95 0.03 150)" },
      red: { bg: "oklch(0.39 0.08 30)", fg: "oklch(0.95 0.03 30)" },
      cyan: { bg: "oklch(0.39 0.08 205)", fg: "oklch(0.95 0.03 205)" },
      lime: { bg: "oklch(0.39 0.08 135)", fg: "oklch(0.95 0.03 135)" },
      amber: { bg: "oklch(0.39 0.08 85)", fg: "oklch(0.95 0.03 85)" },
      indigo: { bg: "oklch(0.39 0.08 270)", fg: "oklch(0.95 0.03 270)" },
      pink: { bg: "oklch(0.39 0.08 345)", fg: "oklch(0.95 0.03 345)" },
      teal: { bg: "oklch(0.39 0.08 175)", fg: "oklch(0.95 0.03 175)" },
    },
  },
  spacing,
  typography,
  borderRadius,
  shadows,
};

/** Converts oklch() to hex because React Native styles don't support oklch. */
function oklchToHex(oklchStr: string): string {
  const match = oklchStr.match(/oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)/);
  if (!match) return oklchStr; // passthrough non-oklch values (e.g. rgba)

  const L = parseFloat(match[1]);
  const C = parseFloat(match[2]);
  const H = parseFloat(match[3]);

  // oklch → OKLab
  const hRad = (H * Math.PI) / 180;
  const a = C * Math.cos(hRad);
  const b = C * Math.sin(hRad);

  // OKLab → linear sRGB
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l3 = l_ * l_ * l_;
  const m3 = m_ * m_ * m_;
  const s3 = s_ * s_ * s_;

  const rLin = +4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
  const gLin = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
  const bLin = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3;

  // linear sRGB → sRGB (gamma)
  const toSrgb = (c: number) =>
    c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;

  const r = Math.round(Math.min(1, Math.max(0, toSrgb(rLin))) * 255);
  const g = Math.round(Math.min(1, Math.max(0, toSrgb(gLin))) * 255);
  const bVal = Math.round(Math.min(1, Math.max(0, toSrgb(bLin))) * 255);

  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${bVal.toString(16).padStart(2, "0")}`;
}

function convertColors(value: unknown): unknown {
  if (typeof value === "string") {
    return oklchToHex(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => convertColors(item));
  }
  if (value !== null && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      result[key] = convertColors(entry);
    }
    return result;
  }
  return value;
}

export function toNativeTheme(tokens: ThemeTokens): ThemeTokens {
  return {
    ...tokens,
    colors: convertColors(tokens.colors) as ThemeTokens["colors"],
    // shadows may contain rgba — convertColors handles passthrough
    shadows: convertColors(tokens.shadows) as ThemeTokens["shadows"],
  };
}

/** Use these in React Native instead of `lightTheme`/`darkTheme`. */
export const nativeLightTheme: ThemeTokens = toNativeTheme(lightTheme);
export const nativeDarkTheme: ThemeTokens = toNativeTheme(darkTheme);

/** Mail-only tokens beyond ThemeTokens, mirroring `packages/ui/src/solace/theme.css`. */
export interface MailPaletteTokens {
  textTertiary: string;
  textDisabled: string;
  borderPrimary: string;
  borderTertiary: string;
  cellHover: string;
  cellActive: string;
  cellUnread: string;
  surface: string;
  success: string;
  warning: string;
  star: string;
  ctaPrimary: string;
  ctaPrimaryForeground: string;
}

// Solace alpha tokens are pre-blended onto the canvas so native code can append hex alpha.
export const mailLightPalette: MailPaletteTokens = convertColors({
  textTertiary: "oklch(0.46 0.01 70)",
  textDisabled: "oklch(0.66 0.01 75)",
  borderPrimary: "oklch(0.84 0.009 80)",
  borderTertiary: "oklch(0.92 0.007 80)",
  cellHover: "oklch(0.93 0.007 80)",
  cellActive: "oklch(0.925 0.008 80)",
  cellUnread: "oklch(0.957 0.006 80)",
  surface: "oklch(0.993 0.002 80)",
  success: SUCCESS_LIGHT,
  warning: "#f59e0b",
  star: "#fbbf24",
  ctaPrimary: "oklch(0.22 0.008 70)",
  ctaPrimaryForeground: "oklch(0.993 0.002 80)",
}) as MailPaletteTokens;

export const mailDarkPalette: MailPaletteTokens = convertColors({
  textTertiary: "oklch(0.68 0.009 75)",
  textDisabled: "oklch(0.48 0.008 75)",
  borderPrimary: "oklch(0.34 0.009 75)",
  borderTertiary: "oklch(0.25 0.006 70)",
  cellHover: "oklch(0.225 0.005 70)",
  cellActive: "oklch(0.262 0.006 70)",
  cellUnread: "oklch(0.158 0.004 70)",
  surface: "oklch(0.208 0.005 70)",
  success: SUCCESS_DARK,
  warning: "#f59e0b",
  star: "#fbbf24",
  ctaPrimary: "oklch(0.93 0.01 80)",
  ctaPrimaryForeground: "oklch(0.2 0.01 70)",
}) as MailPaletteTokens;

/** Mail shares the app palette; only destructive follows `[data-solace]` on web. */
export const nativeMailLightTheme: ThemeTokens = {
  ...nativeLightTheme,
  colors: { ...nativeLightTheme.colors, destructive: "#d72828" },
};

export const nativeMailDarkTheme: ThemeTokens = {
  ...nativeDarkTheme,
  colors: { ...nativeDarkTheme.colors, destructive: "#ff8f8f" },
};

/** Maps semantic colors to CSS custom property references because web theming is driven by CSS variables. */
export function toTailwindTheme(tokens: ThemeTokens): Record<string, unknown> {
  return {
    colors: {
      background: "var(--background)",
      foreground: "var(--foreground)",
      card: "var(--card)",
      "card-foreground": "var(--card-foreground)",
      popover: "var(--popover)",
      "popover-foreground": "var(--popover-foreground)",
      primary: "var(--primary)",
      "primary-foreground": "var(--primary-foreground)",
      secondary: "var(--secondary)",
      "secondary-foreground": "var(--secondary-foreground)",
      muted: "var(--muted)",
      "muted-foreground": "var(--muted-foreground)",
      accent: "var(--accent)",
      "accent-foreground": "var(--accent-foreground)",
      destructive: "var(--destructive)",
      "destructive-foreground": "var(--destructive-foreground)",
      border: "var(--border)",
      input: "var(--input)",
      ring: "var(--ring)",
    },
    spacing: Object.fromEntries(
      Object.entries(tokens.spacing).map(([key, value]) => [key, `${value}px`]),
    ),
    fontFamily: {
      sans: tokens.typography.fontFamily.sans,
      mono: tokens.typography.fontFamily.mono,
    },
    fontSize: Object.fromEntries(
      Object.entries(tokens.typography.fontSize).map(
        ([key, { size, lineHeight }]) => [
          key,
          [`${size}px`, { lineHeight: `${lineHeight}px` }],
        ],
      ),
    ),
    fontWeight: tokens.typography.fontWeight,
    borderRadius: Object.fromEntries(
      Object.entries(tokens.borderRadius).map(([key, value]) => [
        key,
        value === 9999 ? "9999px" : `${value}px`,
      ]),
    ),
    boxShadow: Object.fromEntries(
      Object.entries(tokens.shadows).map(([key, s]) => [
        key,
        `${s.offsetX}px ${s.offsetY}px ${s.blurRadius}px ${s.spreadRadius}px ${s.color}`,
      ]),
    ),
  };
}
