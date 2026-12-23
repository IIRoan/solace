import { useMemo, useState, type Ref } from "react";
import {
  Pressable,
  StyleSheet,
  TextInput,
  View,
  type TextInputInstance,
  type TextInputProps,
  type ViewStyle,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import type { ThemeTokens } from "@workspace/design-tokens";
import { LAYOUT_METRICS } from "@workspace/native-core/lib/app-layout";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { createAuthScreenStyles } from "@workspace/native-core/screens/auth-screen-styles";

/** A password field whose eye button shows what was typed, hidden again each time the field is mounted. */
export function PasswordInput({
  ref,
  invalid = false,
  ...props
}: Omit<TextInputProps, "secureTextEntry" | "style"> & {
  ref?: Ref<TextInputInstance>;
  invalid?: boolean;
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [visible, setVisible] = useState(false);
  return (
    <View style={[styles.inputWithSuffix, invalid && styles.inputError]}>
      <TextInput
        {...props}
        ref={ref}
        style={styles.inputInner}
        placeholderTextColor={theme.colors.mutedForeground}
        secureTextEntry={!visible}
        autoCapitalize="none"
        autoCorrect={false}
      />
      <Pressable
        onPress={() => setVisible(!visible)}
        style={({ pressed }) => [styles.toggle, pressed && styles.togglePressed]}
        accessibilityRole="button"
        accessibilityLabel={visible ? "Hide password" : "Show password"}
      >
        <Feather
          name={visible ? "eye-off" : "eye"}
          size={18}
          color={theme.colors.mutedForeground}
        />
      </Pressable>
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  const view = {
    toggle: {
      width: LAYOUT_METRICS.hitSize,
      minHeight: LAYOUT_METRICS.hitSize,
      alignItems: "center" as const,
      justifyContent: "center" as const,
    },
    togglePressed: { opacity: 0.6 },
  } satisfies Record<string, ViewStyle>;
  return { ...createAuthScreenStyles(theme), ...StyleSheet.create(view) };
}
