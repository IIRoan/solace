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
) => Promise<void>;
const mockPalette: { onUpdateLabel?: UpdateLabel } = {};

jest.mock("next/dynamic", () => ({
  __esModule: true,
  default: () => (props: { onUpdateLabel?: UpdateLabel }) => {
    if (props.onUpdateLabel) mockPalette.onUpdateLabel = props.onUpdateLabel;
    return null;
  },
}));
jest.mock("@/components/command-palette/private-search-index-prompt", () => ({
  PrivateSearchIndexPrompt: () => null,
}));
jest.mock("@/components/mail/attachment-preview-dialog", () => ({
  AttachmentPreviewDialog: () => null,
}));
jest.mock("@workspace/ui/components/ui", () => ({
  PageLoadingOverlay: () => null,
}));
jest.mock("@workspace/ui/components/ui/dialog", () => ({
  Dialog: () => null,
  ConfirmationDialogContent: () => null,
}));

import { MailAppOverlays } from "@/components/mail/mail-app/mail-app-overlays";
import type { MailAppContentController } from "@/components/mail/use-mail-app-content-controller";

it("tells the label form when a label could not be saved", async () => {
  const handleUpdateLabel = jest
    .fn<UpdateLabel>()
    .mockRejectedValue(new Error("offline"));
  const controller: Partial<MailAppContentController> = {
    activeMailbox: null,
    labels: [],
    handleUpdateLabel,
  };
  const root = createRoot(document.createElement("div"));
  // The overlays read only these fields while no mailbox is open.
  act(() =>
    root.render(
      <MailAppOverlays controller={controller as MailAppContentController} />,
    ),
  );

  await expect(
    mockPalette.onUpdateLabel?.("label-1", { name: "Work", color: "#3b82f6" }),
  ).rejects.toThrow("offline");
  act(() => root.unmount());
});
