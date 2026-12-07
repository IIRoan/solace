/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MailConversationSheet } from "./MailConversationSheet";
import type { JmapEmailMessage } from "../../lib/mail/types";

type ItemProps = {
  testID: string;
  label: string;
  detail: string;
  checked: boolean;
  accessibilityLabel: string;
  onPress: () => void;
};

jest.mock("react-native", () => ({
  StyleSheet: { create: (styles: Record<string, unknown>) => styles },
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("@workspace/native-core/components/BottomSheet", () => ({
  BottomSheet: ({ visible, children }: { visible: boolean; children: ReactNode }) =>
    visible ? <div>{children}</div> : null,
  BottomSheetHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  BottomSheetScrollView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  BottomSheetTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}));
jest.mock("@workspace/native-core/components/BlobatarAvatar", () => ({
  BlobatarAvatar: () => null,
}));
jest.mock("@workspace/native-core/components/sheet/SheetSections", () => ({
  SheetGroup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SheetItem: ({ testID, label, detail, checked, accessibilityLabel, onPress }: ItemProps) => (
    <button type="button" data-testid={testID} aria-label={accessibilityLabel} aria-pressed={checked} onClick={onPress}>
      {label} {detail}
    </button>
  ),
}));
jest.mock("@workspace/native-core/hooks/use-user-time-format", () => ({
  useUserTimeFormat: () => "24h",
}));
jest.mock("@workspace/native-core/hooks/use-user-timezone", () => ({
  useUserTimezone: () => "UTC",
}));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({
  useTheme: () => ({ theme: { spacing: { "2": 8, "4": 16, "6": 24 }, borderRadius: { md: 6 } } }),
}));

const conversation: JmapEmailMessage[] = ["peer-first", "own-reply", "peer-last"].map((id, index) => ({
  id,
  threadId: "conversation",
  receivedAt: `2026-11-07T10:0${index}:00Z`,
  from: [{ email: index === 1 ? "self@example.com" : "peer@example.com", name: index === 1 ? "Self" : "Peer" }],
  keywords: { $seen: id !== "peer-first" },
}));

const previews: Record<string, string> = {
  "peer-first": "Peer opening note",
  "own-reply": "Own reply",
  "peer-last": "Peer final note",
};

describe("native mail conversation drawer", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function renderSheet(onDismiss: () => void, onSelectMessage: (id: string) => void) {
    act(() =>
      root.render(
        <MailConversationSheet
          visible
          onDismiss={onDismiss}
          messages={conversation}
          activeMessageId="peer-last"
          accountEmail="SELF@example.com"
          previews={previews}
          onSelectMessage={onSelectMessage}
        />,
      ),
    );
  }

  it("lists every message oldest first, names your own as You and marks the open one", () => {
    renderSheet(jest.fn(), jest.fn());
    const rows = Array.from(container.querySelectorAll("button"));
    expect(rows.map((row) => row.dataset.testid)).toEqual([
      "mail-thread-message-0",
      "mail-thread-message-1",
      "mail-thread-message-2",
    ]);
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
      "Open message from Peer, unread",
      "Open message from You",
      "Open message from Peer",
    ]);
    expect(rows.map((row) => row.getAttribute("aria-pressed"))).toEqual(["false", "false", "true"]);
    expect(container.textContent).toContain("3 messages");
    expect(rows[0]?.textContent).toContain("Peer opening note");
  });

  it("opens another message and closes, but only closes for the open one", () => {
    const onDismiss = jest.fn();
    const onSelectMessage = jest.fn();
    renderSheet(onDismiss, onSelectMessage);

    act(() => container.querySelector<HTMLButtonElement>('[data-testid="mail-thread-message-0"]')?.click());
    expect(onSelectMessage).toHaveBeenCalledWith("peer-first");
    expect(onDismiss).toHaveBeenCalledTimes(1);

    act(() => container.querySelector<HTMLButtonElement>('[data-testid="mail-thread-message-2"]')?.click());
    expect(onSelectMessage).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(2);
  });
});
