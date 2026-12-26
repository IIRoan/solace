/** @jest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CALENDARS_QUERY_KEY, type Calendar } from "@workspace/calendar-core";

// The package root pulls in mail crypto, which needs a TextEncoder jsdom lacks.
jest.mock("@workspace/calendar-core", () => ({
  CALENDARS_QUERY_KEY: ["calendars"],
  getErrorMessage: (error: Error, fallback: string) => error.message || fallback,
}));

import { useSetCalendarVisibility } from "../use-set-calendar-visibility";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Arguments = Parameters<typeof useSetCalendarVisibility>;

let root: Root;
let client: QueryClient;
let hook: ReturnType<typeof useSetCalendarVisibility>;
const answers: { resolve: () => void; reject: (error: Error) => void }[] = [];
const updateCalendar = jest.fn<Arguments[0]["updateCalendar"]>();
const notify = jest.fn<Arguments[1]>();

function Probe() {
  hook = useSetCalendarVisibility({ updateCalendar }, notify);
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
  jest.clearAllMocks();
  updateCalendar.mockImplementation(
    (id) => new Promise((resolve, reject) => answers.push({ resolve: () => resolve({ id } as Calendar), reject })),
  );
  client = new QueryClient();
  client.setQueryData(CALENDARS_QUERY_KEY, [{ id: "work", isVisible: true }, { id: "home", isVisible: true }]);
  root = createRoot(document.createElement("div"));
  act(() => root.render(React.createElement(QueryClientProvider, { client }, React.createElement(Probe))));
});

afterEach(() => {
  act(() => root.unmount());
  client.clear();
});

it("hides a calendar at once and shows it again when that is not saved", async () => {
  await settle(() => hook.setVisible("work", false));
  expect([shown(), hook.pendingCalendarId]).toEqual([[false, true], "work"]);
  await settle(() => answers[0]?.reject(new Error("offline")));
  expect([shown(), hook.pendingCalendarId]).toEqual([[true, true], null]);
  expect(notify.mock.calls).toEqual([["offline", "error"]]);
  expect(isStale()).toBe(true);
});

it("puts back only the calendar that was not saved", async () => {
  await settle(() => hook.setVisible("work", false));
  await settle(() => hook.setVisible("home", false));
  await settle(() => answers[0]?.reject(new Error("offline")));
  expect([shown(), isStale()]).toEqual([[true, false], false]);
  await settle(() => answers[1]?.resolve());
  expect([shown(), isStale()]).toEqual([[true, false], true]);
});

it("saves quick toggles in order and reads the calendars again only after the last", async () => {
  await settle(() => hook.setVisible("work", false));
  await settle(() => hook.setVisible("work", true));
  expect(updateCalendar.mock.calls).toEqual([["work", { isVisible: false }]]);
  await settle(() => answers[0]?.resolve());
  expect([shown(), isStale()]).toEqual([[true, true], false]);
  expect(updateCalendar).toHaveBeenLastCalledWith("work", { isVisible: true });
  await settle(() => answers[1]?.resolve());
  expect([shown(), isStale()]).toEqual([[true, true], true]);
});
