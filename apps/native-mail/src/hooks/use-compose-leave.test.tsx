/** @jest-environment jsdom */

import React, { act, useEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Alert } from "react-native";
import { clearMailSendAttempts, getMailSendAttemptStore } from "@workspace/calendar-core";
import type { BottomSheetHandle } from "@workspace/native-core/components/BottomSheet";
import { INITIAL_COMPOSE_FORM } from "@/lib/mail/compose-form";
import { useComposeLeave } from "./use-compose-leave";

let mockHardwareBack: () => boolean;
jest.mock("react-native", () => ({
  Alert: { alert: jest.fn() },
  BackHandler: { addEventListener: (_name: string, handler: () => boolean) => { mockHardwareBack = handler; return { remove: () => undefined }; } },
}));
jest.mock("@workspace/native-core/providers/ToastProvider", () => ({ useToast: () => ({ toast: jest.fn() }) }));
jest.mock("@/lib/mail/use-mail", () => ({ useMailMutations: () => ({ moveToTrash: { mutate: jest.fn() } }) }));
jest.mock("./use-compose-draft-autosave", () => ({ hasDraftContent: () => true }));

const snapTo = jest.fn();
const onClose = jest.fn();
const saveDraft = jest.fn(async () => ({ status: "saved" as const, draftId: "draft" }));
let leave: ReturnType<typeof useComposeLeave>;

function Compose({ hasUserContent }: { hasUserContent: boolean }) {
  const sheetRef = useRef<BottomSheetHandle | null>({ snapTo, dismiss: () => undefined });
  const exits = useComposeLeave({
    sendScope: "compose:one",
    runtime: undefined,
    mode: undefined,
    form: { ...INITIAL_COMPOSE_FORM, to: "peer@solace.test", body: "Hi" },
    hasUserContent,
    saveDraft,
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
