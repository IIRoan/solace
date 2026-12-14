import React, { useMemo, type RefObject } from "react";
import { StyleSheet, TextInput, View, type TextInputInstance, type TextStyle, type ViewStyle } from "react-native";
import { Feather } from "@expo/vector-icons";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";

/** The bottom bar's add field on the Lists page: a title to search, a link to read or an idea of the user's own. */
export function ListsAddInput({
  value,
  onChangeText,
  inputRef,
}: {
  value: string;
  onChangeText: (text: string) => void;
  inputRef: RefObject<TextInputInstance | null>;
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <View style={styles.field}>
      <Feather name="search" size={19} color={theme.colors.mutedForeground} />
      <TextInput
        ref={inputRef}
        value={value}
        onChangeText={onChangeText}
        placeholder="Write an idea or paste a link"
        placeholderTextColor={theme.colors.mutedForeground}
        style={styles.input}
        accessibilityLabel="Search or paste a link to add an idea"
        returnKeyType="search"
        clearButtonMode="while-editing"
        maxFontSizeMultiplier={1.4}
      />
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  const view = {
    field: {
      flex: 1,
      minWidth: 0,
      minHeight: 48,
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing["3"],
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    input: {
      flex: 1,
      minWidth: 0,
      minHeight: 48,
      fontSize: theme.typography.fontSize.base.size,
      color: theme.colors.foreground,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
