import {
  Pressable,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import type { ComponentProps } from "react";
import { Feather } from "@expo/vector-icons";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import {
  MAIL_LAYOUT,
  useMailSkin,
} from "@workspace/native-core/components/mail/mail-ui";

interface MailReaderHeaderProps {
  onClose: () => void;
  /** Undefined at either end of the list, and when the message was not opened from one. */
  onPrevious?: () => void;
  onNext?: () => void;
}

/** Grabber, close and the way through the list; every action on the message is in the bar at the bottom. */
export function MailReaderHeader({ onClose, onPrevious, onNext }: MailReaderHeaderProps) {
  const { theme } = useTheme();
  const styles = createStyles(theme);

  return (
    <View>
      <View style={styles.grabber} />
      <View style={styles.row}>
        <HeaderButton testID="mail-reader-close" label="Close" icon="x" onPress={onClose} styles={styles} />
        <View style={styles.trailing}>
          <HeaderButton label="Previous message" icon="chevron-up" onPress={onPrevious} styles={styles} />
          <HeaderButton label="Next message" icon="chevron-down" onPress={onNext} styles={styles} />
        </View>
      </View>
    </View>
  );
}

function HeaderButton({
  testID,
  label,
  icon,
  onPress,
  styles,
}: {
  testID?: string;
  label: string;
  icon: ComponentProps<typeof Feather>["name"];
  onPress?: () => void;
  styles: ReturnType<typeof createStyles>;
}) {
  const skin = useMailSkin();
  const disabled = !onPress;
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.button,
        pressed && styles.pressed,
        disabled && styles.disabled,
      ]}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
    >
      <Feather name={icon} size={24} color={skin.textSecondary} />
    </Pressable>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    grabber: {
      alignSelf: "center",
      width: 38,
      height: 5,
      marginTop: 9,
      borderRadius: 3,
      backgroundColor: theme.colors.mutedForeground + "99",
    } as ViewStyle,
    row: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingTop: 2,
      paddingLeft: theme.spacing["2"],
      paddingRight: 10,
    } as ViewStyle,
    trailing: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
    } as ViewStyle,
    button: {
      width: MAIL_LAYOUT.hitSize,
      height: MAIL_LAYOUT.hitSize,
      alignItems: "center",
      justifyContent: "center",
    } as ViewStyle,
    pressed: {
      opacity: 0.6,
    } as ViewStyle,
    disabled: {
      opacity: 0.4,
    } as ViewStyle,
  });
}
