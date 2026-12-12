/** @jest-environment jsdom */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useListSearch } from "@workspace/calendar-client/use-lists";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("keeps native private drafts local until catalog search is chosen", async () => {
  jest.useFakeTimers();
  const searchListTitles = jest.fn(async () => []);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Probe({ text, submitted }: { text: string; submitted: boolean }) {
    useListSearch({ searchListTitles }, text, "date", submitted);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<QueryClientProvider client={client}><Probe text="Private plan at 42 Example Street" submitted={false} /></QueryClientProvider>));
  const render = async (text: string, submitted: boolean) => {
    await act(async () => root.render(<QueryClientProvider client={client}><Probe text={text} submitted={submitted} /></QueryClientProvider>));
  };
  try {
    await act(async () => { jest.advanceTimersByTime(500); });
    expect(searchListTitles).not.toHaveBeenCalled();
    await render("", false);
    await act(async () => { jest.advanceTimersByTime(500); });
    expect(searchListTitles).not.toHaveBeenCalled();
    await render("Synthetic catalog title", true);
    await act(async () => { jest.advanceTimersByTime(500); });
    expect(searchListTitles).toHaveBeenCalledTimes(4);
    await render("Another private draft", false);
    await act(async () => { jest.advanceTimersByTime(500); });
    expect(searchListTitles).toHaveBeenCalledTimes(4);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    jest.useRealTimers();
  }
});
