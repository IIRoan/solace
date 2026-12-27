import { useEffect, useEffectEvent, useRef, type RefObject } from "react";
import { Alert, BackHandler } from "react-native";
import { hasUnansweredMailSend, mailErrorMessage } from "@workspace/calendar-core";
import type { BottomSheetHandle } from "@workspace/native-core/components/BottomSheet";
import { useUnsavedWork } from "@workspace/native-core/lib/unsaved-work";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import { isForwardedAttachment } from "@/lib/mail/compose-attachments";
import type { ComposeFormState } from "@/lib/mail/compose-form";
import type { ComposeMode } from "@/lib/mail/compose-request";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import { useMailMutations } from "@/lib/mail/use-mail";
import { hasDraftContent, type DraftSaveResult } from "./use-compose-draft-autosave";

type ComposeLeaveInput = {
  sendScope: string;
  runtime: MailRuntime | undefined;
  mode: ComposeMode | undefined;
  form: ComposeFormState;
  hasUserContent: boolean;
  saveDraft: () => Promise<DraftSaveResult>;
  stopDraftSave: () => Promise<string | null>;
  sheetRef: RefObject<BottomSheetHandle | null>;
  visible: boolean;
  identityPickerOpen: boolean;
  closeIdentityPicker: () => void;
  onClose: () => void;
};

export function useComposeLeave({
  sendScope,
  runtime,
  mode,
  form,
  hasUserContent,
  saveDraft,
  stopDraftSave,
  sheetRef,
  visible,
  identityPickerOpen,
  closeIdentityPicker,
  onClose,
}: ComposeLeaveInput) {
  const { toast } = useToast();
  const { moveToTrash } = useMailMutations(runtime);
  const { attachments } = form;
  // An untouched forward closes without a question, because its files are still with the original.
  const isDirty = hasUserContent || attachments.some((attachment) => !isForwardedAttachment(attachment));
  useUnsavedWork(() => isDirty);

  // A swipe-close saves after the sheet is gone; its late close must not hit a compose opened meanwhile.
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const leaveCompose = () => {
    if (mountedRef.current) onClose();
  };

  // A save can replace the draft or store the first one while the question is open, so the newest copy goes.
  const discardDraft = () => {
    const discard = async () => {
      const draftId = await stopDraftSave();
      if (!draftId || !runtime) return;
      moveToTrash.mutate({
        messageId: draftId,
        onRemoveFailed: (error) => toast(mailErrorMessage(error, "Could not discard the draft."), "error"),
      });
    };
    discard().catch((error: unknown) => toast(mailErrorMessage(error, "Could not discard the draft."), "error"));
  };

  const handleDiscard = () => {
    discardDraft();
    leaveCompose();
  };

  const leaveClean = () => {
    // Drop a draft autosaved earlier in this session once its content was removed again.
    if (mode !== "draft") discardDraft();
    leaveCompose();
  };

  const saveAndLeave = async () => {
    const leaveWithDraft = async () => {
      const result = await saveDraft();
      if (result.status === "failed") {
        // Stay open (reopening a swiped-away sheet) so a failed save never silently drops the message.
        toast("Couldn't save draft", "error");
        sheetRef.current?.snapTo(0);
        return;
      }
      if (result.status === "empty") {
        leaveClean();
        return;
      }
      toast("Draft saved", "success");
      leaveCompose();
    };
    await leaveWithDraft().catch(() => {
      // saveDraft reports its own failures; this only guards the leave path.
      toast("Couldn't save draft", "error");
      sheetRef.current?.snapTo(0);
    });
  };

  const handleCancel = () => {
    // Opened from Drafts later it would go out as a new message, so this is the last chance to say so.
    const mayHaveBeenSent = hasUnansweredMailSend(sendScope);
    if (!isDirty && !mayHaveBeenSent) {
      leaveClean();
      return;
    }

    const warnings = [
      mayHaveBeenSent ? "Check Sent before you send it again." : "",
      attachments.length > 0 ? "Attachments aren't saved with drafts." : "",
    ].filter(Boolean);
    const saveOption = hasDraftContent(form)
      ? [{ text: "Save Draft", onPress: () => void saveAndLeave() }]
      : [];
    Alert.alert(
      mayHaveBeenSent ? "This message may have been sent" : "Draft",
      warnings.join(" ") || undefined,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete Draft",
          style: "destructive",
          onPress: handleDiscard,
        },
        ...saveOption,
      ],
    );
  };

  // Swipe-down and backdrop taps keep text as a draft; what a draft can't keep or say still prompts.
  const handleSheetDismiss = () => {
    if ((isDirty && attachments.length > 0) || hasUnansweredMailSend(sendScope)) {
      sheetRef.current?.snapTo(0);
      handleCancel();
      return;
    }
    if (!isDirty) {
      leaveClean();
      return;
    }
    void saveAndLeave();
  };

  const handleHardwareBack = useEffectEvent(() => {
    if (identityPickerOpen) {
      closeIdentityPicker();
    } else {
      handleCancel();
    }
    return true;
  });

  // Registered once per open: re-registering each render would put it above the identity picker's handler.
  useEffect(() => {
    if (!visible) return;
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => handleHardwareBack(),
    );
    return () => subscription.remove();
  }, [visible]);

  return { cancel: handleCancel, dismiss: handleSheetDismiss };
}
