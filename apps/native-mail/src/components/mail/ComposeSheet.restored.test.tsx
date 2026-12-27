/** @jest-environment jsdom */

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Alert } from "react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComposeFormAction } from "@/lib/mail/compose-form";
import type { ComposeRequest } from "@/lib/mail/compose-request";
import { discardOutgoingMessage, noteOutgoingEdit } from "@/lib/mail/outgoing-message-store";
import type { JmapEmailMessage } from "@/lib/mail/types";
import { ComposeSheet } from "./ComposeSheet";

let mockDraft: JmapEmailMessage | null = null;
let mockDispatch: (action: ComposeFormAction) => void;
let mockClose: () => void;
const mockSaveDraft = jest.fn();
const mockRuntime = { client: { saveDraft: mockSaveDraft }, session: { username: "self@solace.test" }, identities: [], mailboxes: [{ id: "drafts", role: "drafts" }], mailServerPolicy: { limits: {} } };

jest.mock("react-native", () => ({ ActivityIndicator: () => null, Alert: { alert: jest.fn() }, BackHandler: { addEventListener: () => ({ remove: () => undefined }) }, Text: () => null, TextInput: () => null, View: ({ children }: { children?: React.ReactNode }) => <>{children}</>, StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 } }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, left: 0, right: 0, bottom: 0 }) }));
jest.mock("@workspace/native-core/components/BottomSheet", () => ({ BottomSheet: ({ children }: { children: React.ReactNode }) => <>{children}</>, BottomSheetHeader: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({ useTheme: () => ({ theme: jest.requireActual<typeof import("@workspace/design-tokens")>("@workspace/design-tokens").nativeMailLightTheme }) }));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({ useToast: () => ({ toast: jest.fn() }) }));
jest.mock("@workspace/native-core/components/mail/mail-ui", () => ({ useMailSkin: () => ({ body: { fontSize: 14 }, meta: {}, borderTertiary: "synthetic", textTertiary: "synthetic" }) }));
jest.mock("@workspace/native-core/hooks/use-keyboard", () => ({ useKeyboard: () => ({ open: false, height: { get: () => 0, set: () => undefined }, settledInset: 0 }) }));
jest.mock("@workspace/native-core/hooks/use-user-timezone", () => ({ useUserTimezone: () => "Europe/Amsterdam" }));
jest.mock("@workspace/native-core/hooks/use-user-time-format", () => ({ useUserTimeFormat: () => "24h" }));
jest.mock("@/lib/mail/use-mail", () => ({ useMailAccount: () => ({ data: { provisioned: true } }), useMailRuntime: () => ({ data: mockRuntime, isLoading: false }), useComposeSourceMessage: () => mockDraft, useMailMutations: () => ({ moveToTrash: { mutate: jest.fn() } }) }));
jest.mock("@/lib/mail/mail-crypto", () => ({}));
jest.mock("@/lib/mail/outgoing-message-crypto", () => ({ createMailSealer: async () => ({ selfPublicKeyArmored: "self-key", isCurrent: () => true, encrypt: async () => ({ armoredMessage: "sealed" }), upload: async () => ({ blobId: "sealed-draft", size: 6 }) }) }));
jest.mock("@/lib/mail/outgoing-message-store", () => ({ discardOutgoingMessage: jest.fn(), noteOutgoingEdit: jest.fn(async () => true) }));
jest.mock("@/hooks/use-mail-settings", () => ({ useMailComposeSettings: () => ({ settings: { ...jest.requireActual<typeof import("@workspace/calendar-core")>("@workspace/calendar-core").DEFAULT_MAIL_COMPOSE_SETTINGS, plainTextMode: true }, isLoaded: true }) }));
jest.mock("@/hooks/use-compose-identity", () => ({ useComposeIdentity: () => ({ identities: [], selectedIdentity: null, selectedIdentityId: "self", changed: false, composeContext: {}, pickerOpen: false, setPickerOpen: jest.fn(), pick: jest.fn() }) }));
jest.mock("@/hooks/use-compose-schedule", () => ({ useComposeSchedule: () => ({ sendAt: null, label: null, open: jest.fn(), clear: jest.fn(), sheet: { key: 0, visible: false, onSchedule: jest.fn(), onDismiss: jest.fn() } }) }));
jest.mock("@/hooks/use-compose-send", () => ({ useComposeSend: () => ({ send: jest.fn(), sending: false, canSend: true }) }));
jest.mock("@/hooks/use-forwarded-files", () => ({ useForwardedFiles: () => undefined }));
jest.mock("@/hooks/use-compose-quoted-images", () => ({ useComposeQuotedImages: () => ({ finalize: jest.fn() }) }));
jest.mock("@/lib/mail/compose-pickers", () => ({}));
jest.mock("./ComposeFields", () => ({ ComposeFields: ({ dispatch }: { dispatch: typeof mockDispatch }) => { mockDispatch = dispatch; return null; } }));
jest.mock("./ComposeBodyEditor", () => ({ RICH_COMPOSE_AVAILABLE: false, ComposeBodyEditor: () => null }));
jest.mock("./ComposeHeader", () => ({ ComposeHeader: ({ onClose }: { onClose: () => void }) => { mockClose = onClose; return null; } }));
jest.mock("./ComposeFormatBar", () => ({ ComposeFormatBar: () => null }));
jest.mock("./ComposeFormatDock", () => ({ ComposeFormatDock: () => null }));
jest.mock("./ComposeIdentitySheet", () => ({ ComposeIdentitySheet: () => null }));
jest.mock("./ComposeScheduleSheet", () => ({ ComposeScheduleSheet: () => null }));
jest.mock("./ComposeTemplatesSheet", () => ({ ComposeTemplatesSheet: () => null }));
jest.mock("./ComposeLinkSheet", () => ({ ComposeLinkSheet: () => null }));
jest.mock("./ComposeSignatureSheet", () => ({ ComposeSignatureSheet: () => null }));

const SCOPE = `compose:${"d".repeat(32)}`;
const file = { id: "report", name: "report.pdf", type: "application/pdf", size: 1, bytes: new Uint8Array([1]) };
const draft: JmapEmailMessage = { id: "draft-newest", subject: "Plans", to: [{ email: "peer@solace.test" }], textBody: [{ partId: "1" }], bodyValues: { "1": { value: "The newest text" } } };
/** Only its draft has the last text; the device kept an older one, and the files. */
const request: ComposeRequest = {
  mode: "draft",
  messageId: draft.id,
  restore: { fields: null, attachments: [file], draftId: draft.id, draftSaved: true, replyContext: null, identityId: null, sendScope: SCOPE },
};

describe("a message whose newest text only its draft has", () => {
  let root: Root;
  const queryClient = new QueryClient();
  const show = () => act(async () => root.render(
    <QueryClientProvider client={queryClient}><ComposeSheet visible request={request} presentKey={1} onClose={() => {}} onCloseComplete={() => {}} onRestore={() => {}} /></QueryClientProvider>,
  ));
  const dispatch = (action: ComposeFormAction) => act(async () => mockDispatch(action));

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockDraft = null;
    root = createRoot(document.createElement("div"));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    jest.useRealTimers();
  });

  it("asks before closing it deletes the only copies of its files, also while the draft still loads", async () => {
    await show();
    await act(async () => mockClose());
    expect(jest.mocked(Alert.alert).mock.calls).toEqual([["Draft", "Attachments aren't saved with drafts.", expect.any(Array)]]);
    expect(discardOutgoingMessage).not.toHaveBeenCalled();
  });

  it("counts as saved until the user edits it, and stores nothing before that", async () => {
    mockDraft = draft;
    await show();
    await act(async () => jest.advanceTimersByTimeAsync(5_000));
    expect(noteOutgoingEdit).not.toHaveBeenCalled();
    expect(mockSaveDraft).not.toHaveBeenCalled();
    await dispatch({ type: "detach", id: file.id });
    const kept = { fields: { to: "peer@solace.test", cc: "", bcc: "", subject: "Plans", body: "The newest text", htmlBody: "" }, identityId: "self", attachments: [] };
    expect(noteOutgoingEdit).toHaveBeenLastCalledWith(SCOPE, { ...kept, draft: { draftId: draft.id, saved: true } });
    await dispatch({ type: "edit", field: "subject", value: "New plans" });
    await dispatch({ type: "attach", attachment: file });
    expect(noteOutgoingEdit).toHaveBeenLastCalledWith(SCOPE, { ...kept, fields: { ...kept.fields, subject: "New plans" }, attachments: [file], draft: { draftId: draft.id, saved: false } });
  });

  it("never stores a message without its text when it is changed while the draft still loads", async () => {
    await show();
    await dispatch({ type: "detach", id: file.id });
    await dispatch({ type: "edit", field: "to", value: "other@solace.test" });
    await act(async () => jest.advanceTimersByTimeAsync(5_000));
    await act(async () => mockClose());
    const [, , options] = jest.mocked(Alert.alert).mock.calls[0] ?? [];
    await act(async () => options?.find(({ text }) => text === "Save Draft")?.onPress?.());
    expect(noteOutgoingEdit).not.toHaveBeenCalled();
    expect(mockSaveDraft).not.toHaveBeenCalled();
    expect(discardOutgoingMessage).not.toHaveBeenCalled();
    mockDraft = draft;
    await show();
    expect(jest.mocked(noteOutgoingEdit).mock.calls).toEqual([
      [SCOPE, expect.objectContaining({ fields: expect.objectContaining({ body: "The newest text" }), attachments: [], draft: { draftId: draft.id, saved: true } })],
    ]);
  });
});
