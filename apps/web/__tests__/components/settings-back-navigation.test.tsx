/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";
import type { RecentContactEntry } from "@workspace/calendar-core";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));
jest.mock("../../components/solace-avatar", () => ({ SolaceAvatar: () => null }));
jest.mock("../../components/settings/settings-confirm-toast", () => ({
  confirmActionToast: jest.fn(),
}));
jest.mock("../../lib/mail/mail-display-settings", () => ({
  useMailDisplaySettings: () => ({ settings: {} }),
  isTrustedSender: () => false,
}));
jest.mock("../../hooks/use-recent-contacts", () => ({
  useRecentContacts: () => ({
    payload: { version: 1, contacts: [mockContact] },
    filterContacts: () => [mockContact],
    isLoading: false,
    isAvailable: true,
  }),
}));

import { PaletteView, PaletteViewHeader } from "../../components/command-palette/palette-ui";
import { PaletteBesideContext } from "../../components/command-palette/palette-beside-context";
import { ContactsSettingsPanel } from "../../components/mail/contacts-settings-panel";

const mockContact: RecentContactEntry = {
  email: "alex@solace.test",
  displayName: "Alex Example",
  lastUsedAt: "2026-01-01T12:00:00.000Z",
  useCount: 1,
  contexts: ["mail"],
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function click(selector: string) {
  const button = container.querySelector<HTMLButtonElement>(selector);
  if (!button) throw new Error(`Missing navigation control: ${selector}`);
  act(() => button.click());
}

describe("settings back navigation", () => {
  it("aligns a desktop search toolbar with the page content instead of insetting it twice", () => {
    act(() => root.render(
      <PaletteBesideContext value={{ nested: false }}>
        <PaletteView title="Contacts" onBack={() => {}} toolbar={<input aria-label="Search contacts" />}>
          <span>Contact list</span>
        </PaletteView>
      </PaletteBesideContext>,
    ));
    const toolbarContent = container.querySelector('[aria-label="Search contacts"]')?.parentElement;
    const toolbarFrame = toolbarContent?.parentElement;
    const bodyFrame = container.querySelector('[data-slot="palette-body"]');
    expect(toolbarContent?.className).toBe(bodyFrame?.firstElementChild?.className);
    expect(toolbarFrame?.classList.contains("px-8")).toBe(true);
    expect(toolbarFrame?.classList.contains("lg:px-10")).toBe(true);
    expect(toolbarContent?.classList.contains("px-8")).toBe(false);
    expect(toolbarContent?.classList.contains("lg:px-10")).toBe(false);
  });

  it.each([null, { nested: false }, { nested: true }])(
    "returns from a contact editor to Contacts without closing settings (%j)",
    (context) => {
      const goBack = jest.fn();
      act(() => root.render(
        <PaletteBesideContext value={context}>
          <ContactsSettingsPanel goBack={goBack} />
        </PaletteBesideContext>,
      ));
      const row = Array.from(container.querySelectorAll("button")).find(
        (button) => button.textContent?.includes("Alex Example"),
      );
      if (!row) throw new Error("Contact row missing");
      act(() => row.click());
      expect(container.querySelector("#contact-name")).not.toBeNull();
      click('[aria-label="Back to Contacts"]');
      expect(container.querySelector("#contact-name")).toBeNull();
      expect(container.querySelector('[aria-label="Search contacts"]')).not.toBeNull();
      expect(goBack).not.toHaveBeenCalled();
    },
  );

  it.each(["Mailboxes", "Labels", "Categories", "Signatures", "Templates"])(
    "shows the local editor's Back to %s even without navigation history",
    (parent) => {
      const onBack = jest.fn();
      act(() => root.render(
        <PaletteBesideContext value={{ nested: false }}>
          <PaletteViewHeader title="Edit" backLabel={parent} onBack={onBack} />
        </PaletteBesideContext>,
      ));
      click(`[aria-label="Back to ${parent}"]`);
      expect(onBack).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps top-level desktop pages flat but shows Back for history-based navigation", () => {
    const onBack = jest.fn();
    act(() => root.render(
      <PaletteBesideContext value={{ nested: false }}>
        <PaletteViewHeader title="Contacts" onBack={onBack} />
      </PaletteBesideContext>,
    ));
    expect(container.querySelector("button")).toBeNull();
    act(() => root.render(
      <PaletteBesideContext value={{ nested: true }}>
        <PaletteViewHeader title="Contacts" onBack={onBack} />
      </PaletteBesideContext>,
    ));
    click('[aria-label="Back"]');
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
