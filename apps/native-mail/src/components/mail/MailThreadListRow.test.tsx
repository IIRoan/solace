/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { MailConversation } from "@/lib/mail/conversation-thread";
import type { JmapEmailMessage } from "@/lib/mail/types";
import { MailThreadListRow, type MailThreadRowHandlers } from "./MailThreadListRow";

type RowProps = {
  children?: ReactNode | ((state: { pressed: boolean }) => ReactNode);
  accessibilityLabel?: string;
  accessibilityActions?: { name: string; label: string }[];
  accessibilityState?: { expanded?: boolean };
  onAccessibilityAction?: (event: { nativeEvent: { actionName: string } }) => void;
};

const mockPressables: RowProps[] = [];
jest.mock("react-native", () => {
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Pressable: (props: RowProps) => {
      mockPressables.push(props);
      return <div role="button" aria-label={props.accessibilityLabel}>{typeof props.children === "function" ? null : props.children}</div>;
    },
    StyleSheet: { create: (styles: object) => styles, absoluteFill: {}, hairlineWidth: 1 },
    Text: Box,
    View: Box,
  };
});
jest.mock("react-native-reanimated", () => ({
  __esModule: true,
  default: { View: ({ children }: { children?: ReactNode }) => <div>{children}</div> },
  Easing: { bezier: () => () => 0 },
  Extrapolation: { CLAMP: "clamp" },
  interpolate: () => 0,
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: unknown) => ({ value, get: () => value, set: () => undefined }),
  withSpring: (value: unknown) => value,
  withTiming: (value: unknown) => value,
}));
jest.mock("react-native-gesture-handler", () => {
  const chain = new Proxy({}, { get: () => () => chain });
  return {
    Gesture: { Pan: () => chain },
    GestureDetector: ({ children }: { children: ReactNode }) => <>{children}</>,
  };
});
jest.mock("react-native-worklets", () => ({ scheduleOnRN: jest.fn() }));
jest.mock("expo-haptics", () => ({ impactAsync: jest.fn(async () => undefined), ImpactFeedbackStyle: {} }));
jest.mock("@expo/vector-icons", () => ({ Feather: () => null, FontAwesome: () => null }));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({
  useTheme: () => ({ theme: jest.requireActual<typeof import("@workspace/design-tokens")>("@workspace/design-tokens").nativeMailLightTheme }),
}));
jest.mock("@workspace/native-core/components/mail/mail-ui", () => ({
  MAIL_ICON: { rowMeta: 14 },
  MAIL_LAYOUT: { hitSize: 44, rowAvatarSize: 44, unreadDotSize: 8 },
  mailSpacing: () => ({ rowV: 8, tight: 4, rowGap: 8, chipGap: 6 }),
  useMailSkin: () => ({ meta: {} }),
}));
jest.mock("@workspace/native-core/components/IdentityAvatar", () => ({ IdentityAvatar: () => null }));
jest.mock("./MailIdentityBadge", () => ({ MailIdentityBadge: () => null }));
jest.mock("@/lib/mail/use-labels", () => ({ getAllMessageLabels: () => [] }));

const latest: JmapEmailMessage = {
  id: "b",
  threadId: "t",
  subject: "Plans",
  from: [{ name: "Sam Doe", email: "sam@example.com" }],
  receivedAt: "2026-03-28T15:00:00Z",
  keywords: { $flagged: true },
};

const earlier: JmapEmailMessage = { ...latest, id: "a", from: [{ name: "Ann Lee", email: "ann@example.com" }], keywords: { $seen: true } };

async function renderRow(handlers: Partial<MailThreadRowHandlers>, messages = [latest]) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mockPressables.length = 0;
  const container = document.createElement("div");
  const root = createRoot(container);
  const row = { id: "t", latestMessage: latest, messages } as MailConversation;
  await act(async () =>
    root.render(
      <MailThreadListRow
        row={row}
        selectableIds={["b"]}
        unreadCount={1}
        hasAttachments
        selected={false}
        selectionActive={false}
        showRecipient={false}
        labels={[]}
        identities={[]}
        timeFormat="24h"
        timezone="UTC"
        density="compact"
        showLabelChips
        threadExpandable
        swipeRight="archive"
        swipeLeft="none"
        handlers={{
          onOpen: jest.fn(),
          onToggleSelect: jest.fn(),
          onToggleRead: jest.fn(),
          onToggleStar: jest.fn(),
          onMove: jest.fn(),
          onTrash: jest.fn(),
          onArchive: jest.fn(),
          ...handlers,
        }}
      />,
    ),
  );
  return { root, container, focused: mockPressables.find((props) => props.accessibilityActions) };
}

describe("mail list row for screen readers", () => {
  it("speaks the row's state and offers the swipes and selecting on the element that takes focus", async () => {
    const onArchive = jest.fn();
    const onToggleSelect = jest.fn();
    const { root, focused } = await renderRow({ onArchive, onToggleSelect });
    expect(focused?.accessibilityLabel).toMatch(/^Unread, Starred, Sam Doe: Plans, has attachments, .+$/);
    expect(focused?.accessibilityActions).toEqual([
      { name: "archive", label: "Archive" },
      { name: "read", label: "Mark as read" },
      { name: "trash", label: "Move to trash" },
      { name: "select", label: "Select" },
    ]);
    await act(async () => {
      focused?.onAccessibilityAction?.({ nativeEvent: { actionName: "archive" } });
      focused?.onAccessibilityAction?.({ nativeEvent: { actionName: "select" } });
    });
    expect(onArchive).toHaveBeenCalledWith(["b"]);
    expect(onToggleSelect).toHaveBeenCalledWith(latest, ["b"]);
    await act(async () => root.unmount());
  });

  it("opens and closes a conversation from an action, with its messages outside the row that would hide them", async () => {
    const { root, container } = await renderRow({}, [latest, earlier]);
    const row = () => mockPressables.filter((props) => props.accessibilityActions).at(-1);
    const toggle = () => act(async () => row()?.onAccessibilityAction?.({ nativeEvent: { actionName: "conversation" } }));
    const label = () => row()?.accessibilityActions?.find(({ name }) => name === "conversation")?.label;
    const shown = () => container.querySelector("[aria-label^='Ann Lee, ']");
    expect([label(), row()?.accessibilityState?.expanded, shown()]).toEqual(["Show 2 messages", false, null]);
    await toggle();
    expect([label(), row()?.accessibilityState?.expanded]).toEqual(["Collapse conversation", true]);
    expect(shown()?.parentElement?.closest("[role=button]")).toBeNull();
    await toggle();
    expect([label(), shown()]).toEqual(["Show 2 messages", null]);
    await act(async () => root.unmount());
  });
});
