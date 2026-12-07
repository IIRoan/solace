import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import {
  BottomSheetClose,
  BottomSheetHeader,
} from "@workspace/native-core/components/BottomSheet";
import { resolveCalendarSwatchColor } from "../../lib/calendar-color-utils";
import type { EventSheetStyles } from "./event-sheet-styles";
import type { EventSheetViewActions } from "./event-sheet-view-actions";

export function EventSheetHeader({
  styles,
  editing,
  isCreate,
  isPending,
  calendar,
  viewActions,
  onCancel,
  onSave,
  onEdit,
  onDelete,
  onClose,
}: {
  styles: EventSheetStyles;
  editing: boolean;
  isCreate: boolean;
  isPending: boolean;
  calendar: { name: string; color: string } | null;
  viewActions: EventSheetViewActions;
  onCancel: () => void;
  onSave: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const { theme } = useTheme();

  if (editing) {
    return (
      <BottomSheetHeader showClose={false} style={styles.formHeader}>
        <View style={styles.formHeaderRow}>
          <BottomSheetClose
            onPress={onCancel}
            accessibilityLabel={isCreate ? "Discard event" : "Cancel editing"}
          />
          <Pressable
            onPress={onSave}
            disabled={isPending}
            hitSlop={4}
            style={({ pressed }) => [
              styles.savePill,
              (pressed || isPending) && styles.savePillPressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel="Save"
            accessibilityState={{ disabled: isPending }}
          >
            {isPending ? (
              <ActivityIndicator
                size="small"
                color={theme.colors.primaryForeground}
              />
            ) : (
              <Text style={styles.savePillText}>Save</Text>
            )}
          </Pressable>
        </View>
      </BottomSheetHeader>
    );
  }

  return (
    <BottomSheetHeader showClose={false} style={styles.viewHeader}>
      <View style={styles.viewHeaderRow}>
        <View style={styles.calendarName}>
          {calendar ? (
            <View
              style={[
                styles.calendarSquare,
                {
                  backgroundColor: resolveCalendarSwatchColor(
                    calendar.color,
                    theme,
                  ),
                },
              ]}
            />
          ) : null}
          <Text style={styles.viewHeaderTitle} numberOfLines={1}>
            {calendar?.name ?? "Event"}
          </Text>
        </View>
        {viewActions.showEdit ? (
          <HeaderIconButton
            styles={styles}
            icon="edit-2"
            label="Edit"
            disabled={isPending}
            onPress={onEdit}
          />
        ) : null}
        {viewActions.showDelete ? (
          <HeaderIconButton
            styles={styles}
            icon="trash-2"
            label={viewActions.deleteLabel}
            disabled={isPending}
            onPress={onDelete}
          />
        ) : null}
        <HeaderIconButton
          styles={styles}
          icon="x"
          label="Close"
          disabled={false}
          onPress={onClose}
        />
      </View>
    </BottomSheetHeader>
  );
}

// BottomSheet slots chrome by direct-child displayName, so this wrapper must claim the header slot.
EventSheetHeader.displayName = "BottomSheetHeader";

function HeaderIconButton({
  styles,
  icon,
  label,
  disabled,
  onPress,
}: {
  styles: EventSheetStyles;
  icon: keyof typeof Feather.glyphMap;
  label: string;
  disabled: boolean;
  onPress: () => void;
}) {
  const { theme } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.headerIconButton,
        (pressed || disabled) && styles.dimmed,
      ]}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
    >
      <Feather name={icon} size={20} color={theme.colors.foreground + "C7"} />
    </Pressable>
  );
}
