/** @jest-environment jsdom */

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Alert, type AlertButton } from "react-native";
import { QueryClient } from "@tanstack/react-query";
import { confirmRestart, useUnsavedWork } from "./unsaved-work";

jest.mock("react-native", () => ({ Alert: { alert: jest.fn() } }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function Form({ dirty }: { dirty: boolean }) {
  useUnsavedWork(() => dirty);
  return null;
}

it("asks before restarting over an open form with changes, and only then", () => {
  const client = new QueryClient();
  const restart = jest.fn();
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Form dirty={false} />));
  confirmRestart(client, restart);
  expect(restart).toHaveBeenCalledTimes(1);

  act(() => root.render(<Form dirty />));
  confirmRestart(client, restart);
  expect(restart).toHaveBeenCalledTimes(1);
  expect(Alert.alert).toHaveBeenCalledTimes(1);

  act(() => root.unmount());
  confirmRestart(client, restart);
  expect(restart).toHaveBeenCalledTimes(2);
  jest.mocked(Alert.alert).mockClear();
});

it("restarts at once, and asks first while a change is unsaved", () => {
  const client = new QueryClient();
  const restart = jest.fn();
  confirmRestart(client, restart);
  expect(restart).toHaveBeenCalledTimes(1);
  expect(Alert.alert).not.toHaveBeenCalled();

  client.getMutationCache().build(client, { mutationFn: () => new Promise(() => undefined) }).execute(undefined).catch(() => undefined);
  confirmRestart(client, restart);
  expect(restart).toHaveBeenCalledTimes(1);
  const buttons: AlertButton[] = jest.mocked(Alert.alert).mock.calls[0]?.[2] ?? [];
  buttons.find(({ text }) => text === "Restart")?.onPress?.();
  expect(restart).toHaveBeenCalledTimes(2);
});
