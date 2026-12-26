/** @jest-environment jsdom */
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useListPlaceMap, useListPlaceSearch, useListSearch } from "@workspace/calendar-client/use-lists";

// Runs here because web's Jest applies React Compiler, which once kept the first search's lookup id for every later one.
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const title = (query: string) => ({
  url: `https://boardgamegeek.com/boardgame/${query.length}`,
  kind: "play" as const,
  site: "BoardGameGeek",
  title: `${query} the board game`,
  mediaType: "Board game",
  year: null,
  score: null,
  image: null,
});

describe("Lists searches one after another", () => {
  let client: QueryClient;
  const answer: { wait: Promise<void> } = { wait: Promise.resolve() };
  const api = {
    searchListTitles: jest.fn(async (query: string, source: string) => {
      await answer.wait;
      return source === "bgg" ? [title(query)] : [];
    }),
    searchListPlaces: jest.fn(async (query: string) => ({
      results: [{ name: query, address: null, category: null, distanceKm: null, latitude: 52, locality: null, longitude: 4 }],
      near: null,
    })),
    getListPlaceMap: jest.fn(async ({ latitude }: { latitude: number }) => `map of ${latitude}`),
  };

  let root: Root;
  let shown: ReturnType<typeof useSearches>;

  function useSearches(text: string, latitude: number) {
    return {
      titles: useListSearch(api, text, "play"),
      places: useListPlaceSearch(api, text),
      map: useListPlaceMap(api, { latitude, longitude: 4 }, "light"),
    };
  }

  function Probe({ text, latitude }: { text: string; latitude: number }) {
    shown = useSearches(text, latitude);
    return null;
  }

  const settle = () => act(async () => void (await jest.advanceTimersByTimeAsync(500)));
  const search = async (text: string, latitude = 52) => {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Probe text={text} latitude={latitude} />
        </QueryClientProvider>,
      ),
    );
    // Once for typing to pause, once for the sites to answer.
    await settle();
    await settle();
  };
  const titles = () => shown.titles.results.map((row) => row.title);

  beforeEach(() => {
    jest.useFakeTimers();
    client = new QueryClient();
    root = createRoot(document.createElement("div"));
    answer.wait = Promise.resolve();
    jest.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    client.clear();
    jest.useRealTimers();
  });

  it("answers the newer search, place and map instead of repeating the first", async () => {
    await search("apex legends", 52);
    expect(titles()).toEqual(["apex legends the board game"]);

    await search("cozy sticker game", 48);
    expect(titles()).toEqual(["cozy sticker game the board game"]);
    expect(shown.places.results.map((row) => row.name)).toEqual(["cozy sticker game"]);
    expect(shown.map.image).toBe("map of 48");
  });

  it("keeps earlier titles only while they fit what is typed", async () => {
    await search("apex");
    let release = () => {};
    answer.wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    await search("apex board");
    expect(shown.titles.searching).toBe(true);
    expect(titles()).toEqual(["apex the board game"]);

    await search("cozy sticker game");
    expect(shown.titles.searching).toBe(true);
    expect(titles()).toEqual([]);

    release();
    await settle();
    expect(titles()).toEqual(["cozy sticker game the board game"]);
  });

  it("says when a site did not answer, and asks it again the next time", async () => {
    api.searchListTitles.mockImplementation(async (_query, source) => {
      if (source === "bgg") throw new Error("refused");
      return [];
    });
    await search("apex");
    expect(shown.titles.message).toBe("Nothing matches so far, but not every site answered.");

    api.searchListTitles.mockImplementation(async (query, source) => (source === "bgg" ? [title(query)] : []));
    await search("cozy");
    await search("apex");
    expect(titles()).toEqual(["apex the board game"]);
  });

  it("does not ask the sites again for a search made a moment ago", async () => {
    await search("apex legends");
    await search("cozy sticker game");
    const asked = api.searchListTitles.mock.calls.length;
    await search("apex legends");
    expect(titles()).toEqual(["apex legends the board game"]);
    expect(api.searchListTitles).toHaveBeenCalledTimes(asked);
  });
});
