/** @jest-environment jsdom */

import React, { act } from "react";
import { expect, it } from "@jest/globals";
import { createRoot } from "react-dom/client";
import { Checkbox } from "./checkbox";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

it("keeps its 16px box on phones, where every button is at least 44px, and grows only its hit area", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<Checkbox aria-label="Saved" />));
  expect(container.querySelector("[role='checkbox']")?.className.split(" ")).toEqual(
    expect.arrayContaining(["size-4", "min-h-0", "min-w-0", "max-md:after:-inset-3.5"]),
  );
  act(() => root.unmount());
});
