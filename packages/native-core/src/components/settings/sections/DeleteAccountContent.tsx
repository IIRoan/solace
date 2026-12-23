import React, { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { usePreventRemove } from "expo-router";
import { getErrorMessage } from "@workspace/calendar-core";
import {
  ACCOUNT_DELETED_LEFTOVERS_NOTICE,
  ACCOUNT_DELETED_NOTICE,
  DELETE_ACCOUNT_NOTICE,
  DELETION_UNCONFIRMED_NOTICE,
} from "@workspace/calendar-core/product-info";
import { createE2eeModule } from "@workspace/e2ee";
import { useSheetLock } from "@workspace/native-core/components/BottomSheet";
import {
  SettingsPage,
  useSettingsBack,
} from "@workspace/native-core/components/settings/SettingsPage";
import {
  SheetButton,
  SheetGroup,
  SheetMessage,
  SheetScroll,
  SheetSection,
  SheetTextField,
} from "@workspace/native-core/components/sheet/SheetSections";
import { calendarApiService } from "@workspace/native-core/lib/api";
import { createNativeCryptoProvider } from "@workspace/native-core/lib/native-crypto-provider";
import { forgetStoredDevice } from "@workspace/native-core/lib/native-e2ee-provider";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";
import { useToast } from "@workspace/native-core/providers/ToastProvider";

/** Blocks the back gesture and button of a settings route, which the drawer's own lock does not reach. */
function RouteLock({ locked }: { locked: boolean }) {
  usePreventRemove(locked, () => undefined);
  return null;
}

/** Asks for the current password, which the server checks before it deletes anything; `onClose` leaves it outside the drawer. */
export function DeleteAccountContent({ onClose }: { onClose?: () => void }) {
  const back = useSettingsBack();
  const queryClient = useQueryClient();
  const { user, signOut } = useAuth();
  const { toast } = useToast();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [stage, setStage] = useState<"form" | "deleting" | "leaving">("form");
  const isPending = stage !== "form";
  // A refusal shows only here; once the session is over, signing out must be free to leave.
  const isLocked = stage === "deleting";
  useSheetLock(isLocked);

  const close = () => {
    if (!isPending) (onClose ?? back)();
  };

  const deleteAccount = async () => {
    const e2ee = createE2eeModule(createNativeCryptoProvider());
    const { confirmed } = await calendarApiService.deleteAccount(user?.id ?? "", {
      currentPassword: await e2ee.deriveAuthKey(password, user?.email ?? ""),
    });
    setStage("leaving");
    queryClient.clear();
    if (!confirmed) {
      // The sign-in screen shows this notice, and the session is over even when clearing the device fails.
      await signOut(DELETION_UNCONFIRMED_NOTICE).catch(() => undefined);
      return;
    }
    // Started first, so the key is gone before signing out opens the app to another account.
    const cleared = await Promise.allSettled([forgetStoredDevice(), signOut()]);
    // Shown only after signing out, because no toast outlives the session it was shown in.
    if (cleared.every(({ status }) => status === "fulfilled")) toast(ACCOUNT_DELETED_NOTICE);
    else toast(ACCOUNT_DELETED_LEFTOVERS_NOTICE, "error");
  };

  const submit = () => {
    if (isPending) return;
    if (!password) {
      setError("Enter your password.");
      return;
    }
    setError(null);
    setStage("deleting");
    deleteAccount().catch((reason: unknown) => {
      setError(getErrorMessage(reason, "Failed to delete account"));
      setStage("form");
    });
  };

  return (
    <SettingsPage title="Delete account" onBack={close}>
      {onClose ? <RouteLock locked={isLocked} /> : null}
      <SheetScroll>
        <SheetMessage text={DELETE_ACCOUNT_NOTICE} />
        <SheetSection>
          <SheetGroup>
            <SheetTextField
              value={password}
              onChangeText={(value) => {
                setPassword(value);
                setError(null);
              }}
              editable={!isPending}
              returnKeyType="done"
              onSubmitEditing={submit}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="current-password"
              textContentType="password"
              placeholder="Current password"
              accessibilityLabel="Current password"
            />
          </SheetGroup>
          {error ? <SheetMessage tone="destructive" text={error} /> : null}
        </SheetSection>
        <SheetSection>
          <SheetButton
            label="Delete account"
            icon="trash-2"
            variant="destructive"
            onPress={submit}
            pending={isPending}
          />
          <SheetButton
            label="Cancel"
            variant="secondary"
            onPress={close}
            disabled={isPending}
          />
        </SheetSection>
      </SheetScroll>
    </SettingsPage>
  );
}
