import { DEFAULT_LIST_SECTIONS } from "../lists-sections";
import {
  LIST_DETAIL_TABS,
  LIST_PLACES_MAX,
  addListPlace,
  addListTodo,
  listOfferedBlocks,
  listPlaceDistanceLabel,
  listPlaceFromResult,
  listPlaceFromText,
  listPlaceMapCentre,
  listPlaceMapQueryKey,
  listPlaceMapsUrl,
  listPlaceNameParts,
  listPlaceResultDetail,
  listShownBlocks,
  listTodosSummary,
  removeListPlace,
  replaceListPlace,
  toggleListTodo,
  listCountsEpisodes,
  listDetailTabLabel,
  listDetailTabs,
  listDoingSummary,
  listEpisodeProgress,
  listEventSeed,
  listIdeaActions,
  listGameStore,
  addListIngredient,
  addListStep,
  findListIdeas,
  groupListIdeas,
  listIdeaMention,
  markListMatches,
  isBoardGameGeekLink,
  isListLink,
  listContentFromPreview,
  listContentFromSearchResult,
  listSearchQuery,
  listSearchResultSummary,
  mergeListSearchAnswers,
  listIngredientsToBuy,
  listItemAad,
  listSourceSummary,
  parseListItemContent,
  removeListIngredient,
  removeListLink,
  removeListStep,
  stepListProgress,
  toggleListIngredient,
  withListLink,
  withListProgressTotal,
  withListWhere,
  listNoteWording,
  listOrderAt,
  withListMove,
  withListStage,
  type ListIdea,
  type ListItemContent,
  type ListLinkPreview,
} from "../lists";
import {
  listOwnSite,
  listOwnSiteUrl,
  listStreamingServiceUrl,
  listWatchTarget,
  listWhereToWatchQueryKey,
  listWhereToWatchRequest,
  listShownStages,
  listStageVisibility,
  listsPreferencesSchema,
  type ListsPreferences,
} from "../lists-watch";
import { readUserSettingsPreferences, splitUserSettingsUpdate } from "../user-settings-preferences";

const content = (overrides: Partial<ListItemContent> = {}): ListItemContent => ({
  v: 1,
  kind: "watch",
  stage: "idea",
  title: "Example show",
  links: [],
  ingredients: [],
  steps: [],
  ...overrides,
});

const idea = (id: string, at: string, value: ListItemContent | null): ListIdea => ({
  id,
  shareId: null,
  createdAt: new Date(at),
  updatedAt: new Date(at),
  content: value,
});

const preview = (overrides: Partial<ListLinkPreview> = {}): ListLinkPreview => ({
  url: "https://recipes.example.com/curry/",
  source: "web",
  kind: null,
  title: "Weeknight curry",
  description: null,
  siteName: "Cozy Kitchen",
  score: null,
  year: null,
  mediaType: null,
  episodes: null,
  runtimeMinutes: null,
  ingredients: [],
  servings: null,
  image: null,
  imdbId: null,
  englishTitle: null,
  anime: false,
  related: [],
  steps: [],
  ...overrides,
});

describe("list item content", () => {
  it("binds ciphertext to the row id", () => {
    expect(listItemAad("0123")).toBe("list-item:v1:0123");
  });

  it("opens valid content and fills empty lists", () => {
    expect(parseListItemContent({ v: 1, kind: "cook", stage: "next", title: " Curry " })).toEqual({
      v: 1,
      kind: "cook",
      stage: "next",
      title: "Curry",
      links: [],
      ingredients: [],
      steps: [],
    });
  });

  it("refuses content that would reach a script, another host or an unknown version", () => {
    expect(parseListItemContent({ ...content(), links: [{ label: "x", url: "javascript:alert(1)" }] })).toBeNull();
    expect(parseListItemContent({ ...content(), image: "https://images.example.com/poster.jpg" })).toBeNull();
    expect(parseListItemContent({ ...content(), image: "data:image/svg+xml;base64,PHN2Zz4=" })).toBeNull();
    expect(parseListItemContent({ ...content(), image: "data:image/webp;base64,AAAA\"onerror=x" })).toBeNull();
    expect(parseListItemContent({ ...content(), v: 2 })).toBeNull();
    expect(parseListItemContent(null)).toBeNull();
    expect(parseListItemContent({ ...content(), image: "data:image/webp;base64,UklGRg==" })?.image).toBe(
      "data:image/webp;base64,UklGRg==",
    );
  });

  it("tells links from typed ideas", () => {
    expect(isListLink(" https://myanimelist.net/anime/1/ ")).toBe(true);
    expect(isListLink("Pottery class for two")).toBe(false);
    expect(isListLink("ftp://files.example.com/")).toBe(false);
  });
});

describe("searching titles", () => {
  const frieren = {
    kind: "watch" as const,
    title: "Frieren: Beyond Journey's End",
    url: "https://myanimelist.net/anime/52991/",
    site: "MyAnimeList",
    mediaType: "Anime",
    year: 2023,
    score: 9.3,
    image: "data:image/webp;base64,UklGRg==",
  };
  const game = { ...frieren, kind: "play" as const, title: "Harbour Lights", url: "https://store.example.com/1", site: "Steam", mediaType: "Game", year: null, score: null, image: null };

  it("searches typed titles only, never links or a single letter", () => {
    expect(listSearchQuery("  frieren ")).toBe("frieren");
    expect(listSearchQuery("f")).toBeNull();
    expect(listSearchQuery("https://myanimelist.net/anime/52991/")).toBeNull();
    expect(listSearchQuery("x".repeat(150))).toHaveLength(100);
  });

  it("describes a result by what is known of it", () => {
    expect(listSearchResultSummary(frieren)).toBe("Anime · 2023 · MyAnimeList 9.3");
    expect(listSearchResultSummary(game)).toBe("Game · Steam");
  });

  it("ranks one list across sites by how closely each title matches, not by which site answered first", () => {
    const imdb = (title: string, id: number) => ({ ...frieren, title, url: `https://www.imdb.com/title/tt000000${id}/`, site: "IMDb", mediaType: "TV series", year: 2010 + id });
    const steam = (title: string, id: number) => ({ ...game, title, url: `https://store.steampowered.com/app/${id}/` });
    const answers = [
      { source: "imdb" as const, results: [imdb("Hollow Kingdom", 1), imdb("The Hollow Knight Story", 2)] },
      { source: "steam" as const, results: [steam("Hollow Knight: Silksong", 3), steam("Hollow Knight", 4)] },
    ];
    expect(mergeListSearchAnswers("hollow knight", answers).map((row) => row.title)).toEqual([
      "Hollow Knight",
      "Hollow Knight: Silksong",
      "The Hollow Knight Story",
      "Hollow Kingdom",
    ]);
    expect(mergeListSearchAnswers("hollow", answers).map((row) => row.title)).toEqual([
      "Hollow Kingdom",
      "Hollow Knight: Silksong",
      "Hollow Knight",
      "The Hollow Knight Story",
    ]);
    expect(mergeListSearchAnswers("hollow", answers, "play").map((row) => row.kind)).toEqual(["play", "play", "watch", "watch"]);
  });

  it("merges each site's answer as it comes, keeping one row per title with the richer site's details", () => {
    const imdbShow = { ...frieren, title: "Example Quest!", url: "https://www.imdb.com/title/tt0000001/", site: "IMDb", mediaType: "TV series", score: null, year: 2014 };
    const imdbFilm = { ...imdbShow, title: "Example Quest", url: "https://www.imdb.com/title/tt0000002/", year: 1989 };
    const malShow = { ...frieren, title: "Example quest", url: "https://myanimelist.net/anime/7", year: 2014, score: 7.5, image: null };
    const steamGame = { ...game, title: "Example Quest", url: "https://store.steampowered.com/app/10/" };
    const igdbSteamGame = { ...steamGame, title: "Example Quest", mediaType: "PC, Switch", year: 2020, score: 8.8, image: "data:image/webp;base64,Y292ZXI=" };
    const igdbOnly = { ...igdbSteamGame, title: "Example Quest Deluxe", url: "https://www.igdb.com/games/example-quest-deluxe", site: "IGDB" };

    const recap = { ...imdbFilm, title: "Example Quest Recap", url: "https://www.imdb.com/title/tt0000003/" };
    const early = mergeListSearchAnswers("example quest", [
      { source: "steam", results: [steamGame] },
      { source: "imdb", results: [recap, imdbFilm] },
    ]);
    expect(early.map((row) => row.url)).toEqual([steamGame.url, imdbFilm.url, recap.url]);

    const all = mergeListSearchAnswers("example quest", [
      { source: "steam", results: [steamGame] },
      { source: "imdb", results: [imdbShow, imdbFilm] },
      { source: "myanimelist", results: [malShow] },
      { source: "igdb", results: [igdbSteamGame, igdbOnly] },
    ]);
    expect(all.map((row) => [row.site, row.title])).toEqual([
      ["Steam", "Example Quest"],
      ["MyAnimeList", "Example quest"],
      ["IMDb", "Example Quest"],
      ["IGDB", "Example Quest Deluxe"],
    ]);
    expect(all[0]).toMatchObject({ mediaType: "PC, Switch", year: 2020, image: igdbSteamGame.image });
    expect(all[1]?.image).toBe(imdbShow.image);

    const late = mergeListSearchAnswers("example quest", [
      { source: "igdb", results: [igdbSteamGame] },
      { source: "steam", results: [steamGame] },
    ]);
    expect(late).toEqual([igdbSteamGame]);
  });

  it("keeps a board game beside the video game of the same name and year", () => {
    const video = { ...game, title: "Example Quest", year: 2020, url: "https://www.igdb.com/games/example-quest", site: "IGDB" };
    const board = { ...video, mediaType: "Board game", url: "https://boardgamegeek.com/boardgame/7", site: "BoardGameGeek" };
    const answers = [
      { source: "bgg" as const, results: [board] },
      { source: "igdb" as const, results: [video] },
    ];
    expect(mergeListSearchAnswers("example quest", answers)).toEqual([board, video]);
    expect(mergeListSearchAnswers("example quest", [...answers].reverse())).toEqual([video, board]);
  });

  it("knows BoardGameGeek's own links from look-alikes", () => {
    expect(isBoardGameGeekLink("https://www.boardgamegeek.com/boardgame/7")).toBe(true);
    expect(isBoardGameGeekLink("https://boardgamegeek.com.example.com/boardgame/7")).toBe(false);
  });

  it("adds a result as it was found when its page cannot be read", () => {
    expect(listContentFromSearchResult(frieren)).toMatchObject({
      kind: "watch",
      stage: "idea",
      title: "Frieren: Beyond Journey's End",
      anime: true,
      image: frieren.image,
      source: { url: frieren.url, site: "MyAnimeList", score: 9.3, year: 2023, mediaType: "Anime" },
    });
    expect(listContentFromSearchResult(game)).toMatchObject({ kind: "play", title: "Harbour Lights" });
    expect(listContentFromSearchResult(game).anime).toBeUndefined();
  });
});

describe("finding a saved idea", () => {
  const at = "2026-12-01T10:00:00.000Z";
  const saved = [
    idea("dinner", at, content({
      kind: "date", title: "Dinner by the harbour", note: "Ask Robin about the starters", place: { name: "Café Zilver", area: "Example City" }, todos: [{ text: "Book a table", done: false }],
    })),
    idea("film", at, content({ title: "Night Train", note: "A detective starring in her own case hunts zombies.", source: { url: "https://example.com/1", englishTitle: "The Last Carriage" } })),
    idea("game", at, content({ kind: "play", stage: "done", title: "Star Harvest", source: { url: "https://example.com/2", site: "BoardGameGeek", mediaType: "2–4 players", year: 2019 } })),
    idea("pokemon", at, content({ kind: "play", title: "Pokémon Example" })),
    idea("curry", at, content({ kind: "cook", title: "Weeknight curry", ingredients: [{ name: "Coconut milk", have: false }], steps: ["Simmer for ten minutes."] })),
    idea("sealed", at, null),
  ];
  const found = (text: string) => findListIdeas(saved, null, DEFAULT_LIST_SECTIONS, text).map(({ id }) => id);

  it("looks through titles and everything else an idea says", () => {
    expect(found("harbour")).toEqual(["dinner"]);
    expect(found("zilver")).toEqual(["dinner"]);
    expect(found("book")).toEqual(["dinner"]);
    expect(found("last carriage")).toEqual(["film"]);
    expect(found("zombie")).toEqual(["film"]);
    expect(found("board 2019")).toEqual(["game"]);
    expect(found("board game")).toEqual(["game"]);
    expect(found("coconut")).toEqual(["curry"]);
    expect(found("simmer")).toEqual(["curry"]);
  });

  it("needs every word typed, in any order and with or without accents, capitals and spaces", () => {
    expect(found("robin DINNER")).toEqual(["dinner"]);
    expect(found("dinner coconut")).toEqual([]);
    expect(found("pokemon")).toEqual(["pokemon"]);
    expect(found("cafe")).toEqual(["dinner"]);
    expect(found("starharvest")).toEqual(["game"]);
    expect(found("rvest")).toEqual(["game"]);
  });

  it("puts ideas named so first and keeps a short word from matching half a description", () => {
    expect(found("star")).toEqual(["game"]);
    expect(findListIdeas([idea("note", at, content({ title: "Other", note: "One star" })), ...saved], null, DEFAULT_LIST_SECTIONS, "star").map(({ id }) => id)).toEqual(["game", "note"]);
  });

  it("says where an idea not named so holds the words, starting just before them", () => {
    const mention = (id: string, text: string) => {
      const match = saved.find((candidate) => candidate.id === id)?.content;
      return match ? listIdeaMention(match, text) : null;
    };
    expect(mention("dinner", "harbour")).toBeNull();
    expect(mention("dinner", "zilver")).toEqual({ label: "Place", text: "Café Zilver, Example City" });
    expect(mention("dinner", "dinner table")).toEqual({ label: "To do", text: "Book a table" });
    expect(mention("game", "board game")).toEqual({ label: "Details", text: "BoardGameGeek · 2019 · 2–4 players" });
    expect(mention("film", "zombies")).toEqual({ label: "Description", text: "…own case hunts zombies." });
    expect(listIdeaMention(content({ title: "Walk", note: "Map: https://example.com/one-long-unbroken-address/harbour for tonight" }), "harbour")?.text).toBe("…https://example.com/one-long-unbroken-address/harbour for tonight");
    expect(mention("film", "nothing")).toBeNull();
  });

  it("marks what was typed in a title or text, accents and joined names included", () => {
    const marked = (text: string, query: string) => markListMatches(text, query).map((piece, index) => (index % 2 ? `[${piece}]` : piece)).join("");
    expect(marked("Café Zilver", "cafe zil")).toBe("[Café] [Zil]ver");
    expect(marked("Star Harvest", "rvest")).toBe("Star Ha[rvest]");
    expect(marked("Star Harvest", "s")).toBe("[S]tar Harvest");
    expect(marked("8 BoardGameGeek · 2019", "board game")).toBe("8 [BoardGame]Geek · 2019");
    expect(marked("Night Train", "")).toBe("Night Train");
  });

  it("finds nothing until a word is typed, and never an idea that does not open", () => {
    expect(found(" ! ")).toEqual([]);
    expect(found("sealed")).toEqual([]);
  });
});

describe("stages", () => {
  it("stamps Done and forgets it when moved back", () => {
    const now = new Date("2026-12-06T12:00:00.000Z");
    const done = withListStage(content(), "done", now);
    expect(done).toMatchObject({ stage: "done", doneAt: now.toISOString() });
    expect(withListStage(done, "doing", now)).not.toHaveProperty("doneAt");
    expect(withListStage(done, "done", new Date())).toBe(done);
  });

  it("groups by stage and kind, newest first, keeping unreadable ideas in Ideas", () => {
    const ideas = [
      idea("a", "2026-12-01T00:00:00Z", content()),
      idea("b", "2026-12-03T00:00:00Z", content({ kind: "cook" })),
      idea("c", "2026-12-02T00:00:00Z", content()),
      idea("d", "2026-11-01T00:00:00Z", content({ stage: "done", doneAt: "2026-12-05T00:00:00Z" })),
      idea("e", "2026-12-04T00:00:00Z", content({ stage: "done", doneAt: "2026-12-04T00:00:00Z" })),
      idea("f", "2026-11-30T00:00:00Z", null),
      idea("g", "2026-11-29T00:00:00Z", content({ stage: "hold" })),
    ];
    const all = groupListIdeas(ideas, null, DEFAULT_LIST_SECTIONS);
    expect(all.idea.map(({ id }) => id)).toEqual(["b", "c", "a", "f"]);
    expect(all.hold.map(({ id }) => id)).toEqual(["g"]);
    expect(all.done.map(({ id }) => id)).toEqual(["d", "e"]);
    expect(groupListIdeas(ideas, "watch", DEFAULT_LIST_SECTIONS).idea.map(({ id }) => id)).toEqual(["c", "a", "f"]);
  });

  it("puts an idea moved to another stage at the top of it", () => {
    const now = new Date("2026-12-07T09:00:00.000Z");
    const moved = withListStage(content(), "next", now);
    expect(moved.movedAt).toBe(now.toISOString());
    const ideas = [
      idea("a", "2026-12-06T00:00:00Z", content({ stage: "next" })),
      idea("b", "2026-11-01T00:00:00Z", moved),
    ];
    expect(groupListIdeas(ideas, null, DEFAULT_LIST_SECTIONS).next.map(({ id }) => id)).toEqual(["b", "a"]);
  });
});

describe("dragging an idea", () => {
  const at = "2026-12-07T09:00:00.000Z";
  const ideas = [idea("a", "2026-12-01T00:00:00Z", content()), idea("b", "2026-12-02T00:00:00Z", content())];

  it("shows the dragged idea in the stage and place it is over and leaves the rest alone", () => {
    const shown = withListMove(ideas, { id: "a", stage: "doing", order: 5, at });
    expect(shown[0]?.content).toMatchObject({ stage: "doing", movedAt: at, order: 5 });
    expect(shown[1]).toBe(ideas[1]);
    expect(withListMove(ideas, null)).toBe(ideas);
  });

  it("gives way to a newer change made after the drag", () => {
    const later = [idea("a", "2026-12-01T00:00:00Z", content({ stage: "done", movedAt: "2026-12-07T10:00:00.000Z" }))];
    expect(withListMove(later, { id: "a", stage: "doing", order: 0, at })[0]?.content?.stage).toBe("done");
  });

  it("keeps the order ideas were put in, newest first for the rest", () => {
    const stage = [
      idea("new", "2026-12-06T00:00:00Z", content()),
      idea("old", "2026-12-01T00:00:00Z", content()),
      idea("placed", "2026-11-01T00:00:00Z", content()),
    ];
    const byTime = groupListIdeas(stage, null, DEFAULT_LIST_SECTIONS).idea;
    expect(byTime.map(({ id }) => id)).toEqual(["new", "old", "placed"]);
    const others = byTime.filter(({ id }) => id !== "placed");
    const between = listOrderAt(others, 1);
    const placed = stage.map((item) => (item.id === "placed" && item.content ? { ...item, content: { ...item.content, order: between } } : item));
    expect(groupListIdeas(placed, null, DEFAULT_LIST_SECTIONS).idea.map(({ id }) => id)).toEqual(["new", "placed", "old"]);
    expect(listOrderAt(others, 0)).toBeLessThan(listOrderAt(others, 1));
    expect(listOrderAt(others, 2)).toBeGreaterThan(listOrderAt(others, 1));
    expect(listOrderAt([], 0, 1000)).toBe(-1000);
  });

  it("starts an idea switched to another stage at its top", () => {
    const placed = content({ order: 12 });
    expect(withListStage(placed, "next", new Date(at))).not.toHaveProperty("order");
    expect(withListStage(placed, "idea")).toBe(placed);
  });
});

describe("pasted links", () => {
  it("turns a recipe into a cook idea with an ingredient checklist", () => {
    const made = listContentFromPreview(
      preview({ kind: "cook", ingredients: ["2 onions", "1 block curry roux"], runtimeMinutes: 65, servings: "4" }),
      "date",
    );
    expect(made).toMatchObject({
      kind: "cook",
      stage: "idea",
      title: "Weeknight curry",
      source: { url: "https://recipes.example.com/curry/", site: "Cozy Kitchen", runtimeMinutes: 65, servings: "4" },
      ingredients: [
        { name: "2 onions", have: false },
        { name: "1 block curry roux", have: false },
      ],
    });
    expect(listSourceSummary(made)).toBe("Cozy Kitchen · 65 min · 4");
  });

  it("gives a series its episode count as progress and keeps the chosen kind for unknown pages", () => {
    const show = listContentFromPreview(
      preview({ kind: "watch", source: "imdb", siteName: "IMDb", score: 8.6, year: 2022, episodes: 19 }),
      "cook",
    );
    expect(show.progress).toEqual({ current: 0, total: 19 });
    expect(listSourceSummary(show)).toBe("8.6 IMDb · 2022 · 19 episodes");
    expect(listContentFromPreview(preview(), "date").kind).toBe("date");
  });

  it("keeps a recipe's steps and links an anime's other listing", () => {
    const recipe = listContentFromPreview(preview({ kind: "cook", steps: ["Fry the onions.", "Add the roux.", "Fry the onions."] }), "cook");
    expect(recipe.steps).toEqual(["Fry the onions.", "Add the roux."]);
    const anime = listContentFromPreview(
      preview({
        url: "https://www.imdb.com/title/tt0000001/",
        source: "imdb",
        kind: "watch",
        title: "Example Quest",
        imdbId: "tt0000001",
        englishTitle: "Example Quest: Beyond",
        anime: true,
        related: [
          { label: "MyAnimeList", url: "https://myanimelist.net/anime/1/" },
          { label: "IMDb", url: "https://www.imdb.com/title/tt0000001/" },
        ],
      }),
      "date",
    );
    expect(anime).toMatchObject({
      anime: true,
      source: { imdbId: "tt0000001", englishTitle: "Example Quest: Beyond" },
      links: [{ label: "MyAnimeList", url: "https://myanimelist.net/anime/1/" }],
    });
  });
});

describe("tabs", () => {
  it("gives every kind its own tabs, ending in notes", () => {
    expect(LIST_DETAIL_TABS.watch).toEqual(["watch", "progress", "notes"]);
    expect(LIST_DETAIL_TABS.cook).toEqual(["ingredients", "steps", "notes"]);
    for (const tabs of Object.values(LIST_DETAIL_TABS)) expect(tabs.at(-1)).toBe("notes");
  });

  it("counts episodes only for shows, never for films or games", () => {
    const show = content({ kind: "watch", source: { url: "https://myanimelist.net/anime/1/", mediaType: "TV" } });
    const film = content({ kind: "watch", source: { url: "https://www.imdb.com/title/tt0000001/", mediaType: "Movie" } });
    const game = content({ kind: "play" });
    expect(listCountsEpisodes(show)).toBe(true);
    expect(listCountsEpisodes(content({ kind: "watch" }))).toBe(true);
    expect(listCountsEpisodes(film)).toBe(false);
    expect(listCountsEpisodes(content({ kind: "watch", source: { url: film.source?.url ?? "", mediaType: "Anime film" } }))).toBe(false);
    expect(listDetailTabs(show)).toEqual(["watch", "progress", "notes"]);
    expect(listDetailTabs(film)).toEqual(["watch", "notes"]);
    expect(listDetailTabs(game)).toEqual(["notes"]);
  });

  it("calls the text of anything watched or played a description, and the rest a note", () => {
    for (const kind of ["watch", "play"]) {
      expect(listNoteWording(kind).label).toBe("Description");
      expect(listDetailTabLabel(kind, "notes")).toBe("Description");
    }
    for (const kind of ["date", "cook", "c".repeat(32)]) {
      expect(listNoteWording(kind).label).toBe("Note");
      expect(listDetailTabLabel(kind, "notes")).toBe("Notes");
    }
    expect(listDetailTabLabel("watch", "progress")).toBe("Progress");
  });
});

describe("an idea's notes", () => {
  it("reads a typed place's area after its first comma", () => {
    expect(listPlaceFromText(" Fushimi Inari Taisha , Kyoto ")).toEqual({ name: "Fushimi Inari Taisha", area: "Kyoto" });
    expect(listPlaceFromText("Nishiki Market, Nakagyo, Kyoto")).toEqual({ name: "Nishiki Market", area: "Nakagyo, Kyoto" });
    expect(listPlaceFromText("Nara Park")).toEqual({ name: "Nara Park" });
    expect(listPlaceFromText(" , Kyoto")).toBeNull();
  });

  it("adds places once each and up to the limit, typed or picked from Apple Maps", () => {
    const once = addListPlace(content(), "Nara Park, Nara");
    expect(once.places).toEqual([{ name: "Nara Park", area: "Nara" }]);
    expect(addListPlace(once, "nara park, NARA")).toBe(once);
    expect(addListPlace(once, "  ")).toBe(once);
    const full = content({ places: Array.from({ length: LIST_PLACES_MAX }, (_, at) => ({ name: `Place ${at}` })) });
    expect(addListPlace(full, "One more")).toBe(full);
    expect(removeListPlace(once, 0).places).toEqual([]);
    const found = { name: " Todai-ji ", address: "Zoshicho, Nara, Japan", locality: "Nara", category: "Landmark", distanceKm: 2.1, latitude: 34.689, longitude: 135.84 };
    const picked = listPlaceFromResult(found);
    expect(picked).toEqual({ name: "Todai-ji", area: "Zoshicho, Nara, Japan", coordinate: { latitude: 34.689, longitude: 135.84 } });
    expect(listPlaceFromResult({ ...found, name: "Nara", address: null })).not.toHaveProperty("area");
    const twice = addListPlace(once, picked);
    expect(twice.places).toEqual([{ name: "Nara Park", area: "Nara" }, picked]);
    expect(parseListItemContent(twice)?.places).toEqual(twice.places);
    expect(parseListItemContent({ ...once, places: [{ name: "Nowhere", coordinate: { latitude: 91, longitude: 0 } }] })).toBeNull();
  });

  it("changes a place in its own spot, and merges it into one already listed", () => {
    const two = content({ places: [{ name: "Nara Park", area: "Nara" }, { name: "Todai-ji" }] });
    const kasuga = { name: "Kasuga Taisha", area: "Nara", coordinate: { latitude: 34.681, longitude: 135.848 } };
    expect(replaceListPlace(two, 0, kasuga).places).toEqual([kasuga, { name: "Todai-ji" }]);
    expect(replaceListPlace(two, 0, { name: "todai-ji" }).places).toEqual([{ name: "Todai-ji" }]);
    expect(replaceListPlace(two, 1, { name: "Todai-ji", area: "Nara" }).places).toEqual([{ name: "Nara Park", area: "Nara" }, { name: "Todai-ji", area: "Nara" }]);
  });

  it("says where a found place is and how far, and marks the start of each word that was typed", () => {
    expect([0.04, 0.84, 4.2, 4, 45.4, 7912.6].map(listPlaceDistanceLabel)).toEqual(["100 m", "800 m", "4.2 km", "4 km", "45 km", "7,913 km"]);
    const found = { name: "Example Museum", address: "1 Example Lane, Example City", locality: "Example City", category: "Museum", distanceKm: 45.2, latitude: 52, longitude: 4.5 };
    expect(listPlaceResultDetail(found)).toBe("Example City · 45 km");
    expect(listPlaceResultDetail({ ...found, locality: null, distanceKm: null })).toBe("1 Example Lane, Example City");
    expect(listPlaceResultDetail({ ...found, locality: null, address: null, distanceKm: null })).toBe("");
    expect(listPlaceNameParts("Example Videogame Museum", "example game mus")).toEqual([
      { text: "Example", match: true },
      { text: " Videogame ", match: false },
      { text: "Mus", match: true },
      { text: "eum", match: false },
    ]);
    expect(listPlaceNameParts("Café Example", "caf")).toEqual([
      { text: "Caf", match: true },
      { text: "é Example", match: false },
    ]);
    expect(listPlaceNameParts("Example Park", "")).toEqual([{ text: "Example Park", match: false }]);
    // The map is cached per centre and appearance, to the five decimals the API asks Apple for.
    expect(listPlaceMapQueryKey(listPlaceMapCentre({ latitude: 52.060100004, longitude: 4.4943 }), "dark")).toEqual([
      "lists",
      "place-map",
      "52.06010,4.49430",
      "dark",
    ]);
  });

  it("opens a place in Apple Maps where Apple found it, and in Google Maps by its name and address", () => {
    const typed = { name: "Nara Park", area: "Nara" };
    const found = { name: "Todai-ji", area: "Zoshicho, Nara", coordinate: { latitude: 34.689, longitude: 135.84 } };
    expect(listPlaceMapsUrl(typed, "apple")).toBe("https://maps.apple.com/?q=Nara%20Park%2C%20Nara");
    expect(listPlaceMapsUrl(found, "apple")).toBe("https://maps.apple.com/?q=Todai-ji&ll=34.689,135.84");
    expect(listPlaceMapsUrl(typed, "google")).toBe("https://www.google.com/maps/search/?api=1&query=Nara%20Park%2C%20Nara");
    expect(listPlaceMapsUrl(found, "google")).toBe("https://www.google.com/maps/search/?api=1&query=Todai-ji%2C%20Zoshicho%2C%20Nara");
  });

  it("reads a date's place saved as text before places were picked, and saves where it is", () => {
    const old = parseListItemContent({ ...content({ kind: "date" }), place: "Vondelpark" });
    expect(old?.place).toEqual({ name: "Vondelpark" });
    if (!old) throw new Error("unreadable");
    const found = { name: "Vondelpark", area: "Amsterdam", coordinate: { latitude: 52.358, longitude: 4.868 } };
    expect(parseListItemContent(withListWhere(old, found))?.place).toEqual(found);
    expect(withListWhere(old, null)).not.toHaveProperty("place");
  });

  it("keeps a to-do list and says how much of it is done", () => {
    const listed = addListTodo(addListTodo(content(), "Get a rail pass"), "Book a ryokan");
    expect(addListTodo(listed, "get a RAIL pass")).toBe(listed);
    const ticked = toggleListTodo(listed, 0);
    expect(ticked.todos).toEqual([
      { text: "Get a rail pass", done: true },
      { text: "Book a ryokan", done: false },
    ]);
    expect(listTodosSummary(ticked)).toBe("1 of 2");
  });

  it("shows the blocks that hold something or were just added, and offers the rest", () => {
    const empty = content({ kind: "c".repeat(32) });
    expect(listShownBlocks(empty, [])).toEqual([]);
    expect(listOfferedBlocks(empty, [])).toEqual(["places", "todos", "links", "when", "budget"]);
    const planned = content({ kind: "c".repeat(32), places: [{ name: "Nara Park" }], when: "April", cost: "€3,000" });
    expect(listShownBlocks(planned, ["todos"])).toEqual(["places", "todos", "when", "budget"]);
    expect(listOfferedBlocks(planned, listShownBlocks(planned, ["todos"]))).toEqual(["links"]);
    const film = content({ source: { url: "https://www.imdb.com/title/tt0000001/" } });
    expect(listShownBlocks(film, [])).toEqual(["links"]);
  });

  it("leaves a date's day and cost to its plan, keeping a when written before days were picked until it is cleared", () => {
    const date = content({ kind: "date", cost: "about €20" });
    expect(listDetailTabs(date)).toEqual(["notes"]);
    expect(listShownBlocks(date, ["budget", "when"])).toEqual([]);
    expect(listShownBlocks({ ...date, when: "Saturday" }, [])).toEqual(["when"]);
    expect(listOfferedBlocks(date, [])).toEqual(["places", "todos", "links"]);
  });
});

describe("an open idea's round buttons", () => {
  const types = (idea: ListItemContent) => listIdeaActions(idea).map((action) => action.type);

  it("plays a show and moves it on an episode until it is done", () => {
    expect(types(content({ stage: "doing" }))).toEqual(["watch", "episode"]);
    expect(types(content({ stage: "done" }))).toEqual(["watch", "note"]);
    expect(types(content({ source: { url: "https://www.imdb.com/title/tt0000001/", mediaType: "Movie" } }))).toEqual(["watch", "note"]);
  });

  it("opens a game's store, preferring a store link over its own page", () => {
    const game = content({
      kind: "play",
      source: { url: "https://www.igdb.com/games/example", site: "IGDB" },
      links: [{ label: "Store", url: "https://store.steampowered.com/app/1/" }],
    });
    expect(listIdeaActions(game)[0]).toEqual({ type: "link", label: "Steam", url: "https://store.steampowered.com/app/1/" });
    expect(listIdeaActions(content({ kind: "play" }))).toEqual([{ type: "note" }, { type: "add" }]);
  });

  it("opens a recipe and counts what is left to buy", () => {
    const recipe = content({
      kind: "cook",
      source: { url: "https://cookbook.example/shakshuka" },
      ingredients: [{ name: "Eggs", have: true }, { name: "Feta", have: false }],
    });
    expect(listIdeaActions(recipe)).toEqual([
      { type: "link", label: "Recipe", url: "https://cookbook.example/shakshuka" },
      { type: "toBuy", count: 1 },
    ]);
  });

  it("plans a date's day and opens its place in Maps once it has one", () => {
    expect(types(content({ kind: "date" }))).toEqual(["when", "note"]);
    expect(listIdeaActions(content({ kind: "date", place: { name: "Studio Klei" } }))[1]).toEqual({
      type: "maps",
      place: { name: "Studio Klei" },
    });
  });

  it("goes to an own section's places and to-dos, else its note", () => {
    const trip = content({ kind: "c".repeat(32), places: [{ name: "Nara Park" }], todos: [{ text: "Rail pass", done: true }] });
    expect(listIdeaActions(trip)).toEqual([{ type: "places" }, { type: "todos", summary: "1 of 1" }]);
    expect(types(content({ kind: "c".repeat(32) }))).toEqual(["note", "add"]);
  });

  it("schedules a date as an event with its place, within an event's title limit", () => {
    expect(listEventSeed(content({ kind: "date", title: "Pottery class", place: { name: "Studio Klei", area: "Utrecht" } }))).toEqual({
      title: "Pottery class",
      location: "Studio Klei, Utrecht",
    });
    expect(listEventSeed(content({ title: "x".repeat(300) })).title).toHaveLength(255);
  });

  it("watches on the first service that has it, else the user's own site once none does", () => {
    const show = content({ title: "Example show" });
    expect(listWatchTarget(show, ["netflix"], null)?.label).toBe("Netflix");
    expect(listWatchTarget(show, [], "https://example.com/search?q={title}")).toEqual({
      label: "Watch",
      url: "https://example.com/search?q=Example%20show",
    });
    expect(listWatchTarget(show, undefined, "https://example.com/search?q={title}")).toBeNull();
  });
});

describe("an idea in progress", () => {
  it("says how far a show has got, else its kind and where it happens", () => {
    const show = content({ kind: "watch", stage: "doing", progress: { current: 6, total: 28 } });
    expect(listDoingSummary(show, "Watch")).toBe("6 of 28 episodes");
    expect(listDoingSummary(content({ kind: "watch", progress: { current: 1 } }), "Watch")).toBe("1 episode");
    expect(listDoingSummary(content({ kind: "play", source: { url: "https://store.steampowered.com/app/1/" } }), "Play")).toBe("Play · Steam");
    expect(listDoingSummary(content({ kind: "date", place: { name: "Westerpark" } }), "Dates")).toBe("Dates · Westerpark");
    expect(listDoingSummary(content({ kind: "cook", source: { url: "https://cookbook.example/shakshuka" } }), "Cook")).toBe("Cook · cookbook.example");
    expect(listDoingSummary(content({ kind: "cook" }), "Kitchen")).toBe("Kitchen");
  });
});

describe("games", () => {
  it("knows where a game is played from its store link", () => {
    expect(listGameStore("https://store.steampowered.com/app/1/")).toBe("Steam");
    expect(listGameStore("https://www.gog.com/en/game/example")).toBe("GOG");
    expect(listGameStore("https://example.itch.io/quest")).toBe("itch.io");
    expect(listGameStore("https://notsteampowered.com/app/1/")).toBeNull();
    expect(listGameStore("not a link")).toBeNull();
  });

  it("fills in the platform and drops the store's words from the title", () => {
    const steam = (title: string) =>
      listContentFromPreview(preview({ url: "https://store.steampowered.com/app/1/", title, kind: "play" }), "play");
    expect(steam("Example Quest on Steam")).toMatchObject({ kind: "play", title: "Example Quest", platform: "Steam" });
    expect(steam("Save 50% on Example Quest on Steam").title).toBe("Example Quest");
    expect(listContentFromPreview(preview({ kind: "watch" }), "watch").platform).toBeUndefined();
  });

  it("plays a game from IGDB where its first store link points and keeps the stores as links", () => {
    const stores = [
      { label: "Nintendo eShop", url: "https://www.nintendo.com/store/products/example-quest-switch/" },
      { label: "Google Play", url: "https://play.google.com/store/apps/details?id=example.quest" },
    ];
    const content = listContentFromPreview(
      preview({
        url: "https://www.igdb.com/games/example-quest",
        source: "igdb",
        siteName: "IGDB",
        title: "Example Quest",
        kind: "play",
        related: stores,
      }),
      "play",
    );
    expect(content).toMatchObject({ title: "Example Quest", platform: "Nintendo Switch", links: stores });
    expect(listGameStore(stores[1]?.url ?? "")).toBe("Google Play");
  });
});

describe("where to watch", () => {
  const preferences = (overrides: Partial<ListsPreferences> = {}): ListsPreferences => ({
    country: "NL",
    animeSite: "https://anime.example.com/search?q={title}",
    watchSite: "https://films.example.com/",
    ...overrides,
  });

  it("asks only for watch ideas once a country is set, by IMDb id and English title", () => {
    const show = content({ title: "Sousou no Frieren", source: { url: "https://myanimelist.net/anime/1/", year: 2023, imdbId: "tt0000001", englishTitle: "Frieren" } });
    expect(listWhereToWatchRequest(show, preferences())).toEqual({ title: "Frieren", country: "NL", imdbId: "tt0000001", year: 2023 });
    expect(listWhereToWatchRequest(show, preferences({ country: "" }))).toBeNull();
    expect(listWhereToWatchRequest(content({ kind: "cook" }), preferences())).toBeNull();
    expect(listWhereToWatchRequest(content(), preferences())).toEqual({ title: "Example show", country: "NL" });
  });

  it("keys the lookup by the idea's id, never its title", () => {
    const key = listWhereToWatchQueryKey("abc", listWhereToWatchRequest(content(), preferences()));
    expect(key).toEqual(["lists", "where-to-watch", "abc", "NL", ""]);
    expect(JSON.stringify(key)).not.toContain("Example show");
  });

  it("opens the anime or the film site for its category with the title filled in", () => {
    const anime = content({ title: "Example Quest & Co", anime: true });
    expect(listOwnSite(anime, preferences())).toBe("https://anime.example.com/search?q={title}");
    expect(listOwnSiteUrl("https://anime.example.com/search?q={title}", anime)).toBe(
      "https://anime.example.com/search?q=Example%20Quest%20%26%20Co",
    );
    expect(listOwnSite(content(), preferences())).toBe("https://films.example.com/");
    expect(listOwnSite(content(), preferences({ watchSite: "" }))).toBeNull();
    expect(listStreamingServiceUrl("crunchyroll", anime)).toBe("https://www.crunchyroll.com/search?q=Example%20Quest%20%26%20Co");
  });

  it("accepts known countries and web sites only, and seals them with the other preferences", () => {
    expect(listsPreferencesSchema.safeParse(preferences()).success).toBe(true);
    expect(listsPreferencesSchema.safeParse(preferences({ country: "XX" })).success).toBe(false);
    expect(listsPreferencesSchema.safeParse(preferences({ animeSite: "javascript:alert(1)" })).success).toBe(false);
    expect(listsPreferencesSchema.safeParse(preferences({ hideDone: true })).success).toBe(true);
    expect(readUserSettingsPreferences({ lists: { ...preferences(), hideDone: "yes" } })).toEqual({});
    expect(splitUserSettingsUpdate({ lists: preferences() })).toEqual({ readable: {}, preferences: { lists: preferences() } });
    expect(readUserSettingsPreferences({ lists: { ...preferences(), country: "nl" } })).toEqual({});
  });

  it("hides Done and On hold from the board on their own", () => {
    expect(listShownStages(preferences())).toEqual(["idea", "next", "doing", "hold", "done"]);
    expect(listShownStages(preferences(listStageVisibility("hold", true)))).toEqual(["idea", "next", "doing", "done"]);
    expect(listShownStages(preferences({ hideDone: true, hideHold: true }))).toEqual(["idea", "next", "doing"]);
    expect(listStageVisibility("done", false)).toEqual({ hideDone: false });
    expect(listsPreferencesSchema.safeParse(preferences({ hideHold: true })).success).toBe(true);
  });
});

describe("editing an idea", () => {
  it("keeps progress between zero and the total", () => {
    const show = (progress?: ListItemContent["progress"]) => content(progress ? { progress } : {});
    expect(stepListProgress(show({ current: 27, total: 28 }), 1).progress).toEqual({ current: 28, total: 28 });
    expect(stepListProgress(show({ current: 28, total: 28 }), 1).progress).toEqual({ current: 28, total: 28 });
    expect(stepListProgress(show({ current: 0, total: 28 }), -1).progress).toEqual({ current: 0, total: 28 });
    expect(stepListProgress(show(), 1).progress).toEqual({ current: 1 });
    expect(listDoingSummary(show(), "Watch")).toBe("0 episodes");
    expect(listEpisodeProgress(show())).toMatchObject({ canAdd: true, canRemove: false });
    expect(listEpisodeProgress(show({ current: 100_000 }))).toMatchObject({ canAdd: false, canRemove: true });
    expect(withListProgressTotal(show({ current: 12, total: 28 }), 10).progress).toEqual({ current: 10, total: 10 });
    expect(withListProgressTotal(show({ current: 12, total: 28 }), undefined).progress).toEqual({ current: 12 });
  });

  it("checks off, adds and removes ingredients without duplicates", () => {
    const soup = addListIngredient(addListIngredient(addListIngredient(content({ kind: "cook" }), " leeks "), "   "), "Leeks");
    expect(soup.ingredients).toEqual([{ name: "leeks", have: false }]);
    expect(listIngredientsToBuy(soup)).toBe(1);
    const ticked = toggleListIngredient(soup, 0);
    expect(listIngredientsToBuy(ticked)).toBe(0);
    expect(removeListIngredient(ticked, 0).ingredients).toEqual([]);
  });

  it("replaces a link with the same address and removes links by position", () => {
    const first = withListLink(content(), { label: "Plex", url: "https://app.plex.tv/" });
    const renamed = withListLink(first, { label: "Plex at home", url: "https://app.plex.tv/" });
    expect(renamed.links).toEqual([{ label: "Plex at home", url: "https://app.plex.tv/" }]);
    expect(removeListLink(renamed, 0).links).toEqual([]);
  });

  it("adds typed steps in order and removes them by position", () => {
    const recipe = addListStep(addListStep(addListStep(addListStep(content({ kind: "cook" }), " Boil water "), "  "), "Add pasta"), "Boil water");
    expect(recipe.steps).toEqual(["Boil water", "Add pasta"]);
    expect(removeListStep(recipe, 0).steps).toEqual(["Add pasta"]);
  });
});
