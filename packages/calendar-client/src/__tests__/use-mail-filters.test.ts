/** @jest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { applyMailFilterChange, type MailFilterChange, type MailFilters, type MailRule } from "@workspace/calendar-core/mail-filters";

import { useMailFilterController, type MailFilterConnection, type MailFilterController } from "../use-mail-filters";

// The package root pulls in mail crypto, which needs a TextEncoder jsdom lacks.
jest.mock("@workspace/calendar-core", () => ({
  ...jest.requireActual<object>("@workspace/calendar-core/mail-filters"),
  ...jest.requireActual<object>("@workspace/calendar-core/mail-sender-lists"),
  mailErrorMessage: (error: Error) => error.message,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const KEY = ["mail", "filters", "synthetic-user"] as const;
const RULE: MailRule = { from: [], to: ["alex+receipts@example.org"], mailingList: null, moveTo: "h", markRead: false };
const STORED: MailFilters = {
  blocked: [],
  allowed: [],
  rules: ["r1", "r2"].map((id, index) => ({ id, enabled: true, position: index + 1, rule: null })),
  guards: [],
  folders: [{ id: "h", name: "Receipts", role: null }],
  otherScript: false,
  state: "s1",
};

let root: Root;

/** A mounted screen on a mail server whose answers wait until the test releases them. */
async function setup(initial: MailFilters = STORED) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let stored = initial;
  let offline = false;
  const waiting: { change: MailFilterChange; settle: (error?: Error, readBack?: boolean) => void }[] = [];
  const client = {
    getMailFilters: jest.fn(async (_session: string) => {
      if (offline) throw new Error("offline");
      return stored;
    }),
    changeMailFilters: (_session: string, change: MailFilterChange) =>
      new Promise<MailFilters | null>((resolve, reject) => {
        waiting.push({
          change,
          settle: (error, readBack = true) => {
            if (error) return reject(error);
            stored = applyMailFilterChange(stored, change);
            resolve(readBack ? stored : null);
          },
        });
      }),
  };
  const connection: MailFilterConnection<string> = { client, session: "synthetic-session" };
  const toasts = { saved: jest.fn<(message: string, undo: () => void) => void>(), failed: jest.fn<(message: string) => void>() };
  let latest: MailFilterController | null = null;
  function Probe() {
    latest = useMailFilterController(KEY, connection, toasts);
    return null;
  }
  const show = async () => {
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(React.createElement(QueryClientProvider, { client: queryClient }, React.createElement(Probe))));
  };
  await show();
  const run = async (step: () => unknown) => {
    await act(async () => {
      step();
      // A number of turns, not a time, so a busy computer cannot cut a save and its refetch short.
      for (let turn = 0; turn < 25; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  await run(() => undefined);
  const screen = (): MailFilterController => {
    if (!latest) throw new Error("not mounted");
    return latest;
  };
  return {
    client, queryClient, toasts, waiting, run, screen, show,
    goOffline: () => { offline = true; },
    blocked: () => screen().filters?.blocked.map(({ address }) => address),
    rules: () => screen().filters?.rules.map(({ id, enabled }) => (enabled ? id : `${id} off`)),
    settle: (index: number, error?: Error, readBack?: boolean) => run(() => waiting[index]?.settle(error, readBack)),
  };
}

afterEach(() => act(() => root.unmount()));

describe("sender lists and rules on screen", () => {
  it("shows a listed sender at once, offers Undo, and takes the entry back when the server refuses", async () => {
    const { blocked, run, screen, settle, toasts, waiting } = await setup();
    await run(() => screen().setSender("eve@shop.test", "blocked"));
    expect(blocked()).toEqual(["eve@shop.test"]);
    await settle(0);
    expect(toasts.saved).toHaveBeenCalledWith("Blocked eve@shop.test.", expect.any(Function));
    await run(() => toasts.saved.mock.calls[0]?.[1]());
    expect(waiting[1]?.change).toEqual({ type: "sender", entry: "eve@shop.test", list: null });
    expect(blocked()).toEqual([]);
    await settle(1, new Error("refused"));
    expect(blocked()).toEqual(["eve@shop.test"]);
    expect(toasts.failed).toHaveBeenCalledWith("refused");
  });

  it("sends changes one after another and shows each until the server has answered it", async () => {
    const { rules, run, screen, settle, waiting } = await setup();
    await run(() => {
      screen().save({ type: "moveRule", id: "r2", to: 0 });
      screen().save({ type: "enableRule", id: "r1", enabled: false });
    });
    expect(waiting).toHaveLength(1);
    expect(rules()).toEqual(["r2", "r1 off"]);
    await settle(0);
    expect(rules()).toEqual(["r2", "r1 off"]);
    await settle(1);
    expect(rules()).toEqual(["r2", "r1 off"]);
  });

  it("leaves no failed change on screen, also when the server stays unreachable", async () => {
    const { goOffline, rules, run, screen, settle } = await setup();
    goOffline();
    await run(() => {
      screen().save({ type: "enableRule", id: "r1", enabled: false });
      screen().save({ type: "enableRule", id: "r2", enabled: false });
    });
    await settle(0, new Error("offline"));
    expect(rules()).toEqual(["r1", "r2 off"]);
    await settle(1, new Error("offline"));
    expect(rules()).toEqual(["r1", "r2"]);
  });

  it("lists a new rule, and tells its form, only once the server stored it", async () => {
    const { run, screen, settle } = await setup();
    const onSaved = jest.fn();
    await run(() => screen().save({ type: "saveRule", id: null, rule: RULE }, onSaved));
    expect(screen().filters?.rules).toHaveLength(2);
    expect(onSaved).not.toHaveBeenCalled();
    await settle(0);
    expect(screen().filters?.rules.at(-1)?.rule).toEqual(RULE);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it("counts a change as saved and reads the lists again when the server saved it but sent none back", async () => {
    const { blocked, client, run, screen, settle, toasts, waiting } = await setup();
    await run(() => screen().setSender("eve@shop.test", "blocked"));
    await settle(0, undefined, false);
    expect(client.getMailFilters).toHaveBeenCalledTimes(2);
    expect(blocked()).toEqual(["eve@shop.test"]);
    expect(toasts.saved).toHaveBeenCalledTimes(1);
    expect(toasts.failed).not.toHaveBeenCalled();
    expect(waiting).toHaveLength(1);
  });

  it("keeps a saved change on screen when the lists can't be read after it", async () => {
    const { blocked, goOffline, run, screen, settle, toasts } = await setup();
    await run(() => {
      screen().setSender("eve@shop.test", "blocked");
      screen().save({ type: "saveRule", id: null, rule: RULE });
    });
    goOffline();
    await settle(0, undefined, false);
    await settle(1, undefined, false);
    expect(blocked()).toEqual(["eve@shop.test"]);
    expect(screen().filters?.rules.at(-1)?.rule).toEqual(RULE);
    expect(toasts.failed).not.toHaveBeenCalled();
  });

  it("knows on every screen that a save is still running", async () => {
    const { run, screen, settle, show } = await setup();
    await run(() => screen().save({ type: "enableRule", id: "r1", enabled: false }));
    act(() => root.unmount());
    await show();
    expect(screen().saving).toBe(true);
    await settle(0);
    expect(screen().saving).toBe(false);
  });

  it("brings nothing back when a save is answered after sign-out", async () => {
    const { queryClient, run, screen, settle, toasts } = await setup();
    await run(() => screen().setSender("eve@shop.test", "blocked"));
    act(() => root.unmount());
    queryClient.clear();
    await settle(0);
    expect(queryClient.getQueryData(KEY)).toBeUndefined();
    expect(toasts.saved).not.toHaveBeenCalled();
  });

  it("leaves a new session's lists alone when a save from before it is answered", async () => {
    const { blocked, queryClient, run, screen, settle, show, toasts } = await setup();
    await run(() => screen().setSender("eve@shop.test", "blocked"));
    act(() => root.unmount());
    queryClient.clear();
    await show();
    await settle(0);
    expect(blocked()).toEqual([]);
    expect(toasts.saved).not.toHaveBeenCalled();
  });

  it("takes an entry out of the list it is shown in and offers to put it back there", async () => {
    const { run, screen, settle, toasts, waiting } = await setup();
    await run(() => screen().removeSender("eve@shop.test", "allowed"));
    await settle(0);
    expect(toasts.saved).toHaveBeenCalledWith("Removed eve@shop.test from Allowed.", expect.any(Function));
    await run(() => toasts.saved.mock.calls[0]?.[1]());
    expect(waiting.map(({ change }) => change)).toEqual([
      { type: "removeSender", entry: "eve@shop.test", list: "allowed" },
      { type: "sender", entry: "eve@shop.test", list: "allowed" },
    ]);
  });

  it("restores what decided a sender's mail when it stood in both lists", async () => {
    const { run, screen, settle, toasts, waiting } = await setup({
      ...STORED,
      allowed: [{ id: "a1", address: "eve@shop.test" }],
      blocked: [{ id: "b1", address: "eve@shop.test" }],
    });
    await run(() => screen().removeSender("eve@shop.test", "blocked"));
    await settle(0);
    await run(() => toasts.saved.mock.calls[0]?.[1]());
    expect(waiting[1]?.change).toEqual({ type: "sender", entry: "eve@shop.test", list: "allowed" });
  });

  it("reads the lists again when its page opens, for what another device changed", async () => {
    const { client, queryClient } = await setup();
    expect(queryClient.getQueryCache().find({ queryKey: KEY })?.isStale()).toBe(true);
    expect(client.getMailFilters).toHaveBeenCalledTimes(1);
  });
});
