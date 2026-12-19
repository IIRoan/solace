import type React from "react";
import { isHexColor } from "@workspace/calendar-core";

import type { EventColor } from "./types";

export { isHexColor };

const NAMED_EVENT_COLOR_TOKENS: Record<string, string> = {
  blue: "sky",
  sky: "sky",
  violet: "violet",
  rose: "rose",
  emerald: "emerald",
  orange: "orange",
  red: "red",
  cyan: "cyan",
  lime: "lime",
  amber: "amber",
  indigo: "indigo",
  pink: "pink",
  teal: "teal",
  default: "default",
};

function normalizeNamedEventColorToken(color?: EventColor | string): string {
  if (!color) {
    return "default";
  }

  return NAMED_EVENT_COLOR_TOKENS[color] || "default";
}

export function resolveInlineColorValue(color?: EventColor | string): string {
  if (!color) {
    return "var(--event-default)";
  }

  if (isHexColor(color)) {
    return color;
  }

  return `var(--event-${normalizeNamedEventColorToken(color)})`;
}

export function getEventColorStyles(
  color?: EventColor | string,
): React.CSSProperties {
  return { "--event-color": resolveInlineColorValue(color) } as React.CSSProperties;
}

export function resolveEventColorValue(color?: EventColor | string): string {
  return resolveInlineColorValue(color);
}

export function getColorSwatchValue(color: string): string {
  return resolveInlineColorValue(color);
}

/** A 3:1 outline for a swatch: its color pulled toward the text color. */
export function getColorSwatchBorderValue(color: string): string {
  return `color-mix(in oklab, ${resolveInlineColorValue(color)} 40%, var(--foreground))`;
}
