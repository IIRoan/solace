import { listContentFromTitle, type ListIdea, type ListStage } from "../lists";
import {
  LIST_CAT_ANY,
  LIST_CAT_MOVES,
  dealListCat,
  listCatChoices,
  listCatPool,
  type ListCatWish,
} from "../lists-cat";
import { LIST_CAT_DRAWING, LIST_CAT_VERDICT, listCatRoom, listCatScene, type ListCatTrack } from "../lists-cat-scene";
import { DEFAULT_LIST_SECTIONS } from "../lists-sections";

const idea = (id: string, stage: ListStage, kind = "watch"): ListIdea => ({
  id,
  shareId: null,
  content: { ...listContentFromTitle(id, kind), stage },
  createdAt: new Date(0),
  updatedAt: new Date(0),
});
const ids = (ideas: readonly ListIdea[]) => ideas.map(({ id }) => id);

describe("the ideas the cat chooses between", () => {
  const watch = (id: string, stage: ListStage, mediaType: string): ListIdea => ({
    ...idea(id, stage),
    content: { ...listContentFromTitle(id, "watch"), stage, source: { url: "https://example.com/", mediaType } },
  });
  const board = [
    idea("waiting", "idea"),
    idea("queued", "next"),
    watch("drama", "doing", "Movie"),
    watch("animated", "next", "Anime film"),
    watch("mystery", "hold", "TV series"),
    idea("finished", "done"),
    idea("supper", "idea", "cook"),
    { ...idea("sealed", "idea"), content: null },
  ];
  const pool = (wish: Partial<ListCatWish>) => ids(listCatPool(board, { ...LIST_CAT_ANY, ...wish }, DEFAULT_LIST_SECTIONS));

  it("are all but the finished ones, and never one this device cannot open", () => {
    expect(pool({})).toEqual(["waiting", "queued", "drama", "animated", "mystery", "supper"]);
  });

  it("stay within a section, the movies or series in Watch, and a stage", () => {
    expect(pool({ kind: "cook" })).toEqual(["supper"]);
    expect(pool({ kind: "film" })).toEqual(["drama", "animated"]);
    expect(pool({ kind: "series" })).toEqual(["mystery"]);
    expect(pool({ stage: "next" })).toEqual(["queued", "animated"]);
    expect(pool({ kind: "film", stage: "next" })).toEqual(["animated"]);
    expect(pool({ kind: "cook", stage: "hold" })).toEqual([]);
  });

  it("are counted for every other choice beside what is already chosen", () => {
    const { stages, kinds, total } = listCatChoices(board, { kind: "film", stage: "next" }, DEFAULT_LIST_SECTIONS);
    expect(stages.map(({ label, count }) => `${label} ${count}`)).toEqual(["Any 2", "Ideas 0", "Up next 1", "Doing 1", "On hold 0"]);
    expect(kinds.map(({ label, count }) => `${label} ${count}`)).toEqual(["All 2", "Dates 0", "Watch 2", "Movies 1", "Series 0", "Play 0", "Cook 0"]);
    expect(total).toBe(1);
  });
});

describe("dealing", () => {
  const pool = ["a", "b", "c", "d", "e", "f"].map((id) => idea(id, "idea"));

  it("keeps the second to fifth of different ideas, each as often, and can pick any of them", () => {
    const picks = new Set<string | undefined>();
    const sizes: Record<number, number> = {};
    for (let round = 0; round < 4000; round++) {
      const deck = ids(dealListCat(pool));
      sizes[deck.length] = (sizes[deck.length] ?? 0) + 1;
      expect(new Set(deck).size).toBe(deck.length);
      picks.add(deck.at(-1));
    }
    expect(Object.keys(sizes)).toEqual(["2", "3", "4", "5"]);
    for (const times of Object.values(sizes)) expect(times).toBeGreaterThan(800);
    expect(picks.size).toBe(pool.length);
  });

  it("deals no more than there is", () => {
    const sizes = new Set<number>();
    for (let round = 0; round < 200; round++) sizes.add(dealListCat(pool.slice(0, 3)).length);
    expect([...sizes].sort()).toEqual([2, 3]);
  });

  it("never picks the same idea twice running while there is another", () => {
    const pair = pool.slice(0, 2);
    for (let round = 0; round < 50; round++) expect(dealListCat(pair, "a").at(-1)?.id).toBe("b");
    expect(ids(dealListCat(pool.slice(0, 1), "a"))).toEqual(["a"]);
    expect(dealListCat([])).toEqual([]);
  });
});

it("moves a pick on by one stage, and opens one that is under way", () => {
  expect(Object.entries(LIST_CAT_MOVES).map(([stage, { to }]) => [stage, to])).toEqual([
    ["idea", "next"],
    ["next", "doing"],
    ["doing", null],
    ["hold", "doing"],
    ["done", null],
  ]);
});

it("fits the room to the space it is given", () => {
  const phone = listCatRoom(288, 600);
  expect(phone.room.width * phone.scale).toBeCloseTo(288);
  const short = listCatRoom(1200, 400);
  expect(short.room).not.toBe(phone.room);
  expect(short.room.height * short.scale).toBeCloseTo(400);
});

describe.each([
  ["phone", listCatRoom(358, 424).room],
  ["desktop", listCatRoom(1000, 700).room],
])("the scene on a %s", (_name, room) => {
  const scene = listCatScene(room, 5);
  const at = (index: number, time: number) => {
    const track = scene.tiles[index];
    if (!track) throw new Error("no such tile");
    const point = track.at.filter((moment) => moment <= time).length - 1;
    return { y: track.y?.[point], opacity: track.opacity?.[point], scale: track.scale?.[point] };
  };

  it("runs forwards, inside its own length, with every part of the cat starting and ending folded up", () => {
    for (const { at: times, ...channels } of [...Object.values(scene.cat), ...scene.tiles]) {
      expect(times).toEqual([...times].sort((a, b) => a - b));
      expect(times[0]).toBeGreaterThanOrEqual(0);
      expect(times.at(-1)).toBeLessThanOrEqual(scene.duration);
      for (const points of Object.values(channels)) {
        expect(points).toHaveLength(times.length);
        expect(points.every(Number.isFinite)).toBe(true);
      }
    }
    for (const { rotate = [0], y = [0] } of Object.values(scene.cat)) {
      expect(rotate.at(-1)).toBeCloseTo(rotate[0] ?? NaN);
      expect(y.at(-1)).toBeCloseTo(y[0] ?? NaN);
    }
    expect(Object.keys(scene.cat)).toEqual(["shoulder", "arm", "lid", "pupil", ...LIST_CAT_DRAWING.tail.joints]);
  });

  it("keeps the toes against an idea for as long as it pushes it", () => {
    const { joint, reach, parts } = LIST_CAT_DRAWING.arm;
    const { shoulder, arm } = scene.cat;
    const unit = room.cat.width / LIST_CAT_DRAWING.box.width;
    const toesAt = (time: number) => {
      const point = (shoulder?.at.filter((moment) => moment <= time).length ?? 1) - 1;
      let turn = shoulder?.rotate?.[point] ?? 0;
      let x = room.cat.left + (shoulder?.x?.[point] ?? 0);
      parts.forEach((_, index) => {
        if (index) turn += arm?.rotate?.[point] ?? 0;
        x -= (index < parts.length - 1 ? joint : reach) * unit * Math.cos((turn * Math.PI) / 180);
      });
      return x;
    };
    const touch = (scene.captions[0]?.at ?? 0) + 60;
    const edge = room.tile.left + room.tile.width;
    for (const [time, pushed] of [[touch, 0], [touch + 500, room.push]] as const) expect(Math.abs(toesAt(time) - (edge - pushed))).toBeLessThan(1);
  });

  it("keeps the shoulder inside the body, where nobody sees it slide", () => {
    const { box, arm } = LIST_CAT_DRAWING;
    const unit = room.cat.width / box.width;
    const { x = [], y = [] } = scene.cat.shoulder ?? {};
    // The body's left and right edge at the height of the shoulder, and the table.
    expect(Math.min(...x) / unit + box.left - arm.width / 2).toBeGreaterThan(126);
    expect(Math.max(...x) / unit + box.left + arm.width / 2).toBeLessThan(240);
    expect(Math.max(...y) / unit + box.top + arm.width / 2).toBeLessThan(box.top + box.height);
  });

  it("drops every idea but the last to the floor, and ends on the verdict", () => {
    const floor = room.height - room.table.top - 4;
    for (const pushed of [0, 1, 2, 3]) expect(at(pushed, scene.duration)).toEqual({ y: floor, opacity: 0.5, scale: room.landed });
    expect(at(4, scene.duration)).toEqual({ y: 0, opacity: 1, scale: 1.16 });
    expect(scene.captions).toHaveLength(6);
    expect(new Set(scene.captions.map(({ text }) => text)).size).toBe(6);
    expect(scene.captions.at(-1)?.text).toBe(LIST_CAT_VERDICT);
  });

  it("shows one idea on the table at a time", () => {
    for (const next of [1, 2, 3, 4]) {
      const arrives = scene.tiles[next]?.at[0] ?? 0;
      expect(at(next, arrives).opacity).toBe(0);
      expect(at(next - 1, arrives).y).toBeGreaterThan(0);
    }
  });
});
