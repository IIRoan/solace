import type { ThemeTokens } from "@workspace/design-tokens";

export const CALENDAR_BAR_HEIGHT = 64;

/** Height of the docked bar with its padding and the bottom safe area, so overlays can sit above it. */
export function calendarBottomChromeHeight(theme: ThemeTokens, bottomInset: number): number {
  return theme.spacing["2"] + CALENDAR_BAR_HEIGHT + Math.max(bottomInset, 14);
}
