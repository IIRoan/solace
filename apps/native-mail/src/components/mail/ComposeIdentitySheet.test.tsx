/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ComposeIdentitySheet } from "./ComposeIdentitySheet";

let mockType: (text: string) => void = () => {};
jest.mock("@workspace/native-core/components/BottomSheet", () => {
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return { BottomSheet: Box, BottomSheetHeader: Box, BottomSheetTitle: Box };
});
jest.mock("@workspace/native-core/components/sheet/SheetSections", () => {
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  const Button = ({ label, onPress }: { label: string; onPress: () => void }) => <button type="button" onClick={onPress}>{label}</button>;
  return {
    SheetGroup: Box,
    SheetScroll: Box,
    SheetSection: ({ footer, children }: { footer?: string; children?: ReactNode }) => <div>{children}<small>{footer}</small></div>,
    SheetItem: Button,
    SheetButton: Button,
    SheetMessage: ({ text }: { text: string }) => <p>{text}</p>,
    SheetTextField: ({ onChangeText }: { onChangeText: (text: string) => void }) => { mockType = onChangeText; return null; },
  };
});

const onSelect = jest.fn();
let root: Root;
let container: HTMLDivElement;
const press = (label: string) =>
  act(() => Array.from(container.querySelectorAll("button")).find((button) => button.textContent === label)?.click());

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  onSelect.mockClear();
  container = document.createElement("div");
  root = createRoot(container);
  act(() =>
    root.render(
      <ComposeIdentitySheet
        visible
        identities={[{ id: "a", email: "alex@solace.test", name: "Alex" }]}
        message={{ id: "m", to: [{ email: "alex+shop@solace.test" }, { email: "mira+shop@solace.test" }] }}
        selectedIdentityId="a"
        onSelect={onSelect}
        onDismiss={() => {}}
      />,
    ),
  );
});
afterEach(() => act(() => root.unmount()));

it("offers the plus address a message was sent to, and nobody else's", () => {
  expect(Array.from(container.querySelectorAll("button"), (button) => button.textContent)).toEqual(["alex@solace.test", "alex+shop@solace.test", "Use"]);
  press("alex+shop@solace.test");
  expect(onSelect).toHaveBeenCalledWith("a+shop");
});

it("sends from a typed plus address and explains one that can't be used", () => {
  act(() => mockType("two words"));
  press("Use");
  expect(onSelect).not.toHaveBeenCalled();
  expect(container.querySelector("p")?.textContent).toBe("Use letters and numbers, with dots, dashes or underscores between them.");
  act(() => mockType("Orders"));
  expect(container.querySelector("small")?.textContent).toContain("alex+orders@solace.test");
  press("Use");
  expect(onSelect).toHaveBeenCalledWith("a+orders");
});
