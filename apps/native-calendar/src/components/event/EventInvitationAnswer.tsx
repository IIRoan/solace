import { Pressable, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import type { InvitationResponseStatus } from "@workspace/calendar-core";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import type { EventSheetStyles } from "./event-sheet-styles";

const ANSWERS = [
  ["accepted", "Going"],
  ["tentative", "Maybe"],
  ["declined", "No"],
] as const;

export function EventInvitationAnswer({
  styles,
  status,
  disabled,
  onRespond,
}: {
  styles: EventSheetStyles;
  status: InvitationResponseStatus | null;
  disabled: boolean;
  onRespond: (status: InvitationResponseStatus) => void;
}) {
  const { theme } = useTheme();
  return (
    <View style={styles.answerRow}>
      {ANSWERS.map(([answer, label]) => {
        const selected = status === answer;
        return (
          <Pressable
            key={answer}
            onPress={() => onRespond(answer)}
            disabled={disabled}
            style={({ pressed }) => [
              styles.answerButton,
              selected && styles.answerButtonSelected,
              disabled && styles.dimmed,
              pressed && styles.pressedScale,
            ]}
            accessibilityRole="button"
            accessibilityState={{ selected, disabled }}
            accessibilityLabel={label}
          >
            {selected ? (
              <Feather name="check" size={18} color={theme.colors.background} />
            ) : null}
            <Text
              style={[styles.answerText, selected && styles.answerTextSelected]}
              numberOfLines={1}
              maxFontSizeMultiplier={1.4}
            >
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
