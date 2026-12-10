import {
  LISTS_NEW_SECTION_PAGE,
  LISTS_SETTINGS_PAGE,
  dropNearness,
  dropStageCenter,
  dropSlotIndex,
  dropStageIndex,
  pagerIndexAt,
  listIdeaPage,
  listIdeaPageId,
  listMorePage,
  listMorePageId,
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

  it("opens an idea's More page apart from the idea and its Move to", () => {
    expect(listMorePageId(listMorePage("abc123"))).toBe("abc123");
    expect(listMorePageId(listStagePage("abc123"))).toBeNull();
    expect(listIdeaPageId(listMorePage("abc123"))).toBeNull();
    expect(listMorePageId("list-more:")).toBeNull();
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

describe("dragging a tile onto the drop dock", () => {
  const dock = { x: 20, y: 500, width: 350, height: 96 };

  it("finds the stage column under the finger, with some room above and the end columns past either side", () => {
    expect(dropStageIndex(dock, 30, 540)).toBe(0);
    expect(dropStageIndex(dock, 200, 480)).toBe(2);
    expect(dropStageIndex(dock, 365, 620)).toBe(4);
    expect(dropStageIndex(dock, 5, 540)).toBe(0);
    expect(dropStageIndex(dock, 389, 540)).toBe(4);
  });

  it("finds nothing above the columns or before they are laid out", () => {
    expect(dropStageIndex(dock, 200, 460)).toBe(-1);
    expect(dropStageIndex({ x: 0, y: 0, width: 0, height: 0 }, 0, 0)).toBe(-1);
  });

  it("aims a dropped chip at the middle of its column", () => {
    expect(dropStageCenter(dock, 1)).toEqual({ x: 125, y: 548 });
  });

  it("turns the tile into its chip on the way down to the columns", () => {
    expect(dropNearness(dock, 300)).toBe(0);
    expect(dropNearness(dock, 436)).toBe(0.5);
    expect(dropNearness(dock, 476)).toBe(1);
    expect(dropNearness({ x: 0, y: 0, width: 0, height: 0 }, 500)).toBe(0);
  });
});
