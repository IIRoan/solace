import { listSectionIdSchema } from "@workspace/calendar-core";

export const LISTS_ROOT_PAGE = "lists";
export const LISTS_SETTINGS_PAGE = "lists-settings";
export const LISTS_COUNTRY_PAGE = "lists-country";
export const LISTS_NEW_SECTION_PAGE = "lists-section-new";
const LIST_IDEA_PREFIX = "list-idea:";
const LIST_STAGE_PREFIX = "list-stage:";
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

export function listSectionPage(id: string): string {
  return `${LIST_SECTION_PREFIX}${id}`;
}

/** The section a page-stack key opens in Lists settings, or null for other pages. */
export function listSectionPageId(page: string): string | null {
  if (!page.startsWith(LIST_SECTION_PREFIX)) return null;
  const id = listSectionIdSchema.safeParse(page.slice(LIST_SECTION_PREFIX.length));
  return id.success ? id.data : null;
}

/** True when a page-stack key belongs to Lists, so the account drawer can host its pages. */
export function isListsSheetPage(page: string): boolean {
  return (
    page === LISTS_ROOT_PAGE ||
    page === LISTS_SETTINGS_PAGE ||
    page === LISTS_COUNTRY_PAGE ||
    page === LISTS_NEW_SECTION_PAGE ||
    listSectionPageId(page) !== null ||
    listIdeaPageId(page) !== null ||
    listStagePageId(page) !== null
  );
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

/** How far above or below the drop bar a finger still counts as on it. */
const DROP_BAR_SLOP = 24;
const STAGE_COUNT = 4;

/** Which of the drop bar's four stages is under a finger, or -1 when it is not on the bar. */
export function dropStageIndex(bar: ListBox, x: number, y: number): number {
  "worklet";
  if (bar.width <= 0 || y < bar.y - DROP_BAR_SLOP || y > bar.y + bar.height + DROP_BAR_SLOP) return -1;
  const index = Math.floor(((x - bar.x) / bar.width) * STAGE_COUNT);
  return Math.min(Math.max(index, 0), STAGE_COUNT - 1);
}

/** The middle of a stage on the drop bar, where a dropped tile shrinks into. */
export function dropStageCenter(bar: ListBox, index: number): { x: number; y: number } {
  "worklet";
  return { x: bar.x + ((index + 0.5) * bar.width) / STAGE_COUNT, y: bar.y + bar.height / 2 };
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
