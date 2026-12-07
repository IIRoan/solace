import type { ThemeTokens } from "@workspace/design-tokens";

/** The tone of what lies on the page beside the mail: event and SimpleLogin sections, files, the images prompt. */
export function readerSectionColor(theme: ThemeTokens): string {
  return theme.colors.foreground + "0b";
}

/** The page's margin, which the mail's own document keeps too, and the padding inside a section. */
export const READER_BLOCK_PADDING = 20;
export const READER_BLOCK_GAP = 12;
