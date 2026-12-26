import { LIST_STAGES, listSectionIdSchema } from "@workspace/calendar-core";

export const LISTS_SETTINGS_PAGE = "lists-settings";
export const LISTS_SEARCH_PAGE = "lists-search";
export const LISTS_COUNTRY_PAGE = "lists-country";
export const LISTS_NEW_SECTION_PAGE = "lists-section-new";
const LIST_IDEA_PREFIX = "list-idea:";
const LIST_STAGE_PREFIX = "list-stage:";
const LIST_MORE_PREFIX = "list-more:";
const LIST_SECTION_PREFIX = "lists-section:";

export function listIdeaPage(id: string): string {
  return `${LIST_IDEA_PREFIX}${id}`;
}

/** The idea a page-stack key opens, or null for the board and other drawers' pages. */
export function listIdeaPageId(page: string): string | null {
  return page.startsWith(LIST_IDEA_PREFIX) && page.length > LIST_IDEA_PREFIX.length
    ? page.slice(LIST_IDEA_PREFIX.length)
    : null;
}

export function listStagePage(id: string): string {
  return `${LIST_STAGE_PREFIX}${id}`;
}

/** The idea whose Move to page a page-stack key opens, or null for other pages. */
export function listStagePageId(page: string): string | null {
  return page.startsWith(LIST_STAGE_PREFIX) && page.length > LIST_STAGE_PREFIX.length ? page.slice(LIST_STAGE_PREFIX.length) : null;
}

export function listMorePage(id: string): string {
  return `${LIST_MORE_PREFIX}${id}`;
}

/** The idea whose More page (rename, move, delete) a page-stack key opens, or null for other pages. */
export function listMorePageId(page: string): string | null {
  return page.startsWith(LIST_MORE_PREFIX) && page.length > LIST_MORE_PREFIX.length ? page.slice(LIST_MORE_PREFIX.length) : null;
}

export function listSectionPage(id: string): string {
  return `${LIST_SECTION_PREFIX}${id}`;
}

/** The section a page-stack key opens in Lists settings, or null for other pages. */
export function listSectionPageId(page: string): string | null {
  if (!page.startsWith(LIST_SECTION_PREFIX)) return null;
  const id = listSectionIdSchema.safeParse(page.slice(LIST_SECTION_PREFIX.length));
  return id.success ? id.data : null;
}

/** The stage page a pager scrolled `offset` across pages of `width` shows, clamped to the pages there are. */
export function pagerIndexAt(offset: number, width: number, count: number): number {
  "worklet";
  return Math.min(Math.max(Math.round(offset / width), 0), count - 1);
}

/** Two columns filled alternately, so the newest ideas sit at the top of both. */
export function splitMosaic<T>(items: readonly T[]): [T[], T[]] {
  const left: T[] = [];
  const right: T[] = [];
  items.forEach((item, index) => (index % 2 === 0 ? left : right).push(item));
  return [left, right];
}

/** A rectangle in the Lists page's own coordinates. */
export type ListBox = { x: number; y: number; width: number; height: number };

/** How far above the dock's columns a finger still counts as on them; below them is only the drawer's foot. */
const DROP_DOCK_SLOP = 24;
/** Over how much height above the dock a lifted tile turns into its chip. */
const DROP_NEAR_RANGE = 80;
const STAGE_COUNT = LIST_STAGES.length;

/** Which of the drop dock's stage columns, side by side, is under a finger, or -1 when it is above them; past either end it is the end column. */
export function dropStageIndex(dock: ListBox, x: number, y: number): number {
  "worklet";
  if (dock.width <= 0 || y < dock.y - DROP_DOCK_SLOP) return -1;
  const index = Math.floor(((x - dock.x) / dock.width) * STAGE_COUNT);
  return Math.min(Math.max(index, 0), STAGE_COUNT - 1);
}

/** The middle of a stage's column in the drop dock, where a dropped chip shrinks into. */
export function dropStageCenter(dock: ListBox, index: number): { x: number; y: number } {
  "worklet";
  return { x: dock.x + ((index + 0.5) * dock.width) / STAGE_COUNT, y: dock.y + dock.height / 2 };
}

/** 0 away from the dock, rising to 1 where its columns start to count, so the lifted tile turns into its chip on the way down. */
export function dropNearness(dock: ListBox, y: number): number {
  "worklet";
  if (dock.width <= 0) return 0;
  const start = dock.y - DROP_DOCK_SLOP - DROP_NEAR_RANGE;
  return Math.min(Math.max((y - start) / DROP_NEAR_RANGE, 0), 1);
}

/** A tile's box on the page and its place in the stage's list. */
export type ListSlot = ListBox & { index: number };

/** The place of the tile under a finger, or -1 when it is on none. */
export function dropSlotIndex(slots: readonly ListSlot[], x: number, y: number): number {
  "worklet";
  for (const slot of slots) {
    if (x >= slot.x && x <= slot.x + slot.width && y >= slot.y && y <= slot.y + slot.height) return slot.index;
  }
  return -1;
}
