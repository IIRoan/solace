/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));

import {
  searchSettingsPages,
  useCommandPaletteList,
  type PaletteListItem,
} from "@/hooks/use-command-palette-list";
import { CommandPaletteSettingsList } from "@/components/command-palette/settings-list";
import {
  buildMailPaletteSearchItems,
  buildMailPaletteSections,
} from "@/components/mail/mail-command-palette-items";
import { buildUnifiedSettingsSections } from "@/components/settings/unified-settings-nav";
import { MAIL_SETTINGS_NAV_ITEMS } from "@/components/mail/mail-settings-navigation";

const Icon = () => null;
const ITEMS: PaletteListItem[] = ["labels", "contacts", "account"].map((id) => ({
  id,
  label: id,
  description: "",
  icon: Icon,
}));
const SECURITY: PaletteListItem = { id: "security", label: "security", description: "", icon: Icon, keywords: ["passkey"] };

function Harness({
  beside,
  atList = true,
  openItem,
  showList = () => {},
}: {
  beside: boolean;
  atList?: boolean;
  openItem: (item: PaletteListItem) => void;
  showList?: () => void;
}) {
  const list = useCommandPaletteList({
    items: ITEMS,
    searchItems: [...ITEMS, SECURITY],
    open: true,
    atList,
    openItem,
    showList,
    beside,
  });
  return (
    <CommandPaletteSettingsList
      list={list}
      listRef={list.listRef}
      inputRef={list.inputRef}
      beside={beside}
      sections={[
        { label: "Mail", items: ITEMS.slice(0, 2) },
        { label: "General", items: ITEMS.slice(2) },
      ]}
    />
  );
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function press(target: Element, key: string) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function searchField() {
  const input = container.querySelector<HTMLInputElement>('input[role="combobox"]');
  if (!input) throw new Error("search field missing");
  return input;
}

describe("CommandPaletteSettingsList", () => {
  it("finds calendar display controls in General from either app", () => {
    const calendar = buildUnifiedSettingsSections({ calendarCount: 1, trashCount: 0, hasLists: false });
    const mail = buildMailPaletteSections({ beside: true });
    const menus: { items: PaletteListItem[] }[][] = [calendar, mail];
    for (const sections of menus) {
      const items = sections.flatMap((section) => section.items);
      expect(searchSettingsPages(items, "week numbers")[0]?.id).toBe("general");
      expect(searchSettingsPages(items, "compact view")[0]?.id).toBe("general");
    }
  });

  it("finds the setting that stops links from asking under Reading from either app", () => {
    const calendar = buildUnifiedSettingsSections({ calendarCount: 1, trashCount: 0, hasLists: false });
    const mail = buildMailPaletteSections({ beside: true });
    const menus: { items: PaletteListItem[] }[][] = [calendar, mail];
    for (const sections of menus) {
      const items = sections.flatMap((section) => section.items);
      for (const query of ["links", "confirm link", "link popup"]) {
        expect(searchSettingsPages(items, query)[0]?.id).toBe("mail-reading");
      }
    }
  });

  it("walks the pages with the arrow keys from the search field and opens the highlighted one with Enter", () => {
    const opened: string[] = [];
    act(() => root.render(<Harness beside={false} openItem={(item) => opened.push(item.id)} />));

    const input = searchField();
    const options = Array.from(container.querySelectorAll('[role="option"]'));
    expect(input.getAttribute("aria-controls")).toBe(container.querySelector('[role="listbox"]')?.id);
    expect(
      Array.from(container.querySelectorAll('[role="group"]')).map((group) => group.getAttribute("aria-label")),
    ).toEqual(["Mail", "General"]);
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0]?.id);

    press(input, "ArrowUp");
    expect(input.getAttribute("aria-activedescendant")).toBe(options[2]?.id);
    press(input, "ArrowDown");
    press(input, "ArrowDown");
    expect(input.getAttribute("aria-activedescendant")).toBe(options[1]?.id);
    press(input, "Enter");
    expect(opened).toEqual(["contacts"]);
  });

  it("searches every page by name and keyword, including nested ones, and says when nothing matches", () => {
    const opened: string[] = [];
    act(() => root.render(<Harness beside={false} openItem={(item) => opened.push(item.id)} />));

    type(searchField(), "passkey");
    expect(Array.from(container.querySelectorAll('[role="option"]')).map((option) => option.textContent)).toEqual([
      "security",
    ]);
    expect(container.querySelector('[role="group"][aria-label]')).toBeNull();
    press(searchField(), "Enter");
    expect(opened).toEqual(["security"]);

    type(searchField(), "zzz");
    expect(container.querySelectorAll('[role="option"]')).toHaveLength(0);
    expect(container.textContent).toContain("No settings match “zzz”");
    expect(searchField().hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("beside a sheet, a click shows the page and leaves an open one; a double click does not open it again", () => {
    const opened: string[] = [];
    const showList = jest.fn();
    act(() =>
      root.render(
        <Harness beside atList={false} openItem={(item) => opened.push(item.id)} showList={showList} />,
      ),
    );

    const account = container.querySelectorAll<HTMLElement>('[role="option"]')[2];
    act(() => account?.click());
    expect(account?.getAttribute("aria-selected")).toBe("true");
    expect(showList).toHaveBeenCalledTimes(1);
    act(() => {
      account?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(opened).toEqual([]);
  });
});

describe("searchSettingsPages", () => {
  it("puts pages named by the query before pages that only mention it", () => {
    const pages: PaletteListItem[] = [
      { id: "security", label: "Security", description: "", icon: Icon, keywords: ["password"] },
      { id: "password", label: "Password", description: "", icon: Icon },
      { id: "theme", label: "Theme", description: "", icon: Icon },
    ];
    expect(searchSettingsPages(pages, "pass").map((page) => page.id)).toEqual(["password", "security"]);
    expect(searchSettingsPages(pages, "SECURITY password").map((page) => page.id)).toEqual(["security"]);
  });
});

describe("buildMailPaletteSections", () => {
  it("groups Mail settings into Solace, Mail, and optional Lists sections", () => {
    const sections = buildMailPaletteSections({ beside: true });
    expect(sections.map((section) => section.label)).toEqual(["Solace", "Mail"]);
    expect(sections[0]?.items.map((item) => item.id)).toEqual([
      "general",
      "notifications",
      "privacy",
    ]);
    expect(sections[1]?.items.map((item) => item.id)).toEqual([
      "mail-writing",
      "mail-reading",
      "mail-senders",
      "mail-rules",
      "auto-reply",
      "masked-addresses",
      "mailboxes",
      "labels",
      "contacts",
    ]);

    const withLists = buildMailPaletteSections({ beside: true, hasLists: true });
    expect(withLists.map((section) => section.label)).toEqual([
      "Solace",
      "Mail",
      "Lists",
    ]);
  });

  it("lets the search find Mail's pages and nested settings", () => {
    const ids = buildMailPaletteSearchItems({}).map((item) => item.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "general",
        "privacy",
        "mail-writing",
        "mail-reading",
        ...MAIL_SETTINGS_NAV_ITEMS.map((item) => item.id),
        "security",
        "invites",
      ]),
    );
  });
});
