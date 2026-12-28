import { Alert, Linking } from "react-native";
import Constants from "expo-constants";
import { SheetGroup, SheetItem } from "@workspace/native-core/components/sheet/SheetSections";
import { useAppUpdate } from "@workspace/native-core/providers/AppUpdateProvider";
import { SHOW_DEBUG_TOOLS } from "@workspace/native-core/lib/constants";
import {
  describeAppUpdate,
  formatUpdateStamp,
  getExpoUpdatesUrl,
  jsSourceLabel,
  updateDiagnosticsBody,
  updateDiagnosticsTitle,
} from "@workspace/native-core/lib/app-update";

export function AppUpdateSettingsSection() {
  const { enabled, phase, lastCheck, check, restart, runtime } = useAppUpdate();
  const row = describeAppUpdate(enabled, phase, lastCheck);
  const expoUpdatesUrl = SHOW_DEBUG_TOOLS
    ? getExpoUpdatesUrl(Constants.expoConfig?.owner, Constants.expoConfig?.slug)
    : null;

  const showDiagnostics = () => {
    Alert.alert(updateDiagnosticsTitle(runtime), updateDiagnosticsBody(runtime));
  };

  const onUpdatePress = () => {
    if (!enabled) {
      showDiagnostics();
    } else if (phase === "ready") {
      restart();
    } else {
      // repo-rules-allow async-promise-handling: check() turns a failure into the row's own state.
      void check();
    }
  };

  return (
    <SheetGroup>
      <SheetItem
        label="Version"
        value={runtime.runtimeVersion ?? undefined}
        detail={
          runtime.createdAt
            ? `Released ${formatUpdateStamp(runtime.createdAt)}`
            : jsSourceLabel(runtime)
        }
        accessory="info"
        onPress={showDiagnostics}
      />
      <SheetItem
        label={row.label}
        detail={row.detail ?? undefined}
        tone={phase === "ready" ? "accent" : "default"}
        accessory={row.icon}
        pending={row.busy}
        onPress={onUpdatePress}
      />
      {expoUpdatesUrl ? (
        <SheetItem
          label="Browse Expo updates"
          accessory="external-link"
          onPress={() => {
            void Linking.openURL(expoUpdatesUrl).catch(() =>
              Alert.alert(
                "Could not open",
                "Open the Expo updates page in a browser.",
              ),
            );
          }}
          accessibilityRole="link"
          accessibilityLabel="Browse Expo updates"
        />
      ) : null}
    </SheetGroup>
  );
}
