/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";
import { EventConfirmDialog } from "@/components/event-editor/event-confirm-dialog";
import { getEventDeleteConfirmCopy } from "@workspace/calendar-core";

jest.mock("lucide-react", () => ({
  XIcon: () => null,
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const classesOf = (selector: string) =>
  document.querySelector(selector)?.className.split(" ") ?? [];

it("insets the title, description and buttons from the dialog edges", async () => {
  await act(async () =>
    root.render(
      <EventConfirmDialog
        {...getEventDeleteConfirmCopy({
          id: "event-1",
          title: "Planning",
          start: new Date(),
          userId: "user-1",
        })}
        onConfirm={jest.fn()}
        onOpenChange={jest.fn()}
        open
      />,
    ),
  );

  const content = document.querySelector("[data-slot='dialog-content']");
  const header = document.querySelector("[data-slot='dialog-header']");
  const footer = document.querySelector("[data-slot='dialog-footer']");

  expect(header?.parentElement).toBe(content);
  expect(footer?.parentElement).toBe(content);
  expect(header?.textContent).toContain("Delete “Planning”?");
  expect(header?.textContent).toContain("It moves to Trash for 30 days.");
  expect(footer?.textContent).toContain("Delete event");
  expect(classesOf("[data-slot='dialog-header']")).toEqual(
    expect.arrayContaining(["px-5", "pt-5", "pb-3"]),
  );
  expect(classesOf("[data-slot='dialog-footer']")).toEqual(
    expect.arrayContaining(["px-5", "py-4"]),
  );
});
