/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";
import type { JmapEmailMessage } from "@/lib/mail/types";

jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));
jest.mock("@/components/mail/mail-avatar", () => ({ SenderAvatar: () => null }));

import { ComposeFromPicker } from "@/components/mail/compose-from-picker";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const alex = { id: "a", email: "alex@solace.test", name: "Alex" };
let container: HTMLDivElement;
let root: Root;
const onChange = jest.fn();

beforeEach(() => {
  onChange.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function open(message: JmapEmailMessage | null = null, selected = alex) {
  act(() =>
    root.render(
      <ComposeFromPicker
        id="from"
        identities={[alex]}
        message={message}
        selected={selected}
        fallbackEmail="alex@solace.test"
        disabled={false}
        signatureNameFor={() => null}
        onChange={onChange}
      />,
    ),
  );
  act(() => container.querySelector<HTMLButtonElement>("#from")?.click());
}

function use(tag: string) {
  const input = document.querySelector("input");
  if (!input) throw new Error("No plus address field");
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, tag);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
}

it("offers the plus address a message was sent to, and nobody else's", () => {
  open({ id: "m", to: [{ email: "alex+shop@solace.test" }, { email: "mira+shop@solace.test" }] });
  const offered = Array.from(document.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"));
  expect(offered.map((option) => option.textContent)).toEqual(["Alexalex@solace.test", "Alexalex+shop@solace.test"]);
  act(() => offered[1]?.click());
  expect(onChange).toHaveBeenCalledWith("a+shop");
});

it("keeps a chosen plus address in sight on a phone, where only one of name and address fits", () => {
  const phoneText = () => Array.from(container.querySelectorAll("#from span")).filter((part) => !part.className.split(" ").includes("hidden")).map((part) => part.textContent);
  open(null, { ...alex, id: "a+shop", email: "alex+shop@solace.test" });
  expect(phoneText()).toEqual(["alex+shop@solace.test"]);
  open();
  expect(phoneText()).toEqual(["Alex"]);
});

it("sends from a typed plus address and explains one that can't be used", () => {
  open();
  use("two words");
  expect(onChange).not.toHaveBeenCalled();
  const input = document.querySelector("input");
  const help = document.getElementById(input?.getAttribute("aria-describedby") ?? "");
  expect(help?.getAttribute("role")).toBe("alert");
  expect(help?.textContent).toBe("Use letters and numbers, with dots, dashes or underscores between them.");
  use(" Orders ");
  expect(onChange).toHaveBeenCalledWith("a+orders");
  expect(document.querySelector("input")).toBeNull();
});
