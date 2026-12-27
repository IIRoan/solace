/** @jest-environment jsdom */

import React, { act, useEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Alert } from "react-native";
import { clearMailSendAttempts, getMailSendAttemptStore } from "@workspace/calendar-core";
import type { BottomSheetHandle } from "@workspace/native-core/components/BottomSheet";
import { createForwardedAttachment, createPendingComposeAttachment, type PendingComposeAttachment } from "@/lib/mail/compose-attachments";
import { INITIAL_COMPOSE_FORM } from "@/lib/mail/compose-form";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import type { MailRemovalInput } from "@/lib/mail/use-mail";
import { useComposeLeave } from "./use-compose-leave";

let mockHardwareBack: () => boolean;
const mockToast = jest.fn();
const mockTrash = jest.fn<void, [MailRemovalInput]>();
jest.mock("react-native", () => ({
  Alert: { alert: jest.fn() },
  BackHandler: { addEventListener: (_name: string, handler: () => boolean) => { mockHardwareBack = handler; return { remove: () => undefined }; } },
}));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({ useToast: () => ({ toast: mockToast }) }));
jest.mock("@/lib/mail/use-mail", () => ({ useMailMutations: () => ({ moveToTrash: { mutate: mockTrash } }) }));
jest.mock("./use-compose-draft-autosave", () => ({ hasDraftContent: () => true }));

const snapTo = jest.fn();
const onClose = jest.fn();
const stopDraftSave = jest.fn(async (): Promise<string | null> => null);
const saveDraft = jest.fn(async () => ({ status: "saved" as const, draftId: "draft" }));
let leave: ReturnType<typeof useComposeLeave>;

function Compose({ hasUserContent, attachments = [] }: { hasUserContent: boolean; attachments?: PendingComposeAttachment[] }) {
  const sheetRef = useRef<BottomSheetHandle | null>({ snapTo, dismiss: () => undefined });
  const exits = useComposeLeave({
    sendScope: "compose:one",
    runtime: {} as MailRuntime, // Only the mocked mutations use it.
    mode: undefined,
    form: { ...INITIAL_COMPOSE_FORM, to: "peer@solace.test", body: "Hi", attachments },
    hasUserContent,
    saveDraft,
    stopDraftSave,
    sheetRef,
    visible: true,
    identityPickerOpen: false,
    closeIdentityPicker: () => undefined,
    onClose,
  });
  useEffect(() => { leave = exits; });
  return null;
}

describe("closing compose", () => {
  let root: Root;
  const render = (hasUserContent: boolean) => act(async () => root.render(<Compose hasUserContent={hasUserContent} />));
  const exits = { X: () => leave.cancel(), swipe: () => leave.dismiss(), back: () => { mockHardwareBack(); } };

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    jest.clearAllMocks();
    clearMailSendAttempts();
    root = createRoot(document.createElement("div"));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
  });

  it.each(["X", "swipe", "back"] as const)("says a message may have been sent before it closes by %s, edited or not", async (exit) => {
    getMailSendAttemptStore("account").get("compose:one", "self@solace.test").mayHaveSubmitted = true;
    for (const edited of [true, false]) {
      await render(edited);
      await act(async () => exits[exit]());
      expect(jest.mocked(Alert.alert).mock.calls.at(-1)?.slice(0, 2)).toEqual(["This message may have been sent", "Check Sent before you send it again."]);
    }
    expect(Alert.alert).toHaveBeenCalledTimes(2);
    expect(snapTo).toHaveBeenCalledTimes(exit === "swipe" ? 2 : 0);
    expect(saveDraft).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => jest.mocked(Alert.alert).mock.calls.at(-1)?.[2]?.find(({ text }) => text === "Save Draft")?.onPress?.());
    expect(saveDraft).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("says so when a draft could not be deleted, also once compose has closed", async () => {
    await render(true);
    await act(async () => leave.cancel());
    // Autosave replaced the draft while the question was open.
    stopDraftSave.mockResolvedValueOnce("newest");
    await act(async () => jest.mocked(Alert.alert).mock.calls.at(-1)?.[2]?.find(({ text }) => text === "Delete Draft")?.onPress?.());
    expect(onClose).toHaveBeenCalledTimes(1);
    const [removal] = mockTrash.mock.calls[0] ?? [];
    expect(mockTrash).toHaveBeenCalledTimes(1);
    expect(removal?.messageId).toBe("newest");
    removal?.onRemoveFailed?.(new Error("Trash folder not found."));
    expect(mockToast.mock.calls).toEqual([["Trash folder not found.", "error"]]);
  });

  it("closes an untouched forward without a question, but asks before it drops a file the user added", async () => {
    const file = { name: "route.pdf", type: "application/pdf", bytes: new Uint8Array([1]) };
    const forwarded = createForwardedAttachment(file);
    for (const [attachments, hasUserContent, asks] of [
      [[forwarded], false, false],
      [[forwarded], true, true],
      [[forwarded, createPendingComposeAttachment(file)], false, true],
    ] as const) {
      for (const exit of ["X", "swipe"] as const) {
        jest.clearAllMocks();
        await act(async () => root.render(<Compose hasUserContent={hasUserContent} attachments={[...attachments]} />));
        await act(async () => exits[exit]());
        expect(Alert.alert).toHaveBeenCalledTimes(asks ? 1 : 0);
        expect(onClose).toHaveBeenCalledTimes(asks ? 0 : 1);
      }
    }
  });

  it("keeps a swiped-away message as a draft without a question once the server answered", async () => {
    const attempt = getMailSendAttemptStore("account").get("compose:one", "self@solace.test");
    attempt.mayHaveSubmitted = true;
    attempt.acknowledged = { emailId: "sent", threadId: null, submissionId: "receipt" };
    await render(true);
    await act(async () => leave.dismiss());
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(saveDraft).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
