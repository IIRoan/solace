/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, expect, it, jest } from "@jest/globals";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";

const mockOffline = jest.fn(async () => {
  throw new Error("offline");
});
jest.mock("@/lib/calendar-api-service", () => ({
  calendarApiService: { deleteCalendarAdvanced: () => mockOffline(), resetUserSettings: () => mockOffline() },
}));
jest.mock("@/lib/api-clients", () => ({ accountApiService: { deleteRecoveryKit: () => mockOffline() } }));
jest.mock("@/lib/auth-client", () => ({ useSession: () => ({ data: null }) }));
jest.mock("@/lib/e2ee-crypto", () => ({ e2eeModule: {} }));
jest.mock("@/lib/e2ee-payloads", () => ({ getEncryptionSession: jest.fn() }));
jest.mock("@/lib/e2ee-session", () => ({ getActiveE2eeSession: jest.fn() }));

import type { MaskedAddressesClient } from "@workspace/calendar-client/masked-addresses-client";
import { useMaskedAddresses } from "@workspace/calendar-client/use-masked-addresses";
import { useCalendarData } from "@/hooks/use-calendar-data";
import { useRecoveryKit } from "@/hooks/use-recovery-kit";
import { useSettingsState } from "@/hooks/use-settings";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const addresses = { list: async () => [], remove: () => mockOffline() } as unknown as MaskedAddressesClient; // Only what a delete uses.

const actions: Record<string, () => () => Promise<unknown>> = {
  "deleting a calendar": () => {
    const { deleteCalendar } = useCalendarData({ timezone: "UTC" });
    return () => deleteCalendar("calendar-1");
  },
  "resetting the settings": () => useSettingsState().resetSettings,
  "removing the recovery kit": () => useRecoveryKit().remove.mutateAsync,
  "deleting a masked address": () => {
    const { remove } = useMaskedAddresses(addresses, ["masked"]);
    return () => remove("address-1");
  },
};

afterEach(() => onlineManager.setOnline(true));

it.each(Object.keys(actions))("%s fails at once while the browser is offline", async (name) => {
  onlineManager.setOnline(false);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(document.createElement("div"));
  let run: () => Promise<unknown> = async () => undefined;
  function Harness() {
    const action = actions[name]();
    React.useEffect(() => {
      run = action;
    });
    return null;
  }
  await act(async () => root.render(<QueryClientProvider client={queryClient}><Harness /></QueryClientProvider>));
  let outcome = "waiting";
  await act(async () => {
    run().catch((error: Error) => {
      outcome = error.message;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(outcome).toBe("offline");
  act(() => root.unmount());
  queryClient.clear();
});
