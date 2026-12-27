/** @jest-environment jsdom */

import React, { act } from "react";
import { expect, it, jest } from "@jest/globals";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";
import { Toaster } from "./sonner";

jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));
jest.mock("next-themes", () => ({ useTheme: () => ({ theme: "dark" }) }));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

it("keeps our colours and font where sonner's own unlayered rules would win", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  await act(async () => root.render(<Toaster />));
  await act(async () => {
    toast("Your account is deleted.", { closeButton: true, duration: Infinity });
    // Sonner shows a toast from a zero-delay timer, so this one fires right after it.
    await new Promise((resolve) => setTimeout(resolve));
  });
  expect(document.querySelector("[data-sonner-toaster]")?.className).toContain("font-sans!");
  expect(document.querySelector("[data-close-button]")?.className.split(" ")).toEqual(
    expect.arrayContaining(["bg-transparent!", "text-muted-foreground!", "hover:text-foreground!"]),
  );
  expect(document.querySelector("[data-sonner-toast]")?.className).toContain("data-[expanded=false]:data-[front=false]:*:opacity-0");
  await act(async () => root.unmount());
  container.remove();
});
