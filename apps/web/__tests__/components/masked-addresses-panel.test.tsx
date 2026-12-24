/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { MaskedAddress } from "@workspace/calendar-core";
import type { MailConnection } from "@/hooks/use-mail-vacation-response";

type Draft = { id: string; label: string; note: string; expiry: string };
const mockToast = { success: jest.fn(), error: jest.fn() };
jest.mock("@/lib/mail/api-service", () => ({ mailDemoApiService: {} }));
jest.mock("@/lib/mail/mailbox-name-cipher", () => ({ getMailboxNameCipher: async () => null }));
jest.mock("@workspace/calendar-client/masked-addresses-client", () => ({
  MaskedAddressesClient: class {
    list = () => mockClient.list();
    create = (input: Draft) => mockClient.create(input);
    setEnabled = (id: string, enabled: boolean) => mockClient.setEnabled(id, enabled);
    updateDetails = (address: MaskedAddress, draft: object) => mockClient.updateDetails(address, draft);
    remove = (id: string) => mockClient.remove(id);
  },
}));
jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));
jest.mock("@workspace/ui/lib/toast", () => ({ toast: { success: (text: string) => mockToast.success(text), error: (text: string) => mockToast.error(text) } }));
jest.mock("@/components/settings/settings-confirm-toast", () => ({
  confirmActionToast: ({ onConfirm }: { onConfirm: () => void }) => onConfirm(),
}));

import { MaskedAddressesPanel } from "@/components/mail/masked-addresses-panel";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const shop: MaskedAddress = {
  id: "m1",
  email: "abc.def@solace.test",
  enabled: true,
  expiresAt: null,
  details: { label: "Shop", note: "Orders", site: "shop.example" },
};
const old: MaskedAddress = { ...shop, id: "m2", email: "old.def@solace.test", expiresAt: "2026-12-02T10:00:00Z", details: { label: "Old", note: "" } };
let stored: MaskedAddress[];
const mockClient = {
  list: jest.fn(async () => stored),
  create: jest.fn(async (input: Draft) => {
    stored = [{ ...shop, id: "m3", email: "new.def@solace.test", details: { label: input.label, note: input.note } }, ...stored];
    return "m3";
  }),
  setEnabled: jest.fn(async (id: string, enabled: boolean) => {
    stored = stored.map((entry) => (entry.id === id ? { ...entry, enabled } : entry));
  }),
  updateDetails: jest.fn(async (_address: MaskedAddress, _draft: object) => undefined),
  remove: jest.fn(async (id: string) => {
    stored = stored.filter((entry) => entry.id !== id);
  }),
};
let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function open() {
  const connection = {} as unknown as MailConnection; // Only its presence is read.
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <MaskedAddressesPanel goBack={() => {}} connection={connection} userId="u1" timezone="Europe/Amsterdam" />
      </QueryClientProvider>,
    ),
  );
  await flush();
}

beforeEach(async () => {
  jest.clearAllMocks();
  mockClient.list.mockImplementation(async () => stored);
  stored = [shop, old];
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await open();
});
afterEach(() => {
  act(() => root.unmount());
  queryClient.clear();
  container.remove();
});

function button(text: string) {
  const found = Array.from(container.querySelectorAll("button")).find((element) => element.textContent?.includes(text));
  if (!found) throw new Error(`No button ${text}`);
  return found;
}
async function press(text: string) {
  await act(async () => button(text).click());
  await flush();
}
function type(label: string, value: string) {
  const field = Array.from(container.querySelectorAll("label")).find((element) => element.textContent === label);
  const input = document.getElementById(field?.htmlFor ?? "");
  if (!input) throw new Error(`No field ${label}`);
  const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return input;
}
const receives = () => container.querySelector<HTMLButtonElement>('button[role="switch"]');

it("lists each address with its label and whether it still receives", () => {
  expect(button("Shop").textContent).toContain("abc.def@solace.test");
  expect(button("Shop").textContent).toContain("On");
  expect(button("Old").textContent).toContain("Expired 2 Dec 2026");
  expect(container.textContent).toContain("If you reply, people see your real address.");
});

it("makes an address and opens it ready to copy", async () => {
  await press("New masked address");
  type("Label", "Books");
  await press("Create address");
  expect(mockClient.create).toHaveBeenCalledWith({ id: expect.stringMatching(/^[0-9a-f]{32}$/), label: "Books", note: "", expiry: "never" });
  expect(container.textContent).toContain("new.def@solace.test");
  const writeText = jest.fn(async (_text: string) => undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  await press("Copy");
  expect(writeText).toHaveBeenCalledWith("new.def@solace.test");
});

it("says a new address exists when the list can't be read again, and shows it on retry", async () => {
  await press("New masked address");
  mockClient.list.mockRejectedValueOnce(new Error("Offline"));
  await press("Create address");
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Your address was created, but it couldn't be loaded");
  await press("Try again");
  expect(container.textContent).toContain("new.def@solace.test");
});

it("shows an address as expired when its time comes, even while the server can't be reached", async () => {
  stored = [{ ...shop, expiresAt: new Date(Date.now() + 1_100).toISOString() }];
  await act(async () => queryClient.refetchQueries());
  await flush();
  expect(button("Shop").textContent).toContain("On until");
  mockClient.list.mockRejectedValue(new Error("Offline"));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 1_300)));
  mockClient.list.mockImplementation(async () => stored);
  expect(button("Shop").textContent).toContain("Expired");
});

it("shows an address that expired since the list was last read as expired when the list opens offline", async () => {
  await act(async () => root.render(null));
  const expired = [{ ...shop, expiresAt: new Date(Date.now() - 30_000).toISOString() }];
  for (const { queryKey } of queryClient.getQueryCache().getAll()) queryClient.setQueryData(queryKey, expired, { updatedAt: Date.now() - 60_000 });
  mockClient.list.mockRejectedValueOnce(new Error("Offline"));
  await open();
  expect(button("Shop").textContent).toContain("Expired");
});

it("makes an address with the chosen expiry", async () => {
  await press("New masked address");
  type("Label", "Conference");
  // Radix keeps a native select in the form, which stands in for its pointer-only list here.
  const expires = container.querySelector("select");
  if (!expires) throw new Error("No expiry field");
  await act(async () => {
    expires.value = "month";
    expires.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await press("Create address");
  expect(mockClient.create).toHaveBeenCalledWith(expect.objectContaining({ label: "Conference", note: "", expiry: "month" }));
});

it("keeps what was typed and names the limit when the server allows no more addresses", async () => {
  mockClient.create.mockRejectedValueOnce({ error: "Conflict", message: "Too many", statusCode: 409, code: "MASKED_ADDRESS_LIMIT" });
  await press("New masked address");
  const label = type("Label", "Books");
  await press("Create address");
  expect(mockToast.error).toHaveBeenCalledWith(expect.stringContaining("reached the limit"));
  expect(label).toHaveProperty("value", "Books");
});

it("shows an address the server made although its answer was lost", async () => {
  await press("New masked address");
  mockClient.create.mockImplementationOnce(async ({ id }) => {
    stored = [{ ...shop, id, email: "lost.def@solace.test", details: { label: "Lost", note: "" } }, ...stored];
    throw new Error("Offline");
  });
  await press("Create address");
  expect(mockToast.error).toHaveBeenCalledWith("Couldn't create the address. Try again.");
  mockClient.create.mockImplementationOnce(async ({ id }) => id);
  await press("Create address");
  const [first, again] = mockClient.create.mock.calls;
  expect(again?.[0].id).toBe(first?.[0].id);
  expect(container.textContent).toContain("lost.def@solace.test");
  expect(receives()?.getAttribute("aria-checked")).toBe("true");
});

it.each([
  ["Save", mockClient.updateDetails, "Couldn't save the change. Try again."],
  ["Delete", mockClient.remove, "Couldn't delete the address. Try again."],
])("reads the list again after a failed %s", async (action, call, message) => {
  await press("Shop");
  call.mockImplementationOnce(async () => {
    stored = [old];
    throw new Error("Offline");
  });
  await press(action);
  expect(mockToast.error).toHaveBeenCalledWith(message);
  expect(container.textContent).toContain("old.def@solace.test");
  expect(container.textContent).not.toContain("abc.def@solace.test");
});

it("still shows an address as on after turning it off and on again both failed", async () => {
  await press("Shop");
  let fail = () => {};
  mockClient.setEnabled
    .mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = () => reject(new Error("Offline")))))
    .mockRejectedValueOnce(new Error("Offline"));
  mockClient.list.mockRejectedValue(new Error("Offline"));
  await act(async () => receives()?.click());
  await flush();
  expect(receives()?.getAttribute("aria-checked")).toBe("false");
  await act(async () => receives()?.click());
  fail();
  await flush();
  expect(mockClient.setEnabled.mock.calls).toEqual([["m1", false], ["m1", true]]);
  expect(receives()?.getAttribute("aria-checked")).toBe("true");
});

it("turns an address off at once and back on when the server refuses", async () => {
  await press("Shop");
  await act(async () => receives()?.click());
  await flush();
  expect(mockClient.setEnabled).toHaveBeenCalledWith("m1", false);
  expect(receives()?.getAttribute("aria-checked")).toBe("false");
  mockClient.setEnabled.mockRejectedValueOnce(new Error("Offline"));
  await act(async () => receives()?.click());
  await flush();
  expect(receives()?.getAttribute("aria-checked")).toBe("false");
  expect(mockToast.error).toHaveBeenCalledTimes(1);
});

it("cannot turn an expired address on again", async () => {
  await press("Old");
  expect(receives()?.disabled).toBe(true);
  expect(receives()?.getAttribute("aria-checked")).toBe("false");
});

it("saves a label over what was stored, and refuses one that is too long beside its field", async () => {
  await press("Shop");
  const label = type("Label", "x".repeat(81));
  await press("Save");
  expect(mockClient.updateDetails).not.toHaveBeenCalled();
  expect(document.getElementById(label.getAttribute("aria-describedby") ?? "")?.textContent).toBe("Use 80 characters or fewer.");
  type("Label", "Bookshop");
  await press("Save");
  expect(mockClient.updateDetails).toHaveBeenCalledWith(shop, expect.objectContaining({ label: "Bookshop", note: "Orders" }));
  expect(container.textContent).toContain("Your addresses");
});

it("tells an edit from what another device stored since, even once the list was read again", async () => {
  await press("Shop");
  stored = stored.map((entry) => (entry.id === "m1" ? { ...entry, details: { label: "Shop", note: "Returns" } } : entry));
  await act(async () => receives()?.click());
  await flush();
  type("Label", "Bookshop");
  await press("Save");
  expect(mockClient.updateDetails).toHaveBeenCalledWith(expect.objectContaining({ id: "m1", details: shop.details }), expect.objectContaining({ label: "Bookshop", note: "Orders" }));
});

it("removes a deleted address from the list", async () => {
  await press("Shop");
  await press("Delete");
  expect(mockClient.remove).toHaveBeenCalledWith("m1");
  expect(container.textContent).not.toContain("abc.def@solace.test");
  expect(container.textContent).toContain("old.def@solace.test");
});
