import { useMemo, useState } from "react";
import { StyleSheet, type ViewStyle } from "react-native";
import { RECOVERY_KIT_FIRST_RUN_NOTICE } from "@workspace/calendar-core/product-info";
import type { ThemeTokens } from "@workspace/design-tokens";
import {
  BottomSheet,
  BottomSheetFooter,
  BottomSheetHeader,
  BottomSheetScrollView,
  BottomSheetTitle,
} from "@workspace/native-core/components/BottomSheet";
import { RecoveryKitPage } from "@workspace/native-core/components/settings/sections/RecoveryKitPage";
import {
  SheetButton,
  SheetMessage,
} from "@workspace/native-core/components/sheet/SheetSections";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";
import { useWorkspaceReady } from "@workspace/native-core/providers/NavigationGuard";
import { usePushNotifications } from "@workspace/native-core/providers/PushProvider";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";

export interface FirstRunPromptsProps {
  /** Why this app sends notifications, shown before iOS asks. */
  notifications: { title: string; body: string };
}

/** What Solace asks once: to save a recovery kit after sign-up, then to allow notifications on this device. */
export function FirstRunPrompts({ notifications }: FirstRunPromptsProps) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const isWorkspaceReady = useWorkspaceReady();
  const { isNewAccount, finishNewAccount } = useAuth();
  const { permissionStatus, refreshRegistration } = usePushNotifications();
  const [isKitClosed, setIsKitClosed] = useState(false);
  const [isKitCreated, setIsKitCreated] = useState(false);
  const [isPrimerClosed, setIsPrimerClosed] = useState(false);

  return (
    <>
      <BottomSheet
        visible={isWorkspaceReady && isNewAccount && !isKitClosed}
        onDismiss={() => setIsKitClosed(true)}
        onCloseComplete={finishNewAccount}
      >
        <BottomSheetHeader>
          <BottomSheetTitle>Save a recovery kit</BottomSheetTitle>
        </BottomSheetHeader>
        <BottomSheetScrollView contentContainerStyle={styles.content}>
          {isKitCreated ? null : <SheetMessage text={RECOVERY_KIT_FIRST_RUN_NOTICE} />}
          <RecoveryKitPage
            cancelLabel="Not now"
            onCreated={() => setIsKitCreated(true)}
            onClose={() => setIsKitClosed(true)}
          />
        </BottomSheetScrollView>
      </BottomSheet>
      <BottomSheet
        visible={
          isWorkspaceReady &&
          !isNewAccount &&
          permissionStatus === "undetermined" &&
          !isPrimerClosed
        }
        onDismiss={() => setIsPrimerClosed(true)}
        // However the drawer closes iOS asks next, as Apple requires of a screen before its permission prompt.
        onCloseComplete={() => {
          refreshRegistration().catch(() => undefined);
        }}
        snapPoints={PRIMER_SNAP_POINTS}
      >
        <BottomSheetHeader showClose={false}>
          <BottomSheetTitle>{notifications.title}</BottomSheetTitle>
        </BottomSheetHeader>
        <BottomSheetScrollView contentContainerStyle={styles.content}>
          <SheetMessage text={notifications.body} />
        </BottomSheetScrollView>
        <BottomSheetFooter>
          <SheetButton
            label="Continue"
            onPress={() => setIsPrimerClosed(true)}
          />
        </BottomSheetFooter>
      </BottomSheet>
    </>
  );
}

const PRIMER_SNAP_POINTS = [0.4];

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    content: {
      gap: theme.spacing["4"],
      paddingHorizontal: theme.spacing["4"],
      paddingTop: theme.spacing["3"],
      paddingBottom: theme.spacing["4"],
    },
  } satisfies Record<string, ViewStyle>);
}
