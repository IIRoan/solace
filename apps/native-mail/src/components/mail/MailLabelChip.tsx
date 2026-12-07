import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { resolveLabelDisplayColor } from "@workspace/calendar-core";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useMailSkin, type MailSkin } from "@workspace/native-core/components/mail/mail-ui";

interface MailLabelChipProps {
  name: string;
  color: string;
}

/** Color dot and name of a label on the open message. */
export function MailLabelChip({ name, color }: MailLabelChipProps) {
  const { theme } = useTheme();
  const skin = useMailSkin();
  const styles = createStyles(skin);

  return (
    <View style={styles.chip}>
      <View style={[styles.dot, { backgroundColor: resolveLabelDisplayColor(color, theme.colors.mutedForeground) }]} />
      <Text style={styles.label} numberOfLines={1}>
        {name}
      </Text>
    </View>
  );
}

function createStyles(skin: MailSkin) {
  return StyleSheet.create({
    chip: {
      flexDirection: "row",
      alignItems: "center",
      maxWidth: 180,
      gap: 8,
    },
    dot: {
      width: 8,
      height: 8,
      borderRadius: 4,
    },
    label: {
      flexShrink: 1,
      fontSize: 14,
      lineHeight: 20,
      color: skin.textSecondary,
    },
  });
}
