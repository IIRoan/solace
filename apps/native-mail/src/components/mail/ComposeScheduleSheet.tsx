import { useState } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  firstScheduledSendTime,
  formatPickerDate,
  formatScheduledSendShortTime,
  getScheduledSendPresets,
  resolveMailSendHold,
  scheduledSendZoneNotice,
  scheduledSendLatest,
  parsedAddressesToEmails,
  validateComposeRecipients,
  shouldEncryptOutgoingMail,
  suggestScheduledSendTime,
  toHoldUntil,
  utcToPickerDate,
  wallClockToUtc,
  SCHEDULED_SEND_EXTERNAL_NOTICE,
  type TimeFormat,
} from "@workspace/calendar-core";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import { useUserTimeFormat } from "@workspace/native-core/hooks/use-user-time-format";
import { useUserTimezone } from "@workspace/native-core/hooks/use-user-timezone";
import {
  BottomSheet,
  BottomSheetFooter,
  BottomSheetHeader,
  BottomSheetTitle,
} from "@workspace/native-core/components/BottomSheet";
import { DateTimePickerSheet } from "@workspace/native-core/components/picker/DateTimePickerSheet";
import { formatPickerTime } from "@workspace/native-core/components/picker/time-wheel-utils";
import {
  SheetButton,
  SheetGroup,
  SheetItem,
  SheetMessage,
  SheetScroll,
  SheetSection,
} from "@workspace/native-core/components/sheet/SheetSections";

type ComposeScheduleSheetProps = {
  visible: boolean;
  runtime: MailRuntime | undefined;
  recipients: { to: string; cc: string; bcc: string };
  onSchedule: (sendAt: string) => void;
  onDismiss: () => void;
};

/** Send-later picker: presets plus a day and time in the user's zone, capped at 24 h when anyone is outside Solace. */
export function ComposeScheduleSheet({
  visible,
  runtime,
  recipients,
  onSchedule,
  onDismiss,
}: ComposeScheduleSheetProps) {
  const parsed = validateComposeRecipients(recipients);
  const emails = parsedAddressesToEmails([...parsed.to, ...parsed.cc, ...parsed.bcc]);
  const hasExternalRecipients =
    emails.length > 0 &&
    !shouldEncryptOutgoingMail(emails, runtime?.config.defaultDomain);
  const maxDelayedSendSeconds = runtime?.mailServerPolicy.maxDelayedSendSeconds ?? 0;
  const timezone = useUserTimezone();
  const timeFormat = useUserTimeFormat();
  const [openedAt] = useState(() => Date.now());
  const [first] = useState(() => firstScheduledSendTime(openedAt, timezone));
  const [day, setDay] = useState(first.day);
  const [pickedTime, setPickedTime] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);
  const policy = { maxDelayedSendSeconds };
  const latest = scheduledSendLatest(openedAt, policy, hasExternalRecipients);
  const time = pickedTime ?? suggestScheduledSendTime(day, first.time, latest, timezone);
  const presets = getScheduledSendPresets(new Date(openedAt), timezone, latest);

  const schedule = (sendAt: string, now: number) => {
    const resolved = resolveMailSendHold({ sendAt, undoSendSeconds: 0, policy, hasExternalRecipients, now });
    if (resolved.error) {
      setError(resolved.error);
      return;
    }
    setError(null);
    onDismiss();
    onSchedule(sendAt);
  };

  return (
    <BottomSheet visible={visible} onDismiss={onDismiss} snapPoints={[0.7]}>
      <BottomSheetHeader>
        <BottomSheetTitle>Schedule send</BottomSheetTitle>
      </BottomSheetHeader>
      <SheetScroll>
        {presets.length > 0 ? (
          <SheetGroup>
            {presets.map((preset) => (
              <SheetItem
                key={preset.label}
                icon="clock"
                label={preset.label}
                value={formatScheduledSendShortTime(preset.sendAt, timezone, timeFormat)}
                onPress={() => schedule(preset.sendAt, Date.now())}
              />
            ))}
          </SheetGroup>
        ) : null}
        <SheetSection
          title="Pick a time"
          footer={[scheduledSendZoneNotice(timezone), hasExternalRecipients && SCHEDULED_SEND_EXTERNAL_NOTICE]
            .filter(Boolean)
            .join(" ")}
        >
          <ScheduleTimeRows
            day={day}
            time={time}
            minDate={utcToPickerDate(new Date(openedAt), timezone)}
            maxDate={utcToPickerDate(new Date(latest), timezone)}
            timeFormat={timeFormat}
            onDayChange={(picked) => {
              setDay(picked);
              setError(null);
            }}
            onTimeChange={(picked) => {
              setPickedTime(picked);
              setError(null);
            }}
          />
          {error ? <SheetMessage text={error} tone="destructive" /> : null}
        </SheetSection>
      </SheetScroll>
      <BottomSheetFooter>
        <SheetButton label="Set time" onPress={() => schedule(toHoldUntil(wallClockToUtc(day, time.getHours(), time.getMinutes(), timezone)), Date.now())} />
      </BottomSheetFooter>
    </BottomSheet>
  );
}

/** The picked day and time as two rows, each opening its picker in a drawer. */
function ScheduleTimeRows({
  day,
  time,
  minDate,
  maxDate,
  timeFormat,
  onDayChange,
  onTimeChange,
}: {
  day: Date;
  time: Date;
  minDate: Date;
  maxDate: Date;
  timeFormat: TimeFormat;
  onDayChange: (day: Date) => void;
  onTimeChange: (time: Date) => void;
}) {
  const insets = useSafeAreaInsets();
  const [mode, setMode] = useState<"day" | "time">("day");
  const [open, setOpen] = useState(false);
  const openPicker = (next: "day" | "time") => {
    setMode(next);
    setOpen(true);
  };
  return (
    <>
      <SheetGroup>
        <SheetItem icon="calendar" label="Day" value={formatPickerDate(day, "EEE, MMM d")} chevron onPress={() => openPicker("day")} />
        <SheetItem icon="clock" label="Time" value={formatPickerTime(time, timeFormat)} chevron onPress={() => openPicker("time")} />
      </SheetGroup>
      <DateTimePickerSheet
        visible={open}
        mode={mode}
        title={mode === "day" ? "Day" : "Time"}
        value={mode === "day" ? day : time}
        minDate={minDate}
        maxDate={maxDate}
        timeFormat={timeFormat}
        bottomInset={insets.bottom}
        onPickDay={(picked) => {
          onDayChange(picked);
          setOpen(false);
        }}
        onPickTime={onTimeChange}
        onClose={() => setOpen(false)}
      />
    </>
  );
}
