import { LIST_STAGE_LABELS, listSectionIdOf, listWatchType, type ListIdea, type ListStage } from "./lists";
import type { ListSection } from "./lists-sections";

/** With one idea there is nothing for the cat to choose between. */
export const LIST_CAT_MIN_IDEAS = 2;

function shuffled<T>(items: readonly T[], random: () => number): T[] {
  return items
    .map((item) => ({ item, place: random() }))
    .sort((a, b) => a.place - b.place)
    .map(({ item }) => item);
}

/** The films and the series in Watch, which the cat can be held to like a section. */
const WATCH_TYPES = [
  { id: "film", label: "Movies", icon: "film" },
  { id: "series", label: "Series", icon: "tv" },
] as const;

/** Every stage but Done, which is over. */
const CAT_STAGES = ["idea", "next", "doing", "hold"] as const;

/** What the cat is held to: a section or one of `WATCH_TYPES`, and a stage; null is any. */
export type ListCatWish = { kind: string | null; stage: (typeof CAT_STAGES)[number] | null };

export const LIST_CAT_ANY: ListCatWish = { kind: null, stage: null };

/** The ideas the cat chooses between. */
export function listCatPool(ideas: readonly ListIdea[], { kind, stage }: ListCatWish, sections: readonly ListSection[]): ListIdea[] {
  const type = WATCH_TYPES.find(({ id }) => id === kind);
  return ideas.filter(({ content }) => {
    if (!content || content.stage === "done" || (stage && content.stage !== stage)) return false;
    if (type) return listWatchType(content) === type.id;
    return !kind || listSectionIdOf(sections, content.kind) === kind;
  });
}

/** What the cat can be held to instead of `wish`, each with how many ideas that leaves it. */
export function listCatChoices(ideas: readonly ListIdea[], wish: ListCatWish, sections: readonly ListSection[]) {
  const count = (change: Partial<ListCatWish>) => listCatPool(ideas, { ...wish, ...change }, sections).length;
  const kinds = sections.flatMap((section): ListSection[] =>
    section.id === "watch" ? [section, ...WATCH_TYPES.map((type) => ({ ...type, color: section.color }))] : [section],
  );
  return {
    stages: [
      { stage: null, label: "Any", count: count({ stage: null }) },
      ...CAT_STAGES.map((stage) => ({ stage, label: LIST_STAGE_LABELS[stage], count: count({ stage }) })),
    ],
    kinds: [
      { kind: null, label: "All", section: null, count: count({ kind: null }) },
      ...kinds.map((section) => ({ kind: section.id, label: section.label, section, count: count({ kind: section.id }) })),
    ],
    total: count({}),
  };
}

/** What can be done with a pick in each stage: move it on, or open one that has nowhere to go. */
export const LIST_CAT_MOVES: Record<ListStage, { label: string; to: ListStage | null }> = {
  idea: { label: "Put it in Up next", to: "next" },
  next: { label: "Start it now", to: "doing" },
  doing: { label: "Open it", to: null },
  hold: { label: "Pick it up again", to: "doing" },
  done: { label: "Open it", to: null },
};

const DECK_MAX = 5;

/** Two to five random ideas: the cat pushes each off the table but the last, which is its pick and never `last` again while there is another. */
export function dealListCat(pool: readonly ListIdea[], last?: string, random: () => number = Math.random): ListIdea[] {
  const sizes = Math.min(pool.length, DECK_MAX) - LIST_CAT_MIN_IDEAS + 1;
  const deck = shuffled(pool, random).slice(0, LIST_CAT_MIN_IDEAS + Math.floor(random() * sizes));
  return deck.at(-1)?.id === last ? deck.reverse() : deck;
}
