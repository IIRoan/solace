/** @jest-environment jsdom */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, jest } from "@jest/globals";

// The package root pulls in mail crypto, which needs a TextEncoder jsdom lacks.
jest.mock("@workspace/calendar-core", () => ({
  ...jest.requireActual<object>("@workspace/calendar-core/push-device"),
  getErrorMessage: (error: Error, fallback: string) => error.message || fallback,
}));

import { useSignOutElsewhere } from "../use-sign-out-elsewhere";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Options = Parameters<typeof useSignOutElsewhere>[0];

async function run(
  answer: { error: { message?: string } | null },
  loadPushToken?: Options["loadPushToken"],
) {
  const $fetch = jest.fn<Options["authClient"]["$fetch"]>(async () => answer);
  const notify = jest.fn<Options["notify"]>();
  const client = new QueryClient();
  const root = createRoot(document.createElement("div"));
  let signOut: () => void = () => undefined;
  function Probe() {
    signOut = useSignOutElsewhere({ authClient: { $fetch }, loadPushToken, notify }).mutate;
    return null;
  }
  act(() =>
    root.render(
      React.createElement(QueryClientProvider, { client }, React.createElement(Probe)),
    ),
  );
  await act(async () => signOut());
  act(() => root.unmount());
  client.clear();
  return { $fetch, notify };
}

it("names this phone's push token, so only the other devices go quiet", async () => {
  const { $fetch, notify } = await run({ error: null }, async () => "push-here");
  expect($fetch).toHaveBeenCalledWith("/revoke-other-sessions", {
    method: "POST",
    body: { pushToken: "push-here" },
  });
  expect(notify).toHaveBeenCalledWith("You're signed out everywhere else.", "success");
});

it("sends no token from a browser or a phone without pushes", async () => {
  const none = { method: "POST", body: {} };
  expect((await run({ error: null })).$fetch).toHaveBeenCalledWith("/revoke-other-sessions", none);
  expect((await run({ error: null }, async () => null)).$fetch).toHaveBeenCalledWith(
    "/revoke-other-sessions",
    none,
  );
});

it("never claims success when the server refused", async () => {
  const { notify } = await run({ error: { message: "Passkey needed" } });
  expect(notify.mock.calls).toEqual([["Passkey needed", "error"]]);
});
