import type { ThemeTokens } from "@workspace/design-tokens";

/** Every box in the reader is this one opaque surface, so a web view on it needs no transparency. */
export function readerBlockColor(theme: ThemeTokens, isDark: boolean): string {
  return isDark ? theme.colors.popover : theme.colors.background;
}

/** The space between a box's edge and what it holds, also inside the mail's own document. */
export const READER_BLOCK_PADDING = 20;
export const READER_BLOCK_GAP = 12;
