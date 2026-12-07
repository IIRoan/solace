import type { CSSProperties } from "react";

/** Short views fit their content; longer views scroll within the spotlight surface. */
export const PALETTE_VIEW_STYLE: CSSProperties = {
  height: "var(--palette-view-height, auto)",
  maxHeight: "var(--palette-view-max-height, min(560px, 80dvh))",
};

/** The wide palette: its list on the canvas and the highlighted result or page on a sheet beside it. */
export const PALETTE_BESIDE_DIALOG_CLASS =
  "grid h-[min(820px,calc(90dvh-1rem))] w-[min(1160px,calc(100dvw-3rem))] max-w-none grid-cols-[400px_minmax(0,1fr)] gap-3 overflow-hidden rounded-sheet border-0 bg-background p-3 shadow-2xl ring-1 ring-border";

/** The palette's search field when it sits on the canvas beside the sheet. */
export const PALETTE_BESIDE_FIELD_CLASS =
  "flex h-12 shrink-0 items-center gap-3 rounded-xl bg-muted px-4 text-muted-foreground";

export const PALETTE_ROW_CLASS =
  "flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 text-left outline-none transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 md:min-h-9";

/** Compact select on the right of a settings row. */
export const PALETTE_COMPACT_SELECT_CLASS =
  "h-8 cursor-pointer rounded-lg bg-muted text-[15px] shadow-none";

export const PALETTE_INPUT_CLASS =
  "h-11 min-w-0 w-full rounded-lg border-0 bg-muted px-3 text-base text-foreground shadow-none placeholder:text-muted-foreground disabled:opacity-50 md:h-9 md:text-[15px]";
