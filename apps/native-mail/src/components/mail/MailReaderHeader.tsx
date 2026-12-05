import {
  Pressable,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import type { ReactNode } from "react";
import { Feather, FontAwesome } from "@expo/vector-icons";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import {
  MAIL_LAYOUT,
  useMailPalette,
  useMailSkin,
} from "@workspace/native-core/components/mail/mail-ui";

interface MailReaderHeaderProps {
  onClose: () => void;
  /** Undefined at the top of the list, and when the message was not opened from one. */
  onPrevious?: () => void;
  /** Null until the message is loaded. */
  message: {
    isFlagged: boolean;
    starDisabled: boolean;
    onToggleStar: () => void;
    moreDisabled: boolean;
    onMore: () => void;
  } | null;
}

/** Grabber and controls at the top of the message sheet; the subject lives in the thread header. */
export function MailReaderHeader({
  onClose,
  onPrevious,
  message,
}: MailReaderHeaderProps) {
  const { theme } = useTheme();
  const skin = useMailSkin();
  const palette = useMailPalette();
  const styles = createStyles(theme);

  return (
    <View>
      <View style={styles.grabber} />
      <View style={styles.row}>
        <HeaderButton label="Go back" onPress={onClose} styles={styles}>
          <Feather name="chevron-down" size={26} color={skin.textSecondary} />
        </HeaderButton>
        <View style={styles.trailing}>
          <HeaderButton
            label="Previous message"
            onPress={onPrevious}
            disabled={!onPrevious}
            styles={styles}
          >
            <Feather name="chevron-up" size={24} color={skin.textSecondary} />
          </HeaderButton>
          {message ? (
            <>
              <HeaderButton
                label={message.isFlagged ? "Unstar" : "Star"}
                onPress={message.onToggleStar}
                disabled={message.starDisabled}
                styles={styles}
              >
                <FontAwesome
                  name={message.isFlagged ? "star" : "star-o"}
                  size={21}
                  color={message.isFlagged ? palette.star : skin.textSecondary}
                />
              </HeaderButton>
              <HeaderButton
                label="More"
                onPress={message.onMore}
                disabled={message.moreDisabled}
                styles={styles}
              >
                <Feather
                  name="more-horizontal"
                  size={23}
                  color={skin.textSecondary}
                />
              </HeaderButton>
            </>
          ) : null}
        </View>
      </View>
    </View>
  );
}

function HeaderButton({
  label,
  onPress,
  disabled = false,
  styles,
  children,
}: {
  label: string;
  onPress?: () => void;
  disabled?: boolean;
  styles: ReturnType<typeof createStyles>;
  children: ReactNode;
}) {
  return (
    <Pressable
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
      {children}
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
