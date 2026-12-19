/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";

jest.mock("@workspace/ui/components/navigation/nav-user", () => ({ NavUser: () => <span>Account</span> }));
jest.mock("@workspace/ui/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipContent: () => null,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { WorkspaceHeader } from "./workspace-header";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

const links = () =>
  Array.from(container.querySelectorAll("a"), (link) => [
    link.getAttribute("href"),
    link.getAttribute("aria-current"),
    link.textContent?.trim(),
  ]);

it("marks the open app and names unread mail while Calendar is open", () => {
  act(() => root.render(<WorkspaceHeader activeApp="calendar" unreadMail={3} />));
  expect(links()).toEqual([
    ["/mail", null, "Mail 3 unread"],
    ["/calendar", "page", "Calendar"],
  ]);
});

it("shows no unread count in Mail itself, where the mailbox title has it", () => {
  act(() => root.render(<WorkspaceHeader activeApp="mail" unreadMail={3} />));
  expect(links()).toEqual([
    ["/mail", "page", "Mail"],
    ["/calendar", null, "Calendar"],
  ]);
  expect(container.textContent).toBe("Mail Calendar ");
});

it("runs the view's one primary action", () => {
  const onClick = jest.fn();
  act(() =>
    root.render(
      <WorkspaceHeader activeApp="mail" primaryAction={{ label: "Compose", icon: null, onClick }} />,
    ),
  );
  act(() => container.querySelector<HTMLButtonElement>('[aria-label="Compose"]')?.click());
  expect(onClick).toHaveBeenCalledTimes(1);
});
