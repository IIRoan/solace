import React, { useMemo, useState } from "react";
import {
  Alert,
  Share,
  StyleSheet,
  Text,
  View,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import * as Clipboard from "expo-clipboard";
import { useNavigation, usePreventRemove } from "expo-router";
import { getErrorMessage } from "@workspace/calendar-core";
import {
  RECOVERY_KEY_ONCE_NOTICE,
  RECOVERY_KIT_NOTICE,
  RECOVERY_KIT_RENEWAL_NOTICE,
} from "@workspace/calendar-core/product-info";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useRecoveryKit } from "@workspace/native-core/hooks/use-recovery-kit";
import { useSheetLock } from "@workspace/native-core/components/BottomSheet";
import { useUnsavedWork } from "@workspace/native-core/lib/unsaved-work";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import {
  SheetButton,
  SheetGroup,
  SheetMessage,
  SheetSection,
  SheetTextField,
} from "@workspace/native-core/components/sheet/SheetSections";

/** Asks before the back gesture or button leaves a settings route, which the drawer's own lock does not reach. */
function RouteLock({ locked }: { locked: boolean }) {
  const navigation = useNavigation();
  const { isAuthenticated } = useAuth();
  // A session that has ended must still reach the sign-in screen.
  usePreventRemove(locked && isAuthenticated, ({ data }) => {
    Alert.alert(
      "Leave without your recovery key?",
      "The new key is shown only once. If you leave before saving it, you have to create another kit.",
      [
        { text: "Stay", style: "cancel" },
        {
          text: "Leave",
          style: "destructive",
          onPress: () => navigation.dispatch(data.action),
        },
      ],
    );
  });
  return null;
}

/** Creates a recovery kit behind the current password and shows its key once; the key is never written anywhere. */
export function RecoveryKitPage({
  onClose,
  onCreated,
  onRoute = false,
  cancelLabel = "Cancel",
}: {
  onClose: () => void;
  onCreated?: () => void;
  /** True on a settings route, which has no drawer to hold open. */
  onRoute?: boolean;
  cancelLabel?: string;
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { toast } = useToast();
  const { statusQuery, createMutation, deleteMutation } = useRecoveryKit();
  const [password, setPassword] = useState("");
  const recoveryKey = createMutation.data;
  const exists = statusQuery.data?.exists === true;
  // The server keeps the kit from the moment it is asked for one, and its key is shown only here.
  const isKeyAtRisk = createMutation.isPending || Boolean(recoveryKey);
  useSheetLock(isKeyAtRisk);
  useUnsavedWork(() => isKeyAtRisk);
  const routeLock = onRoute ? <RouteLock locked={isKeyAtRisk} /> : null;

  const close = () => {
    createMutation.reset();
    onClose();
  };

  const create = () => {
    if (!password) return;
    createMutation.mutate(password, {
      onSuccess: () => {
        setPassword("");
        onCreated?.();
      },
    });
  };

  const remove = () => {
    Alert.alert(
      "Remove recovery kit?",
      "Without a recovery kit, a forgotten password can only be handled by support.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Remove",
          style: "destructive",
          onPress: () =>
            deleteMutation.mutate(undefined, {
              onSuccess: () => {
                toast("Recovery kit removed");
                onClose();
              },
              onError: (error) =>
                toast(
                  getErrorMessage(error, "Failed to remove the recovery kit"),
                  "error",
                ),
            }),
        },
      ],
    );
  };

  if (recoveryKey) {
    return (
      <View style={styles.form}>
        {routeLock}
        <SheetSection
          title="Your recovery key"
          footer={`${RECOVERY_KEY_ONCE_NOTICE} ${RECOVERY_KIT_NOTICE}`}
        >
          <SheetGroup>
            <Text
              style={styles.key}
              selectable
              accessibilityLabel={`Recovery key ${recoveryKey}`}
            >
              {recoveryKey}
            </Text>
          </SheetGroup>
        </SheetSection>
        <View style={styles.actions}>
          <SheetButton
            label="Copy"
            icon="copy"
            variant="secondary"
            onPress={() => {
              Clipboard.setStringAsync(recoveryKey)
                .then(() => toast("Recovery key copied"))
                .catch(() => toast("Could not copy the recovery key", "error"));
            }}
          />
          <SheetButton
            label="Share"
            icon="share"
            variant="secondary"
            onPress={() => {
              Share.share({
                message: `Solace recovery key: ${recoveryKey}`,
              }).catch(() => undefined);
            }}
          />
          <SheetButton label="I saved it" onPress={close} />
        </View>
      </View>
    );
  }

  return (
    <View style={styles.form}>
      {routeLock}
      <SheetSection
        title={exists ? "Replace recovery kit" : "Create recovery kit"}
        footer={
          statusQuery.data?.requiresRenewal
            ? RECOVERY_KIT_RENEWAL_NOTICE
            : exists
              ? "A new kit replaces the old one, which stops working. Enter your password to continue."
              : "A recovery kit resets a forgotten password and keeps your encrypted data. Enter your password to continue."
        }
      >
        <SheetGroup>
          <SheetTextField
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="password"
            textContentType="password"
            placeholder="Current password"
            accessibilityLabel="Current password"
          />
        </SheetGroup>
        {createMutation.error ? (
          <SheetMessage
            tone="destructive"
            text={getErrorMessage(
              createMutation.error,
              "Failed to create the recovery kit",
            )}
          />
        ) : null}
      </SheetSection>
      <View style={styles.actions}>
        <SheetButton
          label={exists ? "Create new kit" : "Create kit"}
          onPress={create}
          pending={createMutation.isPending}
          disabled={!password}
        />
        {exists ? (
          <SheetButton
            label="Remove kit"
            variant="destructive"
            onPress={remove}
            pending={deleteMutation.isPending}
          />
        ) : null}
        <SheetButton
          label={cancelLabel}
          variant="secondary"
          onPress={close}
          disabled={createMutation.isPending}
        />
      </View>
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  const view = {
    form: { gap: theme.spacing["3"] },
    actions: { gap: theme.spacing["2"] },
  } satisfies Record<string, ViewStyle>;
  const text = {
    key: {
      fontFamily: theme.typography.fontFamily.mono,
      fontSize: theme.typography.fontSize.base.size,
      lineHeight: theme.typography.fontSize.base.lineHeight,
      color: theme.colors.foreground,
      padding: theme.spacing["3"],
      textAlign: "center" as const,
    },
  } satisfies Record<string, TextStyle>;
  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
