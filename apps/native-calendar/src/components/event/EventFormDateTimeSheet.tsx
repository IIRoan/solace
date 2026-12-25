import type { TimeFormat } from "@workspace/calendar-core";
import { DateTimePickerSheet } from "@workspace/native-core/components/picker/DateTimePickerSheet";
import type { DateTimeTarget } from "./use-event-form-state";

const DATE_TIME_TITLES: Record<DateTimeTarget, string> = {
  "start-date": "Start date",
  "start-time": "Start time",
  "end-date": "End date",
  "end-time": "End time",
};

export function EventFormDateTimeSheet({
  visible,
  target,
  startWallClock,
  endWallClock,
  timeFormat,
  bottomInset,
  onClose,
  onStartDate,
  onEndDate,
  onStartTime,
  onEndTime,
}: {
  visible: boolean;
  target: DateTimeTarget;
  startWallClock: Date;
  endWallClock: Date;
  timeFormat: TimeFormat;
  bottomInset: number;
  onClose: () => void;
  onStartDate: (date: Date) => void;
  onEndDate: (date: Date) => void;
  onStartTime: (time: Date) => void;
  onEndTime: (time: Date) => void;
}) {
  const isStart = target === "start-date" || target === "start-time";
  const isDate = target === "start-date" || target === "end-date";
  return (
    <DateTimePickerSheet
      visible={visible}
      mode={isDate ? "day" : "time"}
      title={DATE_TIME_TITLES[target]}
      value={isStart ? startWallClock : endWallClock}
      minDate={isStart ? undefined : startWallClock}
      timeFormat={timeFormat}
      bottomInset={bottomInset}
      onPickDay={isStart ? onStartDate : onEndDate}
      onPickTime={isStart ? onStartTime : onEndTime}
      onClose={onClose}
    />
  );
}
