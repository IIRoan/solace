import type { CSSProperties } from "react";

/** Short views fit their content; longer views scroll within the spotlight surface. */
export const PALETTE_VIEW_STYLE: CSSProperties = {
  height: "var(--palette-view-height, auto)",
  maxHeight: "var(--palette-view-max-height, min(560px, 80dvh))",
};

/** The wide settings dialog: a 272px sidebar on the bare canvas beside one raised sheet. */
export const PALETTE_BESIDE_DIALOG_CLASS =
  "grid h-[min(840px,calc(92dvh-1rem))] w-[min(1220px,calc(100dvw-2.5rem))] max-w-none grid-cols-[272px_minmax(0,1fr)] gap-0 overflow-hidden rounded-[22px] border-0 bg-background p-0 shadow-2xl ring-1 ring-border";

/** The compact search field in the settings sidebar. */
export const PALETTE_BESIDE_FIELD_CLASS =
  "flex h-8 shrink-0 items-center gap-2 rounded-[9px] bg-muted px-2.5 text-[13px] text-muted-foreground ring-1 ring-inset ring-border/70";

/** Spacious interactive row inside the raised settings sheet. */
export const PALETTE_ROW_CLASS =
  "flex min-h-[52px] w-[calc(100%+1.5rem)] -mx-3 cursor-pointer items-center gap-3.5 rounded-[10px] px-3 py-2 text-left outline-none transition-colors hover:bg-hover focus-visible:bg-hover focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 max-md:min-h-[56px]";

/** Non-interactive row wrapper sharing the sheet's horizontal rhythm and alignment. */
export const PALETTE_STATIC_ROW_CLASS =
  "flex min-h-[52px] w-[calc(100%+1.5rem)] -mx-3 items-center gap-3.5 rounded-[10px] px-3 py-2 max-md:min-h-[56px]";

/** Compact select on the right of a settings row. */
export const PALETTE_COMPACT_SELECT_CLASS =
  "h-[30px] cursor-pointer rounded-[8px] border-0 bg-muted px-2.5 text-[13px] font-medium text-foreground shadow-none ring-1 ring-inset ring-border transition-colors hover:bg-foreground/[0.08] dark:hover:bg-foreground/[0.12] max-md:h-9";

/** Popover menu classes shared by all settings selects. */
export const PALETTE_SELECT_CONTENT_CLASS =
  "rounded-xl border-border bg-popover font-sans text-popover-foreground shadow-lg";

/** Popover option classes shared by all settings selects. */
export const PALETTE_SELECT_ITEM_CLASS =
  "min-h-11 rounded-lg text-[14px] focus:bg-hover hover:bg-hover md:min-h-8 [&_svg]:text-accent [&>span:last-child]:truncate";

export const PALETTE_INPUT_CLASS =
  "h-11 min-w-0 w-full rounded-[10px] border-0 bg-muted px-3 text-base text-foreground shadow-none ring-1 ring-inset ring-border/70 outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 md:h-9 md:text-[14px]";

export const PALETTE_TEXTAREA_CLASS =
  "min-h-[116px] min-w-0 w-full rounded-[10px] border-0 bg-muted px-3 py-2.5 text-base text-foreground shadow-none ring-1 ring-inset ring-border/70 outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 md:text-[14px]";
