/** @jest-environment jsdom */

import React, { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { MailSelectionProvider, useMailSelection, type MailSelectionContextValue } from "./MailSelectionProvider";

let mockUserId = "user-1";
jest.mock("@workspace/native-core/providers/AuthProvider", () => ({ useAuth: () => ({ user: { id: mockUserId } }) }));

let selection: MailSelectionContextValue;
function Reader() {
  const value = useMailSelection();
  useEffect(() => { selection = value; });
  return null;
}

it("forgets the open folder when another account signs in", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement("div"));
  const render = () => act(async () => root.render(<MailSelectionProvider><Reader /></MailSelectionProvider>));
  await render();
  await act(async () => {
    selection.setSelectedMailboxId("d");
    selection.setReaderOrder(["mail-1"]);
  });
  await render();
  expect(selection).toMatchObject({ selectedMailboxId: "d", readerOrder: ["mail-1"] });
  mockUserId = "user-2";
  await render();
  expect(selection).toMatchObject({ selectedMailboxId: null, readerOrder: [] });
  await act(async () => root.unmount());
});
