import type { Schema } from "@workspace/api-contracts";
import type { ListSection } from "./lists-sections";
import * as z from "./zod";

export const LISTS_ACCESS_QUERY_KEY = ["lists", "access"] as const;
export const LIST_IDEAS_QUERY_KEY = ["lists", "ideas"] as const;
export const LIST_EPISODE_MUTATION_KEY = ["lists", "episode"] as const;
const LIST_SEARCH_QUERY_KEY = ["lists", "search"] as const;
const LIST_PLACE_SEARCH_QUERY_KEY = ["lists", "places"] as const;
const LIST_PLACE_MAP_QUERY_KEY = ["lists", "place-map"] as const;

export function listShareInviteQueryKey(inviteId: string) {
  return ["lists", "invite", inviteId] as const;
}

export const LIST_KINDS = ["date", "watch", "play", "cook"] as const;
export const LIST_STAGES = ["idea", "next", "doing", "hold", "done"] as const;
export type ListKind = (typeof LIST_KINDS)[number];
export type ListStage = (typeof LIST_STAGES)[number];

export const LIST_KIND_LABELS: Record<ListKind, string> = {
  date: "Dates",
  watch: "Watch",
  play: "Play",
  cook: "Cook",
};

/** Each built-in kind's starting colour; the user can pick another for any section. */
export const LIST_KIND_COLORS = {
  date: "rose",
  watch: "blue",
  play: "emerald",
  cook: "amber",
} as const satisfies Record<ListKind, string>;

/** Column titles on the board. */
export const LIST_STAGE_LABELS: Record<ListStage, string> = {
  idea: "Ideas",
  next: "Up next",
  doing: "Doing",
  hold: "On hold",
  done: "Done",
};

/** Segment labels of the stage switch on an open idea. */
export const LIST_STAGE_SWITCH_LABELS: Record<ListStage, string> = {
  idea: "Idea",
  next: "Up next",
  doing: "Doing",
  hold: "On hold",
  done: "Done",
};

/** A section is a built-in kind or one the user added, whose id is client-made. */
export const listSectionIdSchema = z.union([z.enum(LIST_KINDS), z.string().regex(/^[0-9a-f]{32}$/)]);

export function isListKind(kind: string): kind is ListKind {
  return (LIST_KINDS as readonly string[]).includes(kind);
}

/** The section an idea of `kind` shows in: its own, or Dates once its section was removed. */
export function listSectionIdOf(sections: readonly ListSection[], kind: string): string {
  return sections.some((section) => section.id === kind) ? kind : "date";
}

export const LIST_ITEM_ENCRYPTION_KEY_VERSION = 1;

/** Binds an idea's ciphertext to its row, so the server cannot move it onto another. */
export function listItemAad(id: string): string {
  return `list-item:v1:${id}`;
}

export type ListLinkPreview = Schema<"ListLinkPreview">;
export type ListSearchResult = Schema<"ListSearchResult">;
export type ListPlaceResult = Schema<"ListPlaceResult">;

const webUrlSchema = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      const { protocol } = new URL(value);
      return protocol === "https:" || protocol === "http:";
    } catch {
      return false;
    }
  });

const text = (max: number) => z.string().trim().min(1).max(max);

export const LIST_IMAGE_PREFIX = "data:image/webp;base64,";

/** Raised whenever link previews return better pictures, so every linked idea reads its link once more. */
export const LIST_PICTURES_VERSION = 2;

/** Pictures arrive from the API as small WebP data URLs, so viewers never contact an image host. */
const imageSchema = z
  .string()
  .max(400_000)
  .refine((value) => value.startsWith(LIST_IMAGE_PREFIX) && /^[A-Za-z0-9+/=]+$/.test(value.slice(LIST_IMAGE_PREFIX.length)));

export const listLinkSchema = z.object({
  label: text(80),
  url: webUrlSchema,
});

export const listIngredientSchema = z.object({
  name: text(200),
  have: z.boolean(),
});

export const listPlaceSchema = z.object({
  name: text(200),
  area: text(200).optional(),
  /** Where Apple Maps put it, so maps open on the place itself; places typed by hand have none. */
  coordinate: z
    .object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) })
    .optional(),
});

export const listTodoSchema = z.object({
  text: text(300),
  done: z.boolean(),
});

/** A date's day; `id` names this planning, from which each member's account keys its own calendar event, and is missing only on days planned before dates were shared. */
const listPlannedSchema = z.object({
  start: z.string().datetime(),
  end: z.string().datetime(),
  id: z.string().regex(/^[0-9a-f]{32}$/).optional(),
});

export const listItemContentSchema = z.object({
  v: z.literal(1),
  kind: listSectionIdSchema,
  stage: z.enum(LIST_STAGES),
  title: text(300),
  note: z.string().max(4000).optional(),
  source: z
    .object({
      url: webUrlSchema,
      site: text(80).optional(),
      score: z.number().min(0).max(100).optional(),
      year: z.number().int().optional(),
      mediaType: text(40).optional(),
      episodes: z.number().int().positive().optional(),
      runtimeMinutes: z.number().int().positive().optional(),
      servings: text(40).optional(),
      imdbId: z.string().regex(/^tt[0-9]{5,10}$/).optional(),
      englishTitle: text(300).optional(),
    })
    .optional(),
  anime: z.boolean().optional(),
  image: imageSchema.optional(),
  links: z.array(listLinkSchema).max(12).default([]),
  progress: z
    .object({
      current: z.number().int().min(0).max(100_000),
      total: z.number().int().positive().max(100_000).optional(),
    })
    .optional(),
  ingredients: z.array(listIngredientSchema).max(60).default([]),
  steps: z.array(text(1000)).max(40).default([]),
  places: z.array(listPlaceSchema).max(30).optional(),
  todos: z.array(listTodoSchema).max(60).optional(),
  /** A date's place; one saved before places were picked is its name alone. */
  place: z.union([listPlaceSchema, text(200).transform((name): ListPlace => ({ name }))]).optional(),
  cost: text(40).optional(),
  when: text(80).optional(),
  planned: listPlannedSchema.optional(),
  platform: text(80).optional(),
  rating: z.number().int().min(1).max(5).optional(),
  doneAt: z.string().datetime().optional(),
  movedAt: z.string().datetime().optional(),
  order: z.number().optional(),
});

export type ListItemContent = z.infer<typeof listItemContentSchema>;
export type ListLink = z.infer<typeof listLinkSchema>;
export type ListPlace = z.infer<typeof listPlaceSchema>;
export type ListPlanned = z.infer<typeof listPlannedSchema>;

const LIST_DETAIL_TAB_LABELS = {
  watch: "Where to watch",
  progress: "Progress",
  ingredients: "Ingredients",
  steps: "Steps",
  notes: "Notes",
} as const;

export type ListDetailTab = keyof typeof LIST_DETAIL_TAB_LABELS;

/** What an idea calls its text: a description of anything watched or played, else the user's own note. */
export function listNoteWording(kind: string): { label: string; tab: string; placeholder: string } {
  return kind === "watch" || kind === "play"
    ? { label: "Description", tab: "Description", placeholder: "What it is about" }
    : { label: "Note", tab: LIST_DETAIL_TAB_LABELS.notes, placeholder: "Anything to remember" };
}

export function listDetailTabLabel(kind: string, tab: ListDetailTab): string {
  return tab === "notes" ? listNoteWording(kind).tab : LIST_DETAIL_TAB_LABELS[tab];
}

/** The tabs an open idea shows, in order, for each kind. */
export const LIST_DETAIL_TABS: Record<ListKind, readonly ListDetailTab[]> = {
  watch: ["watch", "progress", "notes"],
  cook: ["ingredients", "steps", "notes"],
  play: ["notes"],
  date: ["notes"],
};

/** A date's plan under its day and place, shown together at the top of the open idea: what it costs. */
export const LIST_DATE_PLAN_FIELDS = [{ field: "cost", label: "Cost", placeholder: "Add a cost", maxLength: 40 }] as const;

export type ListDatePlanField = (typeof LIST_DATE_PLAN_FIELDS)[number]["field"];

const FILM_TYPE = /film|movie|special/i;

/** Series and anime count episodes; films, games and everything else do not. */
export function listCountsEpisodes(content: ListItemContent): boolean {
  return content.kind === "watch" && !FILM_TYPE.test(content.source?.mediaType ?? "");
}

/** Sections the user added keep only notes and links. */
const CUSTOM_SECTION_TABS: readonly ListDetailTab[] = ["notes"];

/** The tabs an open idea shows: its kind's, without Progress for anything that has no episodes. */
export function listDetailTabs(content: ListItemContent): readonly ListDetailTab[] {
  const tabs = isListKind(content.kind) ? LIST_DETAIL_TABS[content.kind] : CUSTOM_SECTION_TABS;
  return listCountsEpisodes(content) ? tabs : tabs.filter((tab) => tab !== "progress");
}

const GAME_STORES: Record<string, string> = {
  "steampowered.com": "Steam",
  "steamcommunity.com": "Steam",
  "gog.com": "GOG",
  "epicgames.com": "Epic Games Store",
  "itch.io": "itch.io",
  "nintendo.com": "Nintendo Switch",
  "playstation.com": "PlayStation",
  "xbox.com": "Xbox",
  "apps.apple.com": "App Store",
  "play.google.com": "Google Play",
};

/** Where a game is played, read from its store link, or null for any other link. */
export function listGameStore(url: string): string | null {
  const host = listLinkHost(url);
  if (!host) return null;
  const store = Object.keys(GAME_STORES).find((domain) => host === domain || host.endsWith(`.${domain}`));
  return store ? (GAME_STORES[store] ?? null) : null;
}

/** "Save 50% on Example Quest on Steam" is the game "Example Quest". */
function gameTitle(title: string, store: string | null): string {
  if (store !== "Steam") return title;
  return title.replace(/^Save \d+% on /, "").replace(/ on Steam$/, "");
}

/** An idea as the board shows it; `content` is null when it does not open on this device. */
export type ListIdea = {
  id: string;
  /** The shared list holding the idea; null for the account's own. */
  shareId: string | null;
  createdAt: Date;
  updatedAt: Date;
  content: ListItemContent | null;
};

export function parseListItemContent(value: unknown): ListItemContent | null {
  const parsed = listItemContentSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** `www.example.com` shown as `example.com`; null for a link that does not parse. */
export function listLinkHost(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** Board order: each stage's newest first, Done by when it was finished. */
export function groupListIdeas(
  ideas: readonly ListIdea[],
  section: string | null,
  sections: readonly ListSection[],
): Record<ListStage, ListIdea[]> {
  const groups: Record<ListStage, ListIdea[]> = { idea: [], next: [], doing: [], hold: [], done: [] };
  for (const idea of ideas) {
    if (!idea.content) {
      groups.idea.push(idea);
      continue;
    }
    if (section && listSectionIdOf(sections, idea.content.kind) !== section) continue;
    groups[idea.content.stage].push(idea);
  }
  const placed = (a: ListIdea, b: ListIdea) => listOrderKey(a) - listOrderKey(b) || (a.id < b.id ? -1 : 1);
  for (const stage of LIST_STAGES) groups[stage].sort(placed);
  return groups;
}

/** Where an idea sits in its stage: the place it was dropped in, else newest first by when it got there. */
export function listOrderKey(idea: ListIdea): number {
  const content = idea.content;
  if (content?.order !== undefined) return content.order;
  const moved = content?.movedAt ?? content?.doneAt;
  return -(moved ? Date.parse(moved) : idea.createdAt.getTime());
}

/** The order that places an idea at `index` among the other ideas of a stage, between its new neighbours. */
export function listOrderAt(others: readonly ListIdea[], index: number, now = Date.now()): number {
  const before = others[index - 1];
  const after = others[index];
  if (before && after) return (listOrderKey(before) + listOrderKey(after)) / 2;
  if (after) return listOrderKey(after) - 1;
  if (before) return listOrderKey(before) + 1;
  return -now;
}

/** Ideas per section id; a section without ideas has no entry. */
export function countListIdeasBySection(
  ideas: readonly ListIdea[],
  sections: readonly ListSection[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const idea of ideas) {
    if (!idea.content) continue;
    const section = listSectionIdOf(sections, idea.content.kind);
    counts[section] = (counts[section] ?? 0) + 1;
  }
  return counts;
}

/** Moving to Done stamps when; moving out of it forgets that. */
export function withListStage(content: ListItemContent, stage: ListStage, now = new Date()): ListItemContent {
  if (stage === content.stage) return content;
  // A new stage starts the idea at its top, so the place it had in the old one goes.
  const { doneAt: _doneAt, order: _order, ...rest } = content;
  const movedAt = now.toISOString();
  return stage === "done" ? { ...rest, stage, doneAt: movedAt, movedAt } : { ...rest, stage, movedAt };
}

/** A dragged idea, the stage and place it is over, stamped when the drag began. */
export type ListMove = { id: string; stage: ListStage; order: number; at: string };

/** An idea's content once dropped where `move` says. */
export function withListPlace(content: ListItemContent, move: ListMove): ListItemContent {
  return { ...withListStage(content, move.stage, new Date(move.at)), order: move.order };
}

/** Ideas with a dragged one in the place it is over, until a newer change to it arrives. */
export function withListMove(ideas: ListIdea[], move: ListMove | null): ListIdea[] {
  if (!move) return ideas;
  return ideas.map((idea) => {
    const content = idea.content;
    if (idea.id !== move.id || !content) return idea;
    if (content.movedAt && Date.parse(content.movedAt) > Date.parse(move.at)) return idea;
    return { ...idea, content: withListPlace(content, move) };
  });
}

/** What a pasted link becomes: a new idea of the kind it looks like, or `fallbackKind`. */
export function listContentFromPreview(preview: ListLinkPreview, fallbackKind: string): ListItemContent {
  const source = {
    url: preview.url,
    ...(preview.siteName ? { site: preview.siteName.slice(0, 80) } : {}),
    ...(preview.score != null ? { score: preview.score } : {}),
    ...(preview.year != null ? { year: preview.year } : {}),
    ...(preview.mediaType ? { mediaType: preview.mediaType } : {}),
    ...(preview.episodes != null && preview.episodes > 0 ? { episodes: preview.episodes } : {}),
    ...(preview.runtimeMinutes != null && preview.runtimeMinutes > 0
      ? { runtimeMinutes: preview.runtimeMinutes }
      : {}),
    ...(preview.servings ? { servings: preview.servings } : {}),
    ...(preview.imdbId ? { imdbId: preview.imdbId } : {}),
    ...(preview.englishTitle ? { englishTitle: preview.englishTitle } : {}),
  };
  const kind = preview.kind ?? fallbackKind;
  // A game read from IGDB is played where its first store link points.
  const store =
    kind === "play"
      ? [preview.url, ...preview.related.map((link) => link.url)].map(listGameStore).find(Boolean) ?? null
      : null;
  const content = parseListItemContent({
    v: 1,
    kind,
    stage: "idea",
    title: gameTitle(preview.title, store),
    source,
    ...(store ? { platform: store } : {}),
    ...(preview.anime ? { anime: true } : {}),
    ...(preview.image ? { image: preview.image } : {}),
    ...(preview.description ? { note: preview.description } : {}),
    ...(kind === "watch" && preview.episodes ? { progress: { current: 0, total: preview.episodes } } : {}),
    links: preview.related.filter((link) => link.url !== preview.url).slice(0, LIST_LINKS_MAX),
    ingredients: preview.ingredients.map((name) => ({ name, have: false })),
    steps: [...new Set(preview.steps)].slice(0, LIST_STEPS_MAX),
  });
  return content ?? listContentFromTitle(preview.title || "Untitled idea", kind);
}

/** An idea from a search result alone, for when its page cannot be read. */
export function listContentFromSearchResult(result: ListSearchResult): ListItemContent {
  const content = parseListItemContent({
    v: 1,
    kind: result.kind,
    stage: "idea",
    title: result.title,
    source: {
      url: result.url,
      site: result.site,
      ...(result.score != null ? { score: result.score } : {}),
      ...(result.year != null ? { year: result.year } : {}),
      ...(result.mediaType ? { mediaType: result.mediaType } : {}),
    },
    ...(result.image ? { image: result.image } : {}),
    ...(result.mediaType?.startsWith("Anime") ? { anime: true } : {}),
    ...(result.kind === "play" && listGameStore(result.url) ? { platform: listGameStore(result.url) } : {}),
  });
  return content ?? listContentFromTitle(result.title, result.kind);
}

const LIST_SEARCH_MIN = 2;
const LIST_SEARCH_MAX = 100;

/** The title to search for, or null for a link or text too short to search. */
export function listSearchQuery(text: string): string | null {
  const query = text.trim();
  if (query.length < LIST_SEARCH_MIN || isListLink(query)) return null;
  return query.slice(0, LIST_SEARCH_MAX);
}

export type ListSearchSource = Schema<"ListSearchSource">;

/** The sites a search asks, each on its own so its titles show as soon as it answers. */
export const LIST_SEARCH_SOURCES = ["imdb", "myanimelist", "steam", "igdb", "bgg"] as const satisfies readonly ListSearchSource[];

export const BOARD_GAME_GEEK_URL = "https://boardgamegeek.com";

/** Whether a link is BoardGameGeek's, whose terms ask for its linked logo wherever its data shows. */
export function isBoardGameGeekLink(url: string): boolean {
  return listLinkHost(url) === "boardgamegeek.com";
}

export function listSearchQueryKey(query: string, source: ListSearchSource) {
  return [...LIST_SEARCH_QUERY_KEY, query.toLowerCase(), source] as const;
}

/** One site's titles for a search. */
export type ListSearchAnswer = { source: ListSearchSource; results: readonly ListSearchResult[] };

/** MyAnimeList's row for an anime IMDb also lists, and IGDB's for a game Steam sells, say more. */
const RICHER_SOURCES: ReadonlySet<ListSearchSource> = new Set<ListSearchSource>(["myanimelist", "igdb"]);

function plainTitle(title: string): string {
  return title.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

function sameListTitle(a: ListSearchResult, b: ListSearchResult): boolean {
  return a.kind === b.kind && a.year != null && a.year === b.year && plainTitle(a.title) === plainTitle(b.title);
}

/** Two sites' rows can be one title, but a board game never is the video game of the same name. */
function mergesListSites(a: ListSearchSource, b: ListSearchSource): boolean {
  return a !== b && a !== "bgg" && b !== "bgg";
}

function titleWords(title: string): string[] {
  return title.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** 0 for the title asked for, 1 for one starting with it, 2 for one holding each word, else 3. */
function listTitleMatch(query: string, title: string): number {
  const wanted = plainTitle(query);
  const plain = plainTitle(title);
  if (plain === wanted) return 0;
  if (plain.startsWith(wanted)) return 1;
  const words = titleWords(title);
  return titleWords(query).every((word) => words.some((own) => own.startsWith(word))) ? 2 : 3;
}

/** Whether a title still holds every word typed, so an earlier search's rows stay only while they fit the newer one. */
export function listTitleFits(query: string, title: string): boolean {
  return listTitleMatch(query, title) < 3;
}

function withoutAccents(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "");
}

type ListIdeaText = { label: string; text: string; words: string[]; prose: boolean };

/** What an idea says beside its title, each part under the name an open idea gives it. */
function listIdeaTexts(content: ListItemContent): ListIdeaText[] {
  const { source, places = [], place, todos = [], ingredients, links, platform, when, cost } = content;
  const spots = [...(place ? [place] : []), ...places].map(({ name, area }) => [name, area].filter(Boolean).join(", "));
  const part = (label: string, texts: readonly (string | number | null | undefined)[], prose = false): ListIdeaText => {
    const text = texts.filter((value) => value != null && value !== "").join(" · ");
    return { label, text, words: titleWords(withoutAccents(text)), prose };
  };
  return [
    part(spots.length > 1 ? LIST_BLOCK_LABELS.places.label : "Place", spots),
    part(LIST_BLOCK_LABELS.todos.label, todos.map((todo) => todo.text)),
    part(LIST_DETAIL_TAB_LABELS.ingredients, ingredients.map((item) => item.name)),
    part(LIST_BLOCK_LABELS.links.label, links.map((link) => link.label)),
    part(LIST_BLOCK_LABELS.when.label, [when]),
    part(LIST_BLOCK_LABELS.budget.label, [cost]),
    part("Details", [source?.englishTitle, source?.site, source?.year, source?.mediaType, platform]),
    part(listNoteWording(content.kind).label, [content.note], true),
    part(LIST_DETAIL_TAB_LABELS.steps, content.steps, true),
  ];
}

/** In long text a short word counts only whole, or "star" would find every "starring". */
function holdsWord({ words, prose }: ListIdeaText, word: string): boolean {
  return words.some((own) => own === word || ((!prose || word.length > 4) && own.startsWith(word)));
}

/** Words typed apart also find a name written as one, like "board game" in BoardGameGeek. */
function holdsName({ words, prose }: ListIdeaText, plain: string): boolean {
  return !prose && words.some((own) => own.startsWith(plain));
}

function isNamedSo(query: string, content: ListItemContent): boolean {
  const title = withoutAccents(content.title);
  return plainTitle(title).includes(plainTitle(query)) || listTitleFits(query, title);
}

function titleMisses(query: string, content: ListItemContent): string[] {
  const own = titleWords(withoutAccents(content.title));
  return titleWords(query).filter((word) => !own.some((candidate) => candidate.startsWith(word)));
}

/** The ideas holding every word typed, found on the device: those named so first, else in the order given. */
export function findListIdeas(ideas: readonly ListIdea[], text: string): ListIdea[] {
  const query = withoutAccents(text);
  const plain = plainTitle(query);
  if (!plain) return [...ideas];
  const named: ListIdea[] = [];
  const others: ListIdea[] = [];
  for (const idea of ideas) {
    const content = idea.content;
    if (!content) continue;
    if (isNamedSo(query, content)) {
      named.push(idea);
      continue;
    }
    const texts = listIdeaTexts(content);
    const everyWord = titleMisses(query, content).every((word) => texts.some((part) => holdsWord(part, word)));
    if (everyWord || texts.some((part) => holdsName(part, plain))) others.push(idea);
  }
  return [...named, ...others];
}

export type ListTextPart = { text: string; hit: boolean };

/** Text cut where it holds what was typed, so a found idea shows why it was found. */
export function markListMatches(text: string, typed: string): ListTextPart[] {
  const query = withoutAccents(typed);
  const plain = plainTitle(query);
  const wanted = [plain, ...titleWords(query)].sort((a, b) => b.length - a.length);
  const source = text.normalize("NFC");
  const parts: ListTextPart[] = [];
  let end = 0;
  for (const match of plain ? source.matchAll(/[\p{L}\p{N}]+/gu) : []) {
    const own = withoutAccents(match[0]).toLowerCase();
    const word = wanted.find((candidate) => own.startsWith(candidate));
    const from = word ? 0 : plain.length > 1 ? own.indexOf(plain) : -1;
    if (from < 0) continue;
    const start = match.index + from;
    if (start > end) parts.push({ text: source.slice(end, start), hit: false });
    end = start + (word ?? plain).length;
    parts.push({ text: source.slice(start, end), hit: true });
  }
  if (end < source.length) parts.push({ text: source.slice(end), hit: false });
  return parts;
}

const MENTION_LEAD = 14;

/** Where an idea not named so holds what was typed, cut to start just before it; null when its title says it. */
export function listIdeaMention(content: ListItemContent, typed: string): { label: string; text: string } | null {
  const query = withoutAccents(typed);
  const plain = plainTitle(query);
  if (!plain || isNamedSo(query, content)) return null;
  const missing = titleMisses(query, content);
  let best: ListIdeaText | null = null;
  let most = 0;
  for (const part of listIdeaTexts(content)) {
    const held = holdsName(part, plain) ? missing.length : missing.filter((word) => holdsWord(part, word)).length;
    if (held <= most) continue;
    best = part;
    most = held;
  }
  if (!best) return null;
  const [lead] = markListMatches(best.text, typed);
  const before = lead && !lead.hit ? lead.text.length : 0;
  const cut = before > MENTION_LEAD + 8 ? best.text.indexOf(" ", before - MENTION_LEAD) + 1 : 0;
  return { label: best.label, text: cut > 0 ? `…${best.text.slice(cut)}` : best.text };
}

/** One list across all sites, one row per title: the section in view's kind first, then the closest titles, each site's best before anyone's second; a title two sites found keeps the richer site's details. */
export function mergeListSearchAnswers(
  query: string,
  answers: readonly ListSearchAnswer[],
  kind: string | null = null,
): ListSearchResult[] {
  const rows: { source: ListSearchSource; result: ListSearchResult; place: number }[] = [];
  for (const { source, results } of answers) {
    results.forEach((result, place) => {
      const index = rows.findIndex(
        (row) => row.result.url === result.url || (sameListTitle(row.result, result) && mergesListSites(row.source, source)),
      );
      const existing = rows[index];
      if (!existing) {
        rows.push({ source, result, place });
        return;
      }
      const richer = RICHER_SOURCES.has(source) && !RICHER_SOURCES.has(existing.source);
      const kept = richer ? { source, result } : existing;
      const image = kept.result.image ?? (richer ? existing.result.image : result.image);
      rows[index] = { source: kept.source, result: { ...kept.result, image }, place: Math.min(place, existing.place) };
    });
  }
  const ranked = rows.map(({ result, place }) => ({
    result,
    place,
    other: result.kind === kind ? 0 : 1,
    match: listTitleMatch(query, result.title),
  }));
  // Array sort is stable, so equal rows stay in the order their sites answered.
  ranked.sort((a, b) => a.other - b.other || a.match - b.match || a.place - b.place);
  return ranked.map((row) => row.result);
}

/** "Anime · 2023 · MyAnimeList 9.24", or what of it is known. */
export function listSearchResultSummary(result: ListSearchResult): string {
  const site = result.score != null ? `${result.site} ${result.score}` : result.site;
  return [result.mediaType, result.year, site].filter((part) => part != null && part !== "").join(" · ");
}

/** A typed idea without a link. */
export function listContentFromTitle(title: string, kind: string): ListItemContent {
  return { v: 1, kind, stage: "idea", title: title.trim(), links: [], ingredients: [], steps: [] };
}

/** True when the pasted text is a web link to read rather than an idea's title. */
export function isListLink(value: string): boolean {
  return webUrlSchema.safeParse(value.trim()).success;
}

/** How far a show in progress has got, else its section's `label` and where it happens: "6 of 28 episodes", "Play · Steam". */
export function listDoingSummary(content: ListItemContent, label: string): string {
  const progress = content.progress;
  if (listCountsEpisodes(content)) {
    if (!progress) return "0 episodes";
    if (progress.total) return `${progress.current} of ${progress.total} episodes`;
    return progress.current === 1 ? "1 episode" : `${progress.current} episodes`;
  }
  const host = content.source ? listLinkHost(content.source.url) : null;
  const store = content.source ? listGameStore(content.source.url) : null;
  const where = store ?? content.platform ?? content.place?.name ?? content.links[0]?.label ?? host;
  return where ? `${label} · ${where}` : label;
}

/** "8.6 IMDb · 2022 · 9 episodes", or what of it is known. */
export function listSourceSummary(content: ListItemContent): string {
  const source = content.source;
  if (!source) return content.platform ?? content.place?.name ?? "";
  const parts = [
    source.score != null ? `${source.score} ${source.site ?? ""}`.trim() : source.site,
    source.year,
    source.mediaType,
    source.episodes ? `${source.episodes} episodes` : null,
    source.runtimeMinutes && !source.episodes ? `${source.runtimeMinutes} min` : null,
    source.servings,
  ];
  return parts.filter((part) => part != null && part !== "").join(" · ");
}

const LIST_PROGRESS_MAX = 100_000;
export const LIST_LINKS_MAX = 12;
export const LIST_INGREDIENTS_MAX = 60;
export const LIST_STEPS_MAX = 40;

export function listEpisodeProgress(content: ListItemContent) {
  const { current, total } = content.progress ?? { current: 0 };
  return { current, total, canRemove: current > 0, canAdd: current < (total ?? LIST_PROGRESS_MAX) };
}

export function withListProgressCurrent(content: ListItemContent, count: number) {
  const current = Math.min(content.progress?.total ?? LIST_PROGRESS_MAX, Math.max(0, count));
  return { ...content, progress: { ...content.progress, current } };
}

/** Moves progress by `delta`, kept between 0 and the total when there is one. */
export function stepListProgress(content: ListItemContent, delta: number): ListItemContent {
  return withListProgressCurrent(content, (content.progress?.current ?? 0) + delta);
}

/** Sets or clears the total; progress past a smaller total is pulled back to it. */
export function withListProgressTotal(content: ListItemContent, total: number | undefined): ListItemContent {
  const ceiling = total && total > 0 ? Math.min(Math.floor(total), LIST_PROGRESS_MAX) : undefined;
  const current = Math.min(content.progress?.current ?? 0, ceiling ?? LIST_PROGRESS_MAX);
  return { ...content, progress: ceiling ? { current, total: ceiling } : { current } };
}

export function listIngredientsToBuy(content: ListItemContent): number {
  return content.ingredients.filter((ingredient) => !ingredient.have).length;
}

export function toggleListIngredient(content: ListItemContent, index: number): ListItemContent {
  return {
    ...content,
    ingredients: content.ingredients.map((ingredient, at) =>
      at === index ? { ...ingredient, have: !ingredient.have } : ingredient,
    ),
  };
}

/** Adds a typed ingredient; blank ones, ones already listed (ignoring case) and ones past the limit are skipped. */
export function addListIngredient(content: ListItemContent, name: string): ListItemContent {
  const trimmed = name.trim().slice(0, 200);
  const known = content.ingredients.some((entry) => entry.name.toLowerCase() === trimmed.toLowerCase());
  if (!trimmed || known || content.ingredients.length >= LIST_INGREDIENTS_MAX) return content;
  return { ...content, ingredients: [...content.ingredients, { name: trimmed, have: false }] };
}

export function removeListIngredient(content: ListItemContent, index: number): ListItemContent {
  return { ...content, ingredients: content.ingredients.filter((_, at) => at !== index) };
}

/** Adds a typed step at the end; blank ones, ones already listed and ones past the limit are skipped. */
export function addListStep(content: ListItemContent, step: string): ListItemContent {
  const trimmed = step.trim().slice(0, 1000);
  if (!trimmed || content.steps.includes(trimmed) || content.steps.length >= LIST_STEPS_MAX) return content;
  return { ...content, steps: [...content.steps, trimmed] };
}

export function removeListStep(content: ListItemContent, index: number): ListItemContent {
  return { ...content, steps: content.steps.filter((_, at) => at !== index) };
}

/** Adds a link, replacing one with the same address; past the limit nothing changes. */
export function withListLink(content: ListItemContent, link: ListLink): ListItemContent {
  const others = content.links.filter((entry) => entry.url !== link.url);
  if (others.length >= LIST_LINKS_MAX) return content;
  return { ...content, links: [...others, link] };
}

export function removeListLink(content: ListItemContent, index: number): ListItemContent {
  return { ...content, links: content.links.filter((_, at) => at !== index) };
}

export const LIST_PLACES_MAX = 30;
export const LIST_TODOS_MAX = 60;

/** A typed place, its area after the first comma: "Nara Park, Nara". */
export function listPlaceFromText(value: string): ListPlace | null {
  const [name = "", ...rest] = value.split(",");
  const area = rest.join(",").trim().slice(0, 200);
  const trimmed = name.trim().slice(0, 200);
  if (!trimmed) return null;
  return area ? { name: trimmed, area } : { name: trimmed };
}

/** A place Apple Maps suggested, with its address as its area. */
export function listPlaceFromResult(result: ListPlaceResult): ListPlace {
  const name = result.name.trim().slice(0, 200);
  const area = result.address?.trim().slice(0, 200);
  const coordinate = { latitude: result.latitude, longitude: result.longitude };
  return area ? { name, area, coordinate } : { name, coordinate };
}

/** Adds a picked or typed place; blank ones, ones already listed (ignoring case) and ones past the limit are skipped. */
export function addListPlace(content: ListItemContent, value: string | ListPlace): ListItemContent {
  const place = typeof value === "string" ? listPlaceFromText(value) : value;
  const places = content.places ?? [];
  const label = (entry: ListPlace) => listPlaceLabel(entry).toLowerCase();
  if (!place || places.length >= LIST_PLACES_MAX || places.some((entry) => label(entry) === label(place))) return content;
  return { ...content, places: [...places, place] };
}

export function removeListPlace(content: ListItemContent, index: number): ListItemContent {
  return { ...content, places: (content.places ?? []).filter((_, at) => at !== index) };
}

/** An idea's place changed to another; changed to one it already lists, the two become one. */
export function replaceListPlace(content: ListItemContent, index: number, place: ListPlace): ListItemContent {
  const places = content.places ?? [];
  const label = listPlaceLabel(place).toLowerCase();
  if (places.some((entry, at) => at !== index && listPlaceLabel(entry).toLowerCase() === label)) return removeListPlace(content, index);
  return { ...content, places: places.map((entry, at) => (at === index ? place : entry)) };
}

/** A date with its place, or without one. */
export function withListWhere(content: ListItemContent, place: ListPlace | null): ListItemContent {
  const { place: _previous, ...rest } = content;
  return place ? { ...rest, place } : rest;
}

/** "Nara Park, Nara": the place and its area on one line. */
export function listPlaceLabel(place: ListPlace): string {
  return place.area ? `${place.name}, ${place.area}` : place.name;
}

export const LIST_MAPS_APPS = [
  { app: "apple", label: "Apple Maps" },
  { app: "google", label: "Google Maps" },
] as const;
export type ListMapsApp = (typeof LIST_MAPS_APPS)[number]["app"];

/** The place in Apple or Google Maps, opened only when the user asks: Apple Maps pins it where Apple found it, Google Maps searches its name and address. */
export function listPlaceMapsUrl(place: ListPlace, app: ListMapsApp): string {
  const query = encodeURIComponent(listPlaceLabel(place));
  if (app === "google") return `https://www.google.com/maps/search/?api=1&query=${query}`;
  const at = place.coordinate;
  return at ? `https://maps.apple.com/?q=${encodeURIComponent(place.name)}&ll=${at.latitude},${at.longitude}` : `https://maps.apple.com/?q=${query}`;
}

/** The places to suggest for what is typed, or null for text too short to search. */
export function listPlaceSearchQuery(text: string): string | null {
  const query = text.trim();
  return query.length < LIST_SEARCH_MIN ? null : query.slice(0, LIST_SEARCH_MAX);
}

export function listPlaceSearchQueryKey(query: string) {
  return [...LIST_PLACE_SEARCH_QUERY_KEY, query.toLowerCase()] as const;
}

export type ListMapColorScheme = Schema<"ListMapColorScheme">;

/** Where a place's map is centred, to the five decimals the API asks Apple for. */
export function listPlaceMapCentre(place: { latitude: number; longitude: number }): string {
  return `${place.latitude.toFixed(5)},${place.longitude.toFixed(5)}`;
}

export function listPlaceMapQueryKey(centre: string, scheme: ListMapColorScheme) {
  return [...LIST_PLACE_MAP_QUERY_KEY, centre, scheme] as const;
}

/** "800 m", "4.2 km", "45 km" or "7,900 km". */
export function listPlaceDistanceLabel(km: number): string {
  if (km < 1) return `${Math.max(100, Math.round(km * 10) * 100)} m`;
  if (km < 10) return `${km.toFixed(1).replace(/\.0$/, "")} km`;
  return `${String(Math.round(km)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} km`;
}

/** What a found place's second line says: its town, else its address, and how far it is. */
export function listPlaceResultDetail(result: ListPlaceResult): string {
  const distance = result.distanceKm === null ? null : listPlaceDistanceLabel(result.distanceKm);
  return [result.locality ?? result.address, distance].filter(Boolean).join(" · ");
}

/** A found place's key among the results: the API lists each place once, so its name and spot tell them apart. */
export function listPlaceResultKey(result: ListPlaceResult): string {
  return `${result.name}\n${result.latitude},${result.longitude}`;
}

/** A found place's name in parts, the start of each word that begins with a typed word marked, as search fields bold what matched. */
export function listPlaceNameParts(name: string, typed: string): { text: string; match: boolean }[] {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  const parts: { text: string; match: boolean }[] = [];
  let at = 0;
  for (const word of name.matchAll(/[\p{L}\p{N}]+/gu)) {
    const start = word.index ?? at;
    const lower = word[0].toLowerCase();
    const length = Math.max(0, ...words.filter((typedWord) => lower.startsWith(typedWord)).map((typedWord) => typedWord.length));
    if (length === 0) continue;
    if (start > at) parts.push({ text: name.slice(at, start), match: false });
    parts.push({ text: name.slice(start, start + length), match: true });
    at = start + length;
  }
  if (at < name.length) parts.push({ text: name.slice(at), match: false });
  return parts;
}

/** Adds a typed to-do at the end; blank ones, ones already listed (ignoring case) and ones past the limit are skipped. */
export function addListTodo(content: ListItemContent, value: string): ListItemContent {
  const trimmed = value.trim().slice(0, 300);
  const todos = content.todos ?? [];
  const known = todos.some((todo) => todo.text.toLowerCase() === trimmed.toLowerCase());
  if (!trimmed || known || todos.length >= LIST_TODOS_MAX) return content;
  return { ...content, todos: [...todos, { text: trimmed, done: false }] };
}

export function toggleListTodo(content: ListItemContent, index: number): ListItemContent {
  return { ...content, todos: (content.todos ?? []).map((todo, at) => (at === index ? { ...todo, done: !todo.done } : todo)) };
}

export function removeListTodo(content: ListItemContent, index: number): ListItemContent {
  return { ...content, todos: (content.todos ?? []).filter((_, at) => at !== index) };
}

/** "1 of 3", what is ticked off of an idea's to-do list. */
export function listTodosSummary(content: ListItemContent): string {
  const todos = content.todos ?? [];
  return `${todos.filter((todo) => todo.done).length} of ${todos.length}`;
}

/** The parts an idea's notes can hold beside its note, in the order they show. */
export const LIST_BLOCKS = ["places", "todos", "links", "when", "budget"] as const;
export type ListBlock = (typeof LIST_BLOCKS)[number];

export const LIST_BLOCK_LABELS: Record<ListBlock, { label: string; detail: string }> = {
  places: { label: "Places", detail: "Somewhere to go, opens in Maps" },
  todos: { label: "To do", detail: "Things to book, see or try" },
  links: { label: "Links", detail: "A page to come back to" },
  when: { label: "When", detail: "A date, a stretch of days or a season" },
  budget: { label: "Budget", detail: "What it will roughly cost" },
};

function listBlockFilled(content: ListItemContent, block: ListBlock): boolean {
  switch (block) {
    case "places":
      return (content.places ?? []).length > 0;
    case "todos":
      return (content.todos ?? []).length > 0;
    case "links":
      return content.links.length > 0 || content.source !== undefined;
    case "when":
      return Boolean(content.when);
    case "budget":
      return Boolean(content.cost);
  }
}

/** A date keeps its day and cost in its plan; a "when" written before days were picked still shows until it is cleared. */
function inDatePlan(content: ListItemContent, block: ListBlock): boolean {
  return content.kind === "date" && (block === "budget" || (block === "when" && !content.when));
}

/** The blocks an idea's notes show: those with something in them and those just added. */
export function listShownBlocks(content: ListItemContent, added: readonly ListBlock[]): ListBlock[] {
  return LIST_BLOCKS.filter((block) => !inDatePlan(content, block) && (added.includes(block) || listBlockFilled(content, block)));
}

/** What the Add menu still offers once `shown` are on the page. */
export function listOfferedBlocks(content: ListItemContent, shown: readonly ListBlock[]): ListBlock[] {
  return LIST_BLOCKS.filter((block) => !shown.includes(block) && !inDatePlan(content, block));
}

/** What one of an open idea's round buttons does. */
export type ListIdeaAction =
  | { type: "watch" }
  | { type: "link"; label: string; url: string }
  | { type: "when" }
  | { type: "places" }
  | { type: "maps"; place: ListPlace }
  | { type: "episode" }
  | { type: "toBuy"; count: number }
  | { type: "todos"; summary: string }
  | { type: "note" }
  | { type: "add" };

/** A game's store page: the first of its links a store sells it on, else its own link. */
function listGameLink(content: ListItemContent): { label: string; url: string } | null {
  const urls = [content.source?.url, ...content.links.map((link) => link.url)].filter((url): url is string => Boolean(url));
  const url = urls.find((candidate) => listGameStore(candidate)) ?? urls[0];
  if (!url) return null;
  return { label: listGameStore(url) ?? content.source?.site ?? listLinkHost(url) ?? "Open", url };
}

function listMainAction(content: ListItemContent): ListIdeaAction {
  if (content.kind === "watch") return { type: "watch" };
  if (content.kind === "date") return { type: "when" };
  if (content.kind === "cook" && content.source) return { type: "link", label: "Recipe", url: content.source.url };
  const game = content.kind === "play" ? listGameLink(content) : null;
  if (game) return { type: "link", ...game };
  if (!isListKind(content.kind) && (content.places ?? []).length > 0) return { type: "places" };
  return { type: "note" };
}

function listNextAction(content: ListItemContent, main: ListIdeaAction): ListIdeaAction {
  if (listCountsEpisodes(content) && content.stage !== "done") return { type: "episode" };
  if (content.kind === "cook" && content.ingredients.length > 0) return { type: "toBuy", count: listIngredientsToBuy(content) };
  if (content.kind === "date" && content.place) return { type: "maps", place: content.place };
  if ((content.todos ?? []).length > 0) return { type: "todos", summary: listTodosSummary(content) };
  return main.type === "note" ? { type: "add" } : { type: "note" };
}

/** An open idea's two round buttons beside its stage: the one thing to do with it, then the next small step. */
export function listIdeaActions(content: ListItemContent): [ListIdeaAction, ListIdeaAction] {
  const main = listMainAction(content);
  return [main, listNextAction(content, main)];
}

/** The new event a date idea is scheduled as: its title, and its place as the location. */
export function listEventSeed(content: ListItemContent): { title: string; location?: string } {
  // Event titles stop at 255 characters, list titles at 300.
  const title = content.title.slice(0, 255);
  return content.place ? { title, location: listPlaceLabel(content.place).slice(0, 255) } : { title };
}
