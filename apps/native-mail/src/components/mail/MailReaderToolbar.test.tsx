/** @jest-environment jsdom */

import React, { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { MailMessageActions } from "@/hooks/use-mail-message-actions";
import { MailReaderToolbar } from "./MailReaderToolbar";

jest.mock("react-native", () => ({
  Pressable: ({ children, onPress, disabled, accessibilityLabel }: { children?: ReactNode; onPress?: () => void; disabled?: boolean; accessibilityLabel?: string }) => (
    <button type="button" aria-label={accessibilityLabel} disabled={disabled} onClick={onPress}>{children}</button>
  ),
  StyleSheet: { create: (styles: object) => styles },
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
jest.mock("@expo/vector-icons", () => ({ Feather: () => null, FontAwesome: () => null }));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({
  useTheme: () => ({ theme: jest.requireActual<typeof import("@workspace/design-tokens")>("@workspace/design-tokens").nativeMailLightTheme }),
}));
jest.mock("@workspace/native-core/components/mail/mail-ui", () => ({
  MAIL_LAYOUT: { hitSize: 44, bottomBarHeight: 60, bottomBarMargin: 12, bottomBarPaddingTop: 8 },
  useMailPalette: () => ({}),
  useMailSkin: () => ({}),
}));
jest.mock("./mail-bottom-action-bar-layout", () => ({ mailBarBottomPadding: () => 0 }));

it.each([
  { role: "inbox", canArchive: true, label: "Archive", handler: "handleArchive" },
  { role: "archive", canArchive: false, label: "Move to inbox", handler: "handleRestoreToInbox" },
  { role: "trash", canArchive: false, label: "Restore to inbox", handler: "handleRestoreToInbox" },
  { role: "junk", canArchive: false, label: "Not spam", handler: "handleRestoreToInbox" },
] as const)("files mail from $role with $label in the bar", async ({ role, canArchive, label, handler }) => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const run = jest.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  const actions: Partial<MailMessageActions> = {
    canArchive,
    currentMailboxRole: role,
    inboxMailboxId: "inbox",
    isActionBusy: false,
    moveTargets: [],
    [handler]: run,
  };
  await act(async () =>
    root.render(<MailReaderToolbar bottomInset={0} actions={actions as MailMessageActions} replyTo={null} />),
  );
  const labels = [...container.querySelectorAll("button")].map((button) => button.getAttribute("aria-label"));
  expect(labels).toEqual(["Reply", label, "Star", "Move", role === "trash" ? "Delete" : "Trash", "More"]);
  await act(async () => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)?.click());
  expect(run).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});
