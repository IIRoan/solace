import { Alert, type AlertButton } from "react-native";
import { QueryClient } from "@tanstack/react-query";
import { confirmRestart } from "./unsaved-work";

jest.mock("react-native", () => ({ Alert: { alert: jest.fn() } }));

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
