import { useMemo } from "react";
import {
  Alert,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import Constants from "expo-constants";
import * as Updates from "expo-updates";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useMailSkin, type MailSkin } from "@workspace/native-core/components/mail/mail-ui";
import { SheetGroup, SheetItem } from "@workspace/native-core/components/sheet/SheetSections";
import { useAppUpdate } from "@workspace/native-core/providers/AppUpdateProvider";
import { SHOW_DEBUG_TOOLS } from "@workspace/native-core/lib/constants";
import {
  actionLabel,
  checkStatusDetail,
  formatUpdateId,
  formatUpdateStamp,
  getExpoUpdatesUrl,
  jsSourceLabel,
  presentUpdateCheckAlert,
  updateAccessoryIcon,
  updateDiagnosticsBody,
  updateDiagnosticsTitle,
  visibleChannelLabel,
} from "@workspace/native-core/lib/app-update";

export function AppUpdateSettingsSection() {
  const { theme } = useTheme();
  const skin = useMailSkin();
  const styles = useMemo(() => createStyles(theme, skin), [theme, skin]);
  const {
    enabled,
    action,
    checkStatus,
    checkError,
    check,
    install,
    restart,
    runtime,
  } = useAppUpdate();
  const channel = visibleChannelLabel(runtime.channel, runtime.appVariant);
  const label = actionLabel(enabled, action, checkStatus);
  const detail = checkStatusDetail(
    enabled,
    action,
    checkStatus,
    channel,
    checkError,
  );
  const checking = checkStatus === "checking";
  const busy =
    checking || action === "downloading" || action === "restarting";
  const updateId = formatUpdateId(Updates.updateId);
  const stamp = Updates.createdAt
    ? formatUpdateStamp(Updates.createdAt)
    : jsSourceLabel(runtime);
  const isDevBuild = runtime.appVariant === "development";
  const expoUpdatesUrl = SHOW_DEBUG_TOOLS
    ? getExpoUpdatesUrl(Constants.expoConfig?.owner, Constants.expoConfig?.slug)
    : null;

  const showDiagnostics = () => {
    Alert.alert(updateDiagnosticsTitle(runtime), updateDiagnosticsBody(runtime));
  };

  const onAction = () => {
    if (busy) return;
    if (!enabled) {
      showDiagnostics();
      return;
    }
    if (action === "ready") {
      // repo-rules-allow async-promise-handling: restart() catches internally in AppUpdateProvider.
      void restart();
      return;
    }
    if (action === "available" || action === "error") {
      // repo-rules-allow async-promise-handling: install() catches internally in AppUpdateProvider.
      void install();
      return;
    }
    // repo-rules-allow async-promise-handling: check() returns an outcome instead of rejecting and the rest is sync.
    void (async () => {
      const outcome = await check("user");
      presentUpdateCheckAlert(outcome, {
        showDiagnostics,
        // repo-rules-allow async-promise-handling: install() catches internally in AppUpdateProvider.
        install: () => void install(),
        alert: Alert.alert,
      });
    })();
  };

  return (
    <SheetGroup>
      <Pressable
        onPress={showDiagnostics}
        style={({ pressed }) => [styles.metrics, pressed && styles.rowPressed]}
        accessibilityRole="button"
        accessibilityLabel={
          isDevBuild ? `${runtime.appName} update details` : "Update details"
        }
      >
        {channel ? (
          <>
            <View style={styles.metric}>
              <Text style={styles.metricLabel}>Channel</Text>
              <Text style={styles.channel} numberOfLines={1}>
                {channel}
              </Text>
              <Text style={styles.stamp} numberOfLines={1}>
                {runtime.appName}
              </Text>
            </View>
            <View style={styles.divider} />
          </>
        ) : null}
        <View style={styles.metric}>
          <Text style={styles.metricLabel}>Bundle</Text>
          <Text style={styles.updateId} numberOfLines={1}>
            {updateId}
          </Text>
          <Text style={styles.stamp} numberOfLines={1}>
            {stamp}
          </Text>
        </View>
      </Pressable>

      <SheetItem
        label={label}
        detail={
          detail ??
          (enabled
            ? `Looks for a newer bundle${channel ? ` on ${channel}` : ""}.`
            : "Updates are off in this session.")
        }
        accessory={updateAccessoryIcon(enabled, action, checkStatus)}
        pending={checking}
        disabled={busy}
        onPress={onAction}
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

function createStyles(theme: ThemeTokens, skin: MailSkin) {
  return StyleSheet.create({
    metrics: {
      flexDirection: "row",
      alignItems: "stretch",
    } as ViewStyle,
    metric: {
      flex: 1,
      minWidth: 0,
      gap: 4,
      paddingHorizontal: theme.spacing["4"],
      paddingVertical: theme.spacing["4"],
    } as ViewStyle,
    metricLabel: {
      fontSize: 10,
      letterSpacing: 1.4,
      textTransform: "uppercase",
      color: skin.textTertiary,
    } as TextStyle,
    channel: {
      fontFamily: theme.typography.fontFamily.mono,
      fontSize: theme.typography.fontSize["2xl"].size,
      lineHeight: theme.typography.fontSize["2xl"].lineHeight,
      fontVariant: ["tabular-nums"],
      color: theme.colors.foreground,
    } as TextStyle,
    updateId: {
      fontFamily: theme.typography.fontFamily.mono,
      fontSize: theme.typography.fontSize.base.size,
      lineHeight: theme.typography.fontSize.base.lineHeight,
      fontVariant: ["tabular-nums"],
      color: theme.colors.foreground,
    } as TextStyle,
    stamp: {
      fontSize: theme.typography.fontSize.xs.size,
      lineHeight: theme.typography.fontSize.xs.lineHeight,
      color: skin.textSecondary,
    } as TextStyle,
    divider: {
      width: StyleSheet.hairlineWidth,
      backgroundColor: skin.borderPrimary,
    } as ViewStyle,
    rowPressed: {
      backgroundColor: skin.selected,
    } as ViewStyle,
  });
}
