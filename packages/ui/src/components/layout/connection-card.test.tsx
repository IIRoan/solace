/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";

import type { ConnectionStatus } from "@workspace/calendar-core";

import { ConnectionCard } from "./connection-card";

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

const render = (status: ConnectionStatus | null) => act(() => root.render(<ConnectionCard status={status} />));
const button = (name: string) =>
  [...container.querySelectorAll("button")].find((element) => element.textContent === name);

it("renders nothing while every server answers", () => {
  render(null);
  expect(container.innerHTML).toBe("");
});

it("counts down to the next check, retries on request and shows what is affected when opened", () => {
  const retryNow = jest.fn();
  render({ kind: "down", label: "Can't reach Solace", description: "Mail sent to you isn't lost.", retryText: "Retrying in 6s", checking: false, retryNow });
  expect(container.querySelector('[role="status"]')?.textContent).toBe("Can't reach Solace");
  expect(container.textContent).toContain("Retrying in 6s");
  expect(container.textContent).not.toContain("isn't lost");

  const title = button("Can't reach Solace");
  act(() => title?.click());
  expect(title?.getAttribute("aria-expanded")).toBe("true");
  expect(container.textContent).toContain("Mail sent to you isn't lost.");

  act(() => button("Try now")?.click());
  expect(retryNow).toHaveBeenCalledTimes(1);
});

it("disables Try now while a check runs and drops it once the server answers", () => {
  render({ kind: "down", label: "Can't reach Solace", description: "x", retryText: "Checking…", checking: true, retryNow: () => {} });
  expect(button("Try now")?.disabled).toBe(true);
  render({ kind: "recovered", label: "Back online", description: "Solace answers again." });
  expect(button("Try now")).toBeUndefined();
  expect(container.textContent).toContain("Back online");
});
