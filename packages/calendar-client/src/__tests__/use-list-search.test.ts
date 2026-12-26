/** @jest-environment jsdom */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useListSearch, useListPlaceMap, useListPlaceSearch } from "../use-lists";

jest.mock("@workspace/calendar-core", () => ({
  ...jest.requireActual<object>("@workspace/calendar-core/lists"),
  ...jest.requireActual<object>("@workspace/calendar-core/lists-watch"),
  ...jest.requireActual<object>("@workspace/calendar-core/lists-sections"),
  ...jest.requireActual<object>("@workspace/calendar-core/content-encryption"),
  getErrorMessage: (_error: unknown, fallback: string) => fallback,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("asks each site once typing pauses, and keeps private inputs out of query keys", async () => {
  jest.useFakeTimers();
  const searchListTitles = jest.fn(async () => []);
  const searchListPlaces = jest.fn(async () => ({ results: [], near: null }));
  const getListPlaceMap = jest.fn(async () => "image");
  const api = { searchListTitles, searchListPlaces, getListPlaceMap };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(document.createElement("div"));
  const address = "Private draft at 42 Example Street";
  function Probe({ text, places }: { text: string; places: boolean }) {
    useListSearch(api, text, "date");
    useListPlaceSearch(api, places ? address : "");
    useListPlaceMap(api, places ? { latitude: 52.0601, longitude: 4.4943 } : null, "light");
    return null;
  }
  async function render(text: string, places = false, pause = 500) {
    await act(async () => root.render(React.createElement(QueryClientProvider, { client }, React.createElement(Probe, { text, places }))));
    await act(async () => { jest.advanceTimersByTime(pause); });
  }
  try {
    await render("");
    await render("Synthetic", false, 300);
    await render("Synthetic catalog", false, 300);
    await render("https://example.com/page");
    expect(searchListTitles).not.toHaveBeenCalled();
    await render("Synthetic catalog title", true);
    expect(searchListTitles).toHaveBeenCalledTimes(5);
    expect(searchListPlaces).toHaveBeenCalledTimes(1);
    expect(getListPlaceMap).toHaveBeenCalledTimes(1);
    expect(searchListTitles).toHaveBeenLastCalledWith("Synthetic catalog title", "bgg", expect.any(AbortSignal));
    const keys = JSON.stringify(client.getQueryCache().getAll().map((query) => query.queryKey));
    for (const privateInput of [address, "Synthetic catalog title", "52.0601", "4.4943"]) {
      expect(keys.toLowerCase()).not.toContain(privateInput.toLowerCase());
    }
  } finally {
    act(() => root.unmount());
    client.clear();
    jest.useRealTimers();
  }
});
