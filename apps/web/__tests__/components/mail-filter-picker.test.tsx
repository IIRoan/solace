/** @jest-environment jsdom */
import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";
import type { MailSearchFilters } from "@workspace/calendar-core";
import { MailFilterPicker } from "../../components/mail/mail-filter-picker";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("@/hooks/use-recent-contacts", () => {
  const ruben = { email: "ruben@solace.test", displayName: "Ruben", lastUsedAt: "2026-12-01T10:00:00.000Z", useCount: 4, contexts: [] };
  return {
    useRecentContacts: ({ query }: { query?: string }) => ({
      suggestions: query && "ruben".startsWith(query.toLowerCase()) ? [ruben] : [],
      contacts: [ruben],
    }),
  };
});

jest.mock("lucide-react", () => {
  const Icon = (props: React.SVGProps<SVGSVGElement>) => <svg {...props} />;
  return new Proxy({}, { get: () => Icon });
});

jest.mock("../../components/mail/mail-avatar", () => ({
  SenderAvatar: () => <span />,
}));

describe("MailFilterPicker", () => {
  let container: HTMLDivElement;
  let root: Root;
  let onFiltersChange: jest.Mock<(filters: MailSearchFilters) => void>;

  const input = () => {
    const field = container.querySelector<HTMLInputElement>("[role='combobox']");
    if (!field) throw new Error("no field");
    return field;
  };
  const options = () => Array.from(container.querySelectorAll<HTMLElement>("[role='option']"));
  const type = (value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input(), value);
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
  const press = (key: string) =>
    act(() => void input().dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key })));

  function renderPicker(filters: MailSearchFilters) {
    act(() =>
      root.render(
        <MailFilterPicker
          filters={filters}
          onFiltersChange={onFiltersChange}
          context={{
            mailboxes: [
              { id: "inbox", name: "Inbox", role: "inbox" },
              { id: "archive", name: "Archive", role: "archive" },
            ],
            labels: [],
          }}
          currentMailboxId="inbox"
          accountEmail="me@solace.test"
          timezone="Europe/Amsterdam"
        />,
      ),
    );
  }

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    onFiltersChange = jest.fn();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("lists the filters that are on in words and removes one", () => {
    renderPicker({ conditions: [{ from: "ruben@solace.test" }, { hasAttachment: true }] });
    expect(container.querySelector("[aria-label='Filters on']")?.textContent).toBe("OnFrom RubenHas attachment");
    act(() => container.querySelector<HTMLButtonElement>("[aria-label='Remove Has attachment']")?.click());
    expect(onFiltersChange).toHaveBeenCalledWith({ conditions: [{ from: "ruben@solace.test" }] });
  });

  it("finds a person as they are typed and adds them with the keyboard", () => {
    renderPicker({ conditions: [{ hasAttachment: true }] });
    type("ru");
    expect(options().map((option) => option.textContent?.replace("↵", ""))).toEqual([
      "From Ruben",
      "To Ruben",
      "Subject has “ru”",
      "Body has “ru”",
    ]);
    press("ArrowDown");
    expect(input().getAttribute("aria-activedescendant")).toBe(options()[1]?.id);
    press("Enter");
    expect(onFiltersChange).toHaveBeenCalledWith({ conditions: [{ hasAttachment: true }, { to: "ruben@solace.test" }] });
    expect(input().value).toBe("");
  });

  it("offers another folder to search in by its name", () => {
    renderPicker({ conditions: [] });
    type("arch");
    act(() => options().find((option) => option.textContent?.startsWith("In Archive"))?.click());
    expect(onFiltersChange).toHaveBeenCalledWith({ conditions: [{ inMailbox: { id: "archive", name: "Archive" } }] });
  });
});
