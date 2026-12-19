import { CALENDAR_NAME_MAX_LENGTH, validateCalendarName } from "@/lib/calendar-name";
import React, { useRef, useState } from "react";
import { Platform } from "react-native";
import type { EventColor } from "@workspace/calendar-core";
import { useCreateCalendar } from "@/hooks/use-calendar-management";
import { ColorPicker } from "@/components/event/ColorPicker";
import { useSheetPageNavigator } from "@workspace/native-core/components/sheet/SheetPageStack";
import {
  SheetButton,
  SheetGroup,
  SheetGroupBlock,
  SheetMessage,
  SheetScroll,
  SheetSection,
  SheetSwitchItem,
  SheetTextField,
} from "@workspace/native-core/components/sheet/SheetSections";

export function CalendarCreatePage() {
  const { back } = useSheetPageNavigator();
  const createCalendar = useCreateCalendar();
  const name = useRef("");
  const [color, setColor] = useState<EventColor>("blue");
  const [isDefault, setIsDefault] = useState(false);
  const [nameError, setNameError] = useState<string>();

  const handleCreate = () => {
    const error = validateCalendarName(name.current);
    setNameError(error);
    if (error) return;
    createCalendar.mutate({ name: name.current.trim(), color, isDefault }, { onSuccess: back });
  };

  return (
    <SheetScroll>
      <SheetSection title="Name">
        <SheetGroup>
          <SheetTextField
            testID="calendar-name"
            // Uncontrolled: on Android a re-render pushing a stale `value` wiped text the keyboard had just entered.
            onChangeText={(value) => {
              name.current = value;
              setNameError(undefined);
            }}
            placeholder="Calendar name"
            // Android focuses by touch after the drawer page has entered.
            autoFocus={Platform.OS !== "android"}
            maxLength={CALENDAR_NAME_MAX_LENGTH}
            returnKeyType="done"
            onSubmitEditing={handleCreate}
            accessibilityLabel="Calendar name"
          />
        </SheetGroup>
        {nameError ? <SheetMessage tone="destructive" text={nameError} /> : null}
      </SheetSection>

      <SheetSection title="Color">
        <SheetGroup>
          <SheetGroupBlock>
            <ColorPicker selectedColor={color} onColorSelect={setColor} />
          </SheetGroupBlock>
        </SheetGroup>
      </SheetSection>

      <SheetSection footer="New events are added to your default calendar.">
        <SheetGroup>
          <SheetSwitchItem
            label="Default calendar"
            icon="star"
            value={isDefault}
            onValueChange={setIsDefault}
          />
        </SheetGroup>
      </SheetSection>

      <SheetButton
        label="Create calendar"
        onPress={handleCreate}
        pending={createCalendar.isPending}
      />
    </SheetScroll>
  );
}
