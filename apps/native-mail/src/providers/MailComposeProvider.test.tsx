/** @jest-environment jsdom */

import React, { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ComposeRequest } from "@/lib/mail/compose-request";
import { MailComposeProvider, useMailCompose } from "./MailComposeProvider";

type SheetProps = { visible: boolean; request: ComposeRequest | null; onClose: () => void; onCloseComplete: () => void; onRestore: (request: ComposeRequest) => void };
let mockSheet: SheetProps;
let mockAuthenticated = true;
const mockToast = jest.fn();
jest.mock("@/components/mail/ComposeSheet", () => ({ ComposeSheet: (props: SheetProps) => { mockSheet = props; return null; } }));
jest.mock("@workspace/native-core/providers/AuthProvider", () => ({ useAuth: () => ({ isAuthenticated: mockAuthenticated }) }));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({ useToast: () => ({ toast: mockToast }) }));
jest.mock("@/lib/mail/outgoing-message-store", () => ({}));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({ WorkspaceThemeScope: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

const failed = (subject: string): ComposeRequest => ({
  restore: { fields: { to: "peer@solace.test", cc: "", bcc: "", subject, body: "Hi", htmlBody: "" }, attachments: [], draftId: null, replyContext: null },
});

let open: (request?: ComposeRequest) => void;
function Opener() {
  const { openCompose } = useMailCompose();
  useEffect(() => { open = openCompose; });
  return null;
}

describe("messages coming back to compose", () => {
  let root: Root;
  const render = () => act(async () => root.render(<MailComposeProvider><Opener /></MailComposeProvider>));
  async function close() {
    await act(async () => mockSheet.onClose());
    await act(async () => mockSheet.onCloseComplete());
  }

  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mockAuthenticated = true;
    mockToast.mockClear();
    root = createRoot(document.createElement("div"));
    await render();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
  });

  it("reopens a failed message at once when nothing is being written", async () => {
    await act(async () => mockSheet.onRestore(failed("First")));
    expect(mockSheet).toMatchObject({ visible: true, request: failed("First") });
  });

  it("never replaces the message being written, and opens each waiting one in turn", async () => {
    // The send that fails later still holds the callback from the render it started in.
    const { onRestore } = mockSheet;
    await act(async () => open({ to: "other@solace.test" }));
    await act(async () => { onRestore(failed("First")); onRestore(failed("Second")); });
    expect(mockSheet.request).toEqual({ to: "other@solace.test" });
    expect(mockToast).toHaveBeenCalledWith("Your message opens when you close this one.", "info");
    await close();
    expect(mockSheet).toMatchObject({ visible: true, request: failed("First") });
    await close();
    expect(mockSheet).toMatchObject({ visible: true, request: failed("Second") });
    await close();
    expect(mockSheet).toMatchObject({ visible: false, request: null });
  });

  it("stays closed when a message is reopened after sign-out, also for the next account", async () => {
    const { onRestore } = mockSheet;
    mockAuthenticated = false;
    await render();
    await act(async () => onRestore(failed("First")));
    expect(mockSheet).toMatchObject({ visible: false, request: null });
    mockAuthenticated = true;
    await render();
    expect(mockSheet).toMatchObject({ visible: false, request: null });
  });

  it("opens the next session's message at once after signing out of an open one", async () => {
    await act(async () => open({}));
    mockAuthenticated = false;
    await render();
    mockAuthenticated = true;
    await render();
    await act(async () => mockSheet.onRestore(failed("Next")));
    expect(mockSheet).toMatchObject({ visible: true, request: failed("Next") });
    expect(mockToast).not.toHaveBeenCalled();
  });

  it("opens a draft a screen asks for in its first effect after sign-in", async () => {
    mockAuthenticated = false;
    await render();
    mockAuthenticated = true;
    function DraftRoute() {
      const { openCompose } = useMailCompose();
      useEffect(() => { openCompose({ mode: "draft", messageId: "draft" }); }, [openCompose]);
      return null;
    }
    await act(async () => root.render(<MailComposeProvider><DraftRoute /></MailComposeProvider>));
    expect(mockSheet).toMatchObject({ visible: true, request: { mode: "draft", messageId: "draft" } });
  });

  it("forgets waiting messages at sign-out, also for the next account", async () => {
    await act(async () => open({}));
    await act(async () => mockSheet.onRestore(failed("First")));
    mockAuthenticated = false;
    await render();
    mockAuthenticated = true;
    await render();
    await act(async () => mockSheet.onCloseComplete());
    expect(mockSheet).toMatchObject({ visible: false, request: null });
  });
});
