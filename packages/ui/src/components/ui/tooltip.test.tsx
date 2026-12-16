/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";

import { SimpleTooltip } from "./tooltip";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  jest.restoreAllMocks();
});

function focusTrigger(focusVisible: boolean) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(
      <SimpleTooltip content="Mailbox settings">
        <button type="button" aria-label="Mailbox settings" />
      </SimpleTooltip>,
    );
  });
  const button = container.querySelector("button");
  if (!button) throw new Error("missing button");
  // jsdom treats every focus as visible, so the browser's keyboard-or-not answer is stubbed.
  const matches = HTMLElement.prototype.matches;
  jest
    .spyOn(HTMLElement.prototype, "matches")
    .mockImplementation(function (this: HTMLElement, selector: string) {
      return selector === ":focus-visible" ? focusVisible : matches.call(this, selector);
    });
  act(() => button.focus());
  return button;
}

it("opens at once for keyboard focus", () => {
  expect(focusTrigger(true).getAttribute("data-state")).toBe("instant-open");
});

it("stays closed when a menu moves focus onto its trigger", () => {
  expect(focusTrigger(false).getAttribute("data-state")).toBe("closed");
});
