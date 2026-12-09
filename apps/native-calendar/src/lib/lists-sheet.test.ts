import {
  LISTS_NEW_SECTION_PAGE,
  LISTS_SETTINGS_PAGE,
  dropStageCenter,
  dropSlotIndex,
  dropStageIndex,
  pagerIndexAt,
  listIdeaPage,
  listIdeaPageId,
  listSectionPage,
  listSectionPageId,
  listStagePage,
  listStagePageId,
  splitMosaic,
} from "./lists-sheet";

describe("lists sheet pages", () => {
  it("round-trips idea pages and leaves other pages alone", () => {
    expect(listIdeaPageId(listIdeaPage("abc123"))).toBe("abc123");
    expect(listIdeaPageId("list-idea:")).toBeNull();
    expect(listIdeaPageId(LISTS_SETTINGS_PAGE)).toBeNull();
  });

  it("opens an idea's Move to page apart from the idea itself", () => {
    expect(listStagePageId(listStagePage("abc123"))).toBe("abc123");
    expect(listStagePageId(listIdeaPage("abc123"))).toBeNull();
    expect(listIdeaPageId(listStagePage("abc123"))).toBeNull();
    expect(listStagePageId("list-stage:")).toBeNull();
  });

  it("opens a section's page in Lists settings only for a real section id", () => {
    const custom = "c".repeat(32);
    expect(listSectionPageId(listSectionPage(custom))).toBe(custom);
    expect(listSectionPageId(listSectionPage("watch"))).toBe("watch");
    expect(listSectionPageId(listSectionPage("hikes"))).toBeNull();
    expect(listSectionPageId(LISTS_NEW_SECTION_PAGE)).toBeNull();
  });
});

describe("swiping between stages", () => {
  it("settles on the nearest stage page and never past the last", () => {
    expect(pagerIndexAt(0, 390, 5)).toBe(0);
    expect(pagerIndexAt(390 * 1.4, 390, 5)).toBe(1);
    expect(pagerIndexAt(390 * 1.6, 390, 5)).toBe(2);
    expect(pagerIndexAt(390 * 4, 390, 4)).toBe(3);
    expect(pagerIndexAt(-40, 390, 4)).toBe(0);
    expect(pagerIndexAt(200, 0, 4)).toBe(0);
  });
});

describe("dropping a tile on another", () => {
  it("finds the place of the tile under the finger", () => {
    const slots = [
      { x: 0, y: 0, width: 100, height: 80, index: 0 },
      { x: 110, y: 0, width: 100, height: 120, index: 2 },
    ];
    expect(dropSlotIndex(slots, 50, 40)).toBe(0);
    expect(dropSlotIndex(slots, 150, 100)).toBe(2);
    expect(dropSlotIndex(slots, 105, 40)).toBe(-1);
    expect(dropSlotIndex([], 50, 40)).toBe(-1);
  });
});

describe("lists sheet content edits", () => {
  it("fills the mosaic columns alternately", () => {
    expect(splitMosaic([1, 2, 3, 4, 5])).toEqual([[1, 3, 5], [2, 4]]);
    expect(splitMosaic([])).toEqual([[], []]);
  });
});

describe("dragging a tile onto the drop bar", () => {
  const bar = { x: 20, y: 600, width: 400, height: 56 };

  it("finds the stage under the finger, with some room above and below the bar", () => {
    expect(dropStageIndex(bar, 30, 620)).toBe(0);
    expect(dropStageIndex(bar, 250, 590)).toBe(2);
    expect(dropStageIndex(bar, 415, 670)).toBe(4);
    expect(dropStageIndex(bar, 5, 620)).toBe(0);
  });

  it("finds nothing away from the bar or before it is laid out", () => {
    expect(dropStageIndex(bar, 200, 400)).toBe(-1);
    expect(dropStageIndex({ x: 0, y: 0, width: 0, height: 0 }, 0, 0)).toBe(-1);
  });

  it("aims a dropped tile at the middle of its stage", () => {
    expect(dropStageCenter(bar, 1)).toEqual({ x: 140, y: 628 });
  });
});
