/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";
import { CALENDARS_QUERY_KEY, type Calendar } from "@workspace/calendar-core";

const mockUpdateCalendar = jest.fn<(id: string, change: { isVisible: boolean }) => Promise<void>>();
jest.mock("@/lib/calendar-api-service", () => ({
  calendarApiService: { updateCalendar: (id: string, change: { isVisible: boolean }) => mockUpdateCalendar(id, change) },
}));
jest.mock("@workspace/ui/lib/toast", () => ({ toast: { error: jest.fn() } }));

import { useSetCalendarVisibility } from "@/hooks/use-set-calendar-visibility";
import { toast } from "@workspace/ui/lib/toast";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root;
let client: QueryClient;
let setVisible: ReturnType<typeof useSetCalendarVisibility>;
const answers: { resolve: () => void; reject: (error: Error) => void }[] = [];

function Harness() {
  const value = useSetCalendarVisibility();
  React.useEffect(() => {
    setVisible = value;
  });
  return null;
}

const settle = (change: () => void) =>
  act(async () => {
    change();
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
const shown = () => client.getQueryData<Calendar[]>(CALENDARS_QUERY_KEY)?.map(({ isVisible }) => isVisible);
const isStale = () => client.getQueryState(CALENDARS_QUERY_KEY)?.isInvalidated;

beforeEach(() => {
  answers.length = 0;
  mockUpdateCalendar.mockReset();
  mockUpdateCalendar.mockImplementation(() => new Promise((resolve, reject) => answers.push({ resolve, reject })));
  client = new QueryClient();
  client.setQueryData(CALENDARS_QUERY_KEY, [{ id: "work", isVisible: true }, { id: "home", isVisible: true }]);
  root = createRoot(document.createElement("div"));
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <Harness />
      </QueryClientProvider>,
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  client.clear();
});

it("hides a calendar at once and shows it again when that is not saved", async () => {
  await settle(() => setVisible("work", false));
  expect(shown()).toEqual([false, true]);
  await settle(() => answers[0]?.reject(new Error("offline")));
  expect(shown()).toEqual([true, true]);
  expect(toast.error).toHaveBeenCalledTimes(1);
  expect(isStale()).toBe(true);
});

it("saves quick toggles in order and reads the calendars again only after the last", async () => {
  await settle(() => setVisible("work", false));
  await settle(() => setVisible("work", true));
  expect(mockUpdateCalendar.mock.calls).toEqual([["work", { isVisible: false }]]);
  await settle(() => answers[0]?.resolve());
  expect([shown(), isStale()]).toEqual([[true, true], false]);
  expect(mockUpdateCalendar).toHaveBeenLastCalledWith("work", { isVisible: true });
  await settle(() => answers[1]?.resolve());
  expect([shown(), isStale()]).toEqual([[true, true], true]);
});
