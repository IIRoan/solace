import { StyleSheet, type TextStyle, type ViewStyle } from "react-native";
import type { ThemeTokens } from "@workspace/design-tokens";

const GUTTER = 22;

export function createEventSheetStyles(theme: ThemeTokens) {
  const secondary = theme.colors.foreground + "C7";
  const view = {
    dimmed: {
      opacity: 0.6,
    },
    pressedScale: {
      transform: [{ scale: 0.96 }],
    },
    viewBody: {
      paddingHorizontal: GUTTER,
      paddingTop: 12,
      paddingBottom: 20,
    },
    viewScroll: {
      flex: 1,
    },
    viewTitleRow: {
      flexDirection: "row" as const,
      alignItems: "flex-start" as const,
      gap: 12,
      marginBottom: 8,
    },
    timeRow: {
      flexDirection: "row" as const,
      flexWrap: "wrap" as const,
      columnGap: 12,
    },
    answerRow: {
      flexDirection: "row" as const,
      gap: 6,
      marginTop: 24,
    },
    answerButton: {
      flex: 1,
      minHeight: 46,
      flexDirection: "row" as const,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      gap: 8,
      paddingHorizontal: 8,
      borderRadius: 15,
      backgroundColor: theme.colors.muted,
    },
    answerButtonSelected: {
      backgroundColor: theme.colors.foreground,
    },
    viewRows: {
      marginTop: 20,
      gap: 14,
    },
    detailRow: {
      flexDirection: "row" as const,
      alignItems: "flex-start" as const,
      gap: 14,
    },
    detailIcon: {
      width: 20,
      height: theme.typography.fontSize.base.lineHeight,
      alignItems: "center" as const,
      justifyContent: "center" as const,
    },
    detailBody: {
      flex: 1,
      minWidth: 0,
    },
    callRow: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 12,
      marginVertical: -10,
    },
    guests: {
      marginTop: 24,
      gap: 12,
    },
    guestRow: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 12,
      minHeight: 40,
    },
    actionRows: {
      marginTop: 18,
    },
    actionRow: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 14,
      minHeight: 48,
    },

    editBody: {
      flex: 1,
      minHeight: 0,
    },
    viewHeader: {
      paddingLeft: GUTTER,
      paddingRight: 12,
      paddingVertical: 0,
      borderBottomWidth: 0,
    },
    viewHeaderRow: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
    },
    calendarName: {
      flex: 1,
      minWidth: 0,
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 10,
    },
    headerIconButton: {
      width: 44,
      height: 44,
      alignItems: "center" as const,
      justifyContent: "center" as const,
    },
    formHeader: {
      paddingVertical: theme.spacing["2"],
      borderBottomWidth: 0,
    },
    formHeaderRow: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      justifyContent: "space-between" as const,
    },
    savePill: {
      minWidth: 72,
      height: 36,
      paddingHorizontal: theme.spacing["4"],
      alignItems: "center" as const,
      justifyContent: "center" as const,
      borderRadius: theme.borderRadius.full,
      backgroundColor: theme.colors.primaryBase,
    },
    savePillPressed: {
      opacity: 0.8,
    },
    joinButton: {
      minHeight: 44,
      justifyContent: "center" as const,
      paddingHorizontal: 18,
      borderRadius: 15,
      backgroundColor: theme.colors.primaryBase,
    },
    mapLink: {
      alignSelf: "flex-start" as const,
      marginTop: 2,
    },
    calendarSquare: {
      width: 12,
      height: 12,
      borderRadius: 4,
    },
    errorContainer: {
      backgroundColor: theme.colors.destructive + "18",
      borderRadius: theme.borderRadius.sm,
      padding: 12,
      marginTop: 8,
    },

    modalOverlay: {
      flex: 1,
      backgroundColor: theme.colors.overlay + "80",
      justifyContent: "center" as const,
      alignItems: "center" as const,
    },
    modalContent: {
      width: "85%",
      backgroundColor: theme.colors.card,
      borderRadius: theme.borderRadius["2xl"],
      padding: 16,
    },
    scopeOption: {
      paddingVertical: 12,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.colors.border,
    },
    cancelOption: {
      paddingVertical: 12,
      alignItems: "center" as const,
      marginTop: 8,
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    answerText: {
      flexShrink: 1,
      fontSize: theme.typography.fontSize.base.size,
      fontWeight: theme.typography.fontWeight
        .semibold as TextStyle["fontWeight"],
      color: secondary,
    },
    answerTextSelected: {
      color: theme.colors.background,
    },
    savePillText: {
      fontSize: theme.typography.fontSize.sm.size,
      fontWeight: theme.typography.fontWeight
        .semibold as TextStyle["fontWeight"],
      color: theme.colors.primaryForeground,
    },
    joinButtonText: {
      fontSize: theme.typography.fontSize.sm.size,
      fontWeight: theme.typography.fontWeight
        .semibold as TextStyle["fontWeight"],
      color: theme.colors.primaryForeground,
    },
    viewLink: {
      color: theme.colors.primaryBase,
      textDecorationLine: "underline" as const,
    },
    viewHeaderTitle: {
      flexShrink: 1,
      fontSize: theme.typography.fontSize.base.size,
      lineHeight: theme.typography.fontSize.base.lineHeight,
      color: secondary,
    },
    viewEventTitle: {
      flex: 1,
      fontSize: 29,
      lineHeight: 35,
      letterSpacing: 0,
      fontWeight: theme.typography.fontWeight.bold as TextStyle["fontWeight"],
      color: theme.colors.foreground,
    },
    viewEventTitleCancelled: {
      color: theme.colors.mutedForeground,
      textDecorationLine: "line-through" as const,
    },
    whenText: {
      fontSize: 17,
      lineHeight: 25,
      color: secondary,
    },
    countdown: {
      fontSize: 17,
      lineHeight: 25,
      fontWeight: theme.typography.fontWeight.medium as TextStyle["fontWeight"],
      color: theme.colors.primaryBase,
    },
    viewHint: {
      marginTop: 6,
      fontSize: theme.typography.fontSize.sm.size,
      lineHeight: theme.typography.fontSize.sm.lineHeight,
      color: theme.colors.mutedForeground,
    },
    rowText: {
      fontSize: theme.typography.fontSize.base.size,
      lineHeight: theme.typography.fontSize.base.lineHeight,
      color: theme.colors.foreground,
    },
    mutedText: {
      fontSize: theme.typography.fontSize.sm.size,
      lineHeight: theme.typography.fontSize.sm.lineHeight,
      color: theme.colors.mutedForeground,
    },
    sectionTitle: {
      fontSize: theme.typography.fontSize.sm.size,
      lineHeight: theme.typography.fontSize.sm.lineHeight,
      fontWeight: theme.typography.fontWeight.medium as TextStyle["fontWeight"],
      color: theme.colors.mutedForeground,
    },
    cancelledTitle: {
      fontSize: theme.typography.fontSize.base.size,
      lineHeight: theme.typography.fontSize.base.lineHeight,
      fontWeight: theme.typography.fontWeight.medium as TextStyle["fontWeight"],
      color: theme.colors.destructive,
    },
    errorText: {
      fontSize: theme.typography.fontSize.sm.size,
      color: theme.colors.destructive,
    },
    modalTitle: {
      fontSize: theme.typography.fontSize.lg.size,
      fontWeight: theme.typography.fontWeight
        .semibold as TextStyle["fontWeight"],
      color: theme.colors.foreground,
      marginBottom: 12,
    },
    scopeOptionText: {
      fontSize: theme.typography.fontSize.base.size,
      color: theme.colors.foreground,
    },
    cancelOptionText: {
      fontSize: theme.typography.fontSize.base.size,
      fontWeight: theme.typography.fontWeight.medium as TextStyle["fontWeight"],
      color: theme.colors.mutedForeground,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}

export type EventSheetStyles = ReturnType<typeof createEventSheetStyles>;
