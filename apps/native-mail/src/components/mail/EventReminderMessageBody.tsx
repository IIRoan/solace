import {
  Image,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
  type TextStyle,
} from "react-native";
import type { EventReminderMailView } from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { APP_BASE_URL } from "@workspace/native-core/lib/constants";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { READER_BLOCK_GAP } from "./mail-reader-layout";

const logoSource = require("@workspace/native-core/assets/logo.png");
const appUrl = APP_BASE_URL?.replace(/\/+$/, "");

type EventReminderMessageBodyProps = {
  reminder: EventReminderMailView;
  onOpenEvent?: () => void;
};

export function EventReminderMessageBody({
  reminder,
  onOpenEvent,
}: EventReminderMessageBodyProps) {
  const { theme } = useTheme();
  const styles = createStyles(theme);

  const openFooterLink = (path: string) => {
    if (!appUrl) return;
    // A device without a handler for the URL just no-ops the tap.
    void Linking.openURL(`${appUrl}${path}`).catch(() => undefined);
  };

  const openSettings = () => openFooterLink("/settings");

  const openPrivacy = () => openFooterLink("/privacy");

  return (
    <View style={styles.container}>
      <Image source={logoSource} style={styles.logo} accessibilityLabel="Solace" />

      <Text style={styles.title}>{reminder.title}</Text>
      <Text style={styles.subtitle}>{reminder.timeUntilEvent}</Text>

      <View style={styles.details}>
        <ReminderDetail
          label="When"
          value={`${reminder.eventDate} · ${reminder.eventTime}`}
          styles={styles}
        />
        {reminder.location ? (
          <ReminderDetail
            label="Where"
            value={reminder.location}
            styles={styles}
          />
        ) : null}
        {reminder.calendarName ? (
          <ReminderDetail
            label="Calendar"
            value={reminder.calendarName}
            styles={styles}
          />
        ) : null}
        {reminder.duration ? (
          <ReminderDetail
            label="Duration"
            value={reminder.duration}
            styles={styles}
          />
        ) : null}
      </View>

      {onOpenEvent ? (
        <Pressable
          onPress={onOpenEvent}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.openButton,
            pressed && styles.openButtonPressed,
          ]}
        >
          <Text style={styles.openButtonText}>Open Event</Text>
        </Pressable>
      ) : null}

      <View style={styles.divider} />

      <Text style={styles.footerBrand}>Solace</Text>
      <Text style={styles.footerCopy}>
        This reminder was sent because email notifications are enabled for your
        account.
      </Text>
      {appUrl ? (
        <View style={styles.footerLinks}>
          <Pressable onPress={openSettings} accessibilityRole="link" hitSlop={8}>
            <Text style={styles.footerLink}>Settings</Text>
          </Pressable>
          <Text style={styles.footerSeparator}>·</Text>
          <Pressable onPress={openPrivacy} accessibilityRole="link" hitSlop={8}>
            <Text style={styles.footerLink}>Privacy</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

function ReminderDetail({
  label,
  value,
  styles,
}: {
  label: string;
  value: string;
  styles: ReturnType<typeof createStyles>;
}) {
  return (
    <View style={styles.detailBlock}>
      <Text style={styles.detailLabel}>{label}</Text>
      <Text style={styles.detailValue}>{value}</Text>
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    container: {
      paddingVertical: READER_BLOCK_GAP,
    },
    logo: {
      width: 36,
      height: 36,
      marginBottom: theme.spacing["5"],
    },
    title: {
      fontSize: 22,
      lineHeight: 29,
      fontWeight: theme.typography.fontWeight.bold as TextStyle["fontWeight"],
      letterSpacing: -0.22,
      color: theme.colors.foreground,
    },
    subtitle: {
      marginTop: 6,
      fontSize: 15,
      lineHeight: 20,
      color: theme.colors.mutedForeground,
    },
    details: {
      marginTop: 28,
    },
    detailBlock: {
      marginBottom: 18,
    },
    detailLabel: {
      marginBottom: 4,
      fontSize: 11,
      lineHeight: 14,
      fontWeight: theme.typography.fontWeight
        .semibold as TextStyle["fontWeight"],
      letterSpacing: 0.66,
      textTransform: "uppercase",
      color: theme.colors.mutedForeground,
    },
    detailValue: {
      fontSize: 16,
      lineHeight: 22,
      fontWeight: theme.typography.fontWeight.normal as TextStyle["fontWeight"],
      color: theme.colors.foreground,
    },
    openButton: {
      alignSelf: "flex-start",
      marginTop: 6,
      borderRadius: 12,
      borderWidth: 1,
      borderBottomWidth: 2,
      borderColor: theme.colors.border,
      backgroundColor: theme.colors.popover,
      paddingHorizontal: 20,
      paddingVertical: 12,
    },
    openButtonPressed: {
      opacity: 0.9,
    },
    openButtonText: {
      fontSize: 15,
      lineHeight: 15,
      fontWeight: theme.typography.fontWeight
        .medium as TextStyle["fontWeight"],
      color: theme.colors.foreground,
    },
    divider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: theme.colors.border,
      marginTop: 36,
      marginBottom: 20,
    },
    footerBrand: {
      marginBottom: 6,
      fontSize: 12,
      lineHeight: 17,
      fontWeight: theme.typography.fontWeight
        .semibold as TextStyle["fontWeight"],
      color: theme.colors.mutedForeground,
    },
    footerCopy: {
      marginBottom: 4,
      fontSize: 12,
      lineHeight: 18,
      color: theme.colors.mutedForeground,
    },
    footerLinks: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing["1"],
    },
    footerLink: {
      fontSize: 12,
      lineHeight: 18,
      color: theme.colors.mutedForeground,
      textDecorationLine: "underline",
    },
    footerSeparator: {
      fontSize: 12,
      color: theme.colors.mutedForeground,
    },
  });
}
