/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { MailSearchFilters } from "@workspace/calendar-core";
import { MailFilterPage, MailSearchFilterSection } from "./MailSearchFilters";

type ItemProps = { label: string; onPress?: () => void; accessibilityLabel?: string };
type FieldProps = { value: string; onChangeText: (text: string) => void; accessibilityLabel?: string };

jest.mock("@workspace/native-core/hooks/use-recent-contacts", () => ({
  useRecentContacts: ({ query }: { query?: string } = {}) => {
    const ruben = { email: "ruben@solace.test", displayName: "Ruben" };
    return { suggestions: query && "ruben".startsWith(query) ? [ruben] : [], contacts: [ruben] };
  },
}));
jest.mock("@workspace/native-core/components/IdentityAvatar", () => ({ IdentityAvatar: () => null }));
jest.mock("@workspace/native-core/components/sheet/SheetPageStack", () => ({
  SheetSubPage: ({ title, children }: { title: string; children?: ReactNode }) => <section aria-label={title}>{children}</section>,
}));
jest.mock("@workspace/native-core/components/sheet/SheetSections", () => ({
  SheetScroll: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  SheetSection: ({ title, children }: { title?: string; children?: ReactNode }) => <div aria-label={title}>{children}</div>,
  SheetGroup: ({ children }: { children?: ReactNode }) => <ul>{children}</ul>,
  SheetItem: ({ label, onPress, accessibilityLabel }: ItemProps) => (
    <button type="button" aria-label={accessibilityLabel ?? label} onClick={onPress}>{label}</button>
  ),
  SheetSearchField: ({ value, onChangeText, accessibilityLabel }: FieldProps) => (
    <input aria-label={accessibilityLabel} value={value} onChange={(event) => onChangeText(event.target.value)} />
  ),
}));

const SEARCH_CONTEXT = {
  mailboxes: [
    { id: "inbox", name: "Inbox", role: "inbox" },
    { id: "archive", name: "Archive", role: "archive" },
  ],
  labels: [],
};

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function labels() {
  return Array.from(container.querySelectorAll("button"), (button) => button.getAttribute("aria-label"));
}

function type(text: string) {
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Filter by"]');
  if (!input) throw new Error("No filter field");
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setValue?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function press(label: string) {
  const button = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!button) throw new Error(`No ${label}`);
  act(() => button.click());
}

it("lists filters in words and removes one", () => {
  const onFiltersChange = jest.fn();
  const filters: MailSearchFilters = { conditions: [{ from: "ruben@solace.test" }, { hasAttachment: true }] };
  act(() => root.render(<MailSearchFilterSection filters={filters} onFiltersChange={onFiltersChange} issues={[]} onAddFilter={jest.fn()} />));

  expect(labels()).toEqual(["Remove From Ruben", "Remove Has attachment", "Add filter"]);
  press("Remove From Ruben");
  expect(onFiltersChange).toHaveBeenCalledWith({ conditions: [{ hasAttachment: true }] });
});

it("finds people and folders by what is typed and adds the one picked", () => {
  const onFiltersChange = jest.fn();
  act(() =>
    root.render(
      <MailFilterPage
        inputRef={{ current: null }}
        searchContext={SEARCH_CONTEXT}
        currentMailboxId="inbox"
        filters={{ conditions: [] }}
        onFiltersChange={onFiltersChange}
      />,
    ),
  );

  type("ru");
  expect(labels()).toEqual(["Add From Ruben", "Add To Ruben", "Add Subject has “ru”", "Add Body has “ru”"]);

  type("arch");
  press("Add In Archive");
  expect(onFiltersChange).toHaveBeenCalledWith({ conditions: [{ inMailbox: { id: "archive", name: "Archive" } }] });
  expect(container.querySelector<HTMLInputElement>('input[aria-label="Filter by"]')?.value).toBe("");
});
