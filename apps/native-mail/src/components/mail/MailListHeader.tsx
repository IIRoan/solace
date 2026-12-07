import React from "react";
import { StyleSheet, View, type ViewStyle } from "react-native";
import Animated, {
  useAnimatedProps,
  useAnimatedStyle,
} from "react-native-reanimated";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { MailSelectionBar } from "./MailSelectionBar";
import { MailTopToolbar, type MailTopToolbarProps } from "./MailTopToolbar";
import {
  idleChromeOpacity,
  selectionChromeOpacity,
} from "./mail-selection-anim-utils";
import { useSelectionProgress } from "./mail-selection-anim";

const AnimatedView = Animated.createAnimatedComponent(View);

interface MailListHeaderProps {
  selectedCount: number;
  totalCount: number;
  toolbar: MailTopToolbarProps;
  onClearSelection: () => void;
  onSelectAll: () => void;
}

export function MailListHeader({
  selectedCount,
  totalCount,
  toolbar,
  onClearSelection,
  onSelectAll,
}: MailListHeaderProps) {
  const { theme } = useTheme();
  const styles = createStyles(theme);
  const progress = useSelectionProgress();

  const toolbarStyle = useAnimatedStyle(() => ({
    opacity: idleChromeOpacity(progress.value),
  }));

  const selectionStyle = useAnimatedStyle(() => ({
    opacity: selectionChromeOpacity(progress.value),
  }));

  const toolbarPointerProps = useAnimatedProps(() => ({
    pointerEvents:
      progress.value < 0.35 ? ("auto" as const) : ("none" as const),
  }));

  const selectionPointerProps = useAnimatedProps(() => ({
    pointerEvents:
      progress.value > 0.65 ? ("auto" as const) : ("none" as const),
  }));

  return (
    <View style={styles.shell}>
      <AnimatedView style={toolbarStyle} animatedProps={toolbarPointerProps}>
        <MailTopToolbar {...toolbar} />
      </AnimatedView>

      <AnimatedView
        style={[styles.selectionLayer, selectionStyle]}
        animatedProps={selectionPointerProps}
      >
        <MailSelectionBar
          selectedCount={selectedCount}
          totalCount={totalCount}
          onClear={onClearSelection}
          onSelectAll={onSelectAll}
        />
      </AnimatedView>
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    shell: {
      backgroundColor: theme.colors.background,
    } as ViewStyle,
    selectionLayer: {
      ...StyleSheet.absoluteFill,
      justifyContent: "flex-start",
      backgroundColor: theme.colors.background,
    } as ViewStyle,
  });
}
