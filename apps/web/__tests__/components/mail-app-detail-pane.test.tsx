/** @jest-environment jsdom */

import React, { act } from "react";
import { expect, it, jest } from "@jest/globals";
import { createRoot } from "react-dom/client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type UpdateLabel = (
  id: string,
  updates: { name: string; color: string },
) => Promise<void> | void;
const mockReader: { onUpdateLabel?: UpdateLabel } = {};

jest.mock("next/dynamic", () => ({
  __esModule: true,
  default: () => () => null,
}));
jest.mock("@workspace/ui/components/calendar", () => ({
  resolveEventColorValue: () => "",
}));
jest.mock("@workspace/ui/solace", () => ({
  Typography: () => null,
  TypographySize: {},
  TypographyWeight: {},
}));
jest.mock("@/hooks/use-next-event", () => ({ useNextEvent: () => null }));
jest.mock("@/components/mail/message-reader", () => ({
  MessageReader: ({ onUpdateLabel }: { onUpdateLabel?: UpdateLabel }) => {
    mockReader.onUpdateLabel = onUpdateLabel;
    return null;
  },
}));
jest.mock("@/components/mail/mail-app/mail-reader-layer", () => ({
  MailReaderLayer: ({ children }: { children: React.ReactNode }) => children,
  useMailReaderDrawer: (key: string | null) => ({
    layers: [{ key, slideIn: false, leaving: false }],
    loaded: true,
    showEmpty: false,
  }),
}));

import { MailAppDetailPane } from "@/components/mail/mail-app/mail-app-detail-pane";
import type { MailAppContentController } from "@/components/mail/use-mail-app-content-controller";

it("tells the open mail's label form when a label could not be saved", async () => {
  const controller = {
    activeMailbox: {
      messages: [],
      mailboxes: [],
      selectedMailboxId: "inbox",
      pickerIdentities: [],
    },
    selectedMessage: { id: "mail-1", threadId: "thread-1" },
    labels: [],
    composeMailPolicy: { limits: null },
    handleUpdateLabel: jest
      .fn<() => Promise<void>>()
      .mockRejectedValue(new Error("offline")),
  };
  const root = createRoot(document.createElement("div"));
  // The pane reads only these fields while a mail is open and no compose form is.
  act(() =>
    root.render(
      <MailAppDetailPane
        controller={controller as unknown as MailAppContentController}
      />,
    ),
  );

  await expect(
    mockReader.onUpdateLabel?.("label-1", { name: "Work", color: "#3b82f6" }),
  ).rejects.toThrow("offline");
  act(() => root.unmount());
});
