import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  EVENT_CONTENT_UNAVAILABLE_MESSAGE,
  findEventCallLink,
  formatEventCountdown,
  formatParticipantStatus,
  formatReminderShort,
  getEventLinkLabel,
  getEventLocationMapQuery,
  hasOptionalEventParticipants,
  isCancelledCalendarEvent,
  splitEventDescription,
  type CalendarEvent,
  type EventTextRun,
  type InvitationResponseStatus,
  type TimeFormat,
} from "@workspace/calendar-core";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { BottomSheetScrollView } from "@workspace/native-core/components/BottomSheet";
import { IdentityAvatar } from "@workspace/native-core/components/IdentityAvatar";
import { openExternalLink } from "@workspace/native-core/lib/open-external-link";
import { resolveCalendarSwatchColor } from "@/lib/calendar-color-utils";
import { EncryptionStatusIcon } from "@/components/calendar/EncryptionStatusIcon";
import { useCurrentDateTime } from "@/components/calendar/useCurrentDateTime";
import { EventInvitationAnswer } from "./EventInvitationAnswer";
import { FormErrorList } from "./FormErrorList";
import {
  formatEventDate,
  formatEventTime,
} from "./event-detail-utils";
import type { EventSheetStyles } from "./event-sheet-styles";
import type { EventSheetViewActions } from "./event-sheet-view-actions";

type FeatherName = keyof typeof Feather.glyphMap;

function renderRuns(runs: EventTextRun[], linkStyle: EventSheetStyles["viewLink"]): ReactNode[] {
  const parts: ReactNode[] = [];
  // Runs only grow the offset, so it keys each link uniquely within its line.
  let offset = 0;
  for (const run of runs) {
    if (run.kind === "text") {
      parts.push(run.text);
      offset += run.text.length;
      continue;
    }
    const label = run.label ?? getEventLinkLabel(run.url);
    parts.push(
      <Text
        key={offset}
        style={linkStyle}
        onPress={() => openExternalLink(run.url)}
        accessibilityRole="link"
        accessibilityHint={`Opens ${getEventLinkLabel(run.url)}`}
      >
        {label}
      </Text>,
    );
    offset += run.url.length;
  }
  return parts;
}

function EventDescriptionText({
  description,
  styles,
}: {
  description: string;
  styles: EventSheetStyles;
}) {
  return (
    <Text style={styles.rowText}>
      {splitEventDescription(description).map(({ key, runs }, index) => (
        <Text key={key}>
          {index > 0 ? "\n" : ""}
          {renderRuns(runs, styles.viewLink)}
        </Text>
      ))}
    </Text>
  );
}

function DetailRow({
  icon,
  color,
  styles,
  children,
}: {
  icon: FeatherName;
  color?: string;
  styles: EventSheetStyles;
  children: ReactNode;
}) {
  const { theme } = useTheme();
  return (
    <View style={styles.detailRow}>
      <View
        style={styles.detailIcon}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Feather
          name={icon}
          size={19}
          color={color ?? theme.colors.mutedForeground}
        />
      </View>
      <View style={styles.detailBody}>{children}</View>
    </View>
  );
}

function ActionRow({
  icon,
  label,
  disabled,
  styles,
  onPress,
}: {
  icon: FeatherName;
  label: string;
  disabled: boolean;
  styles: EventSheetStyles;
  onPress: () => void;
}) {
  const { theme } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.actionRow,
        (pressed || disabled) && styles.dimmed,
      ]}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
    >
      <View style={styles.detailIcon}>
        <Feather name={icon} size={19} color={theme.colors.mutedForeground} />
      </View>
      <Text style={styles.rowText}>{label}</Text>
    </Pressable>
  );
}

function EventWhen({
  event,
  timezone,
  timeFormat,
  cancelled,
  styles,
}: {
  event: CalendarEvent;
  timezone: string;
  timeFormat: TimeFormat;
  cancelled: boolean;
  styles: EventSheetStyles;
}) {
  const now = useCurrentDateTime();
  const countdown =
    event.allDay || cancelled
      ? null
      : formatEventCountdown(new Date(event.start), new Date(event.end), now);
  return (
    <>
      <Text style={styles.whenText}>
        {formatEventDate(event, timezone, now)}
      </Text>
      <View style={styles.timeRow}>
        <Text style={styles.whenText}>
          {formatEventTime(event, timezone, timeFormat)}
        </Text>
        {countdown ? <Text style={styles.countdown}>{countdown}</Text> : null}
      </View>
    </>
  );
}

type EventGuest = NonNullable<CalendarEvent["participants"]>[number];

function GuestRow({
  guest,
  styles,
}: {
  guest: EventGuest;
  styles: EventSheetStyles;
}) {
  const organizer = guest.role === "organizer";
  const name = guest.displayName || guest.email;
  const detail = [
    organizer ? "Organizer" : null,
    name === guest.email ? null : guest.email,
  ]
    .filter(Boolean)
    .join(" · ");
  const status =
    organizer && guest.status === "pending"
      ? null
      : formatParticipantStatus(guest.status);
  return (
    <View
      style={styles.guestRow}
      accessible
      accessibilityLabel={[name, detail, status].filter(Boolean).join(", ")}
    >
      <IdentityAvatar
        email={guest.email}
        name={guest.displayName}
        src={guest.image}
        size={34}
      />
      <View style={styles.detailBody}>
        <Text style={styles.rowText} numberOfLines={1}>
          {name}
        </Text>
        {detail ? (
          <Text style={styles.mutedText} numberOfLines={1}>
            {detail}
          </Text>
        ) : null}
      </View>
      {status ? <Text style={styles.mutedText}>{status}</Text> : null}
    </View>
  );
}

function CancelledRow({ styles }: { styles: EventSheetStyles }) {
  const { theme } = useTheme();
  return (
    <DetailRow
      icon="alert-triangle"
      color={theme.colors.destructive}
      styles={styles}
    >
      <Text style={styles.cancelledTitle}>Cancelled event</Text>
      <Text style={styles.mutedText}>
        The organiser cancelled this event. It stays on your calendar until you
        remove it.
      </Text>
    </DetailRow>
  );
}

function CallRow({ link, styles }: { link: string; styles: EventSheetStyles }) {
  const label = getEventLinkLabel(link);
  return (
    <DetailRow icon="video" styles={styles}>
      <View style={styles.callRow}>
        <Text style={[styles.rowText, styles.detailBody]} numberOfLines={1}>
          {label}
        </Text>
        <Pressable
          onPress={() => openExternalLink(link)}
          style={({ pressed }) => [
            styles.joinButton,
            pressed && styles.pressedScale,
          ]}
          accessibilityRole="link"
          accessibilityLabel={`Join video call on ${label}`}
        >
          <Text style={styles.joinButtonText}>Join</Text>
        </Pressable>
      </View>
    </DetailRow>
  );
}

function LocationRow({
  location,
  styles,
}: {
  location: string;
  styles: EventSheetStyles;
}) {
  const mapQuery = getEventLocationMapQuery(location);
  return (
    <DetailRow icon="map-pin" styles={styles}>
      <Text style={styles.rowText}>{location}</Text>
      {mapQuery ? (
        <Pressable
          onPress={() =>
            openExternalLink(
              `https://maps.apple.com/?q=${encodeURIComponent(mapQuery)}`,
            )
          }
          hitSlop={10}
          style={({ pressed }) => [styles.mapLink, pressed && styles.dimmed]}
          accessibilityRole="link"
          accessibilityLabel="Open location in Maps"
        >
          <Text style={styles.viewLink}>Open in Maps</Text>
        </Pressable>
      ) : null}
    </DetailRow>
  );
}

function CategoryRow({
  category,
  styles,
}: {
  category: { name: string; color: string };
  styles: EventSheetStyles;
}) {
  const { theme } = useTheme();
  return (
    <DetailRow icon="tag" styles={styles}>
      <View style={styles.calendarName}>
        <View
          style={[
            styles.calendarSquare,
            {
              backgroundColor: resolveCalendarSwatchColor(category.color, theme),
            },
          ]}
        />
        <Text style={styles.rowText} numberOfLines={1}>
          {category.name}
        </Text>
      </View>
    </DetailRow>
  );
}

function GuestList({
  event,
  styles,
}: {
  event: CalendarEvent;
  styles: EventSheetStyles;
}) {
  if (!event.participants || !hasOptionalEventParticipants(event.participants)) {
    return null;
  }
  return (
    <View style={styles.guests}>
      <Text style={styles.sectionTitle} accessibilityRole="header">
        {`Guests · ${event.participants.length}`}
      </Text>
      {event.participants.map((guest) => (
        <GuestRow key={guest.id} guest={guest} styles={styles} />
      ))}
    </View>
  );
}

function DetailRows({
  event,
  recurrenceLabel,
  reminders,
  category,
  styles,
}: {
  event: CalendarEvent;
  recurrenceLabel: string | null;
  reminders: number[];
  category: { name: string; color: string } | null;
  styles: EventSheetStyles;
}) {
  const cancelled = isCancelledCalendarEvent(event);
  const callLink = cancelled ? null : findEventCallLink(event);
  return (
    <View style={styles.viewRows}>
      {cancelled ? <CancelledRow styles={styles} /> : null}

      {callLink ? <CallRow link={callLink} styles={styles} /> : null}

      {event.location ? (
        <LocationRow location={event.location} styles={styles} />
      ) : null}

      {recurrenceLabel ? (
        <DetailRow icon="repeat" styles={styles}>
          <Text style={styles.rowText}>{recurrenceLabel}</Text>
        </DetailRow>
      ) : null}

      {reminders.length > 0 ? (
        <DetailRow icon="bell" styles={styles}>
          <Text style={styles.rowText}>
            {reminders
              .map((minutes) => `${formatReminderShort(minutes)} before`)
              .join(", ")}
          </Text>
        </DetailRow>
      ) : null}

      {category ? (
        <CategoryRow category={category} styles={styles} />
      ) : null}

      {event.description ? (
        <DetailRow icon="align-left" styles={styles}>
          <EventDescriptionText
            description={event.description}
            styles={styles}
          />
        </DetailRow>
      ) : null}
    </View>
  );
}

export function EventDetailsView({
  event,
  styles,
  resolvedTimezone,
  timeFormat,
  recurrenceLabel,
  categoryInfo,
  eventReminders,
  serverErrors,
  viewActions,
  isPending,
  exporting,
  onRespond,
  onDuplicate,
  onExport,
}: {
  event: CalendarEvent;
  styles: EventSheetStyles;
  resolvedTimezone: string;
  timeFormat: TimeFormat;
  recurrenceLabel: string | null;
  categoryInfo: { name: string; color: string } | null;
  eventReminders: number[];
  serverErrors: string[];
  viewActions: EventSheetViewActions;
  isPending: boolean;
  exporting: boolean;
  onRespond: (status: InvitationResponseStatus) => void;
  /** Null hides the action. */
  onDuplicate: (() => void) | null;
  /** Null hides the action. */
  onExport: (() => void) | null;
}) {
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();
  const cancelled = isCancelledCalendarEvent(event);
  return (
    <BottomSheetScrollView
      style={styles.viewScroll}
      contentContainerStyle={[
        styles.viewBody,
        { paddingBottom: insets.bottom + theme.spacing["6"] },
      ]}
      showsVerticalScrollIndicator={false}
      bounces={false}
      overScrollMode="never"
    >
      <View style={styles.viewTitleRow}>
        <Text
          testID="event-details-title"
          style={[
            styles.viewEventTitle,
            cancelled && styles.viewEventTitleCancelled,
          ]}
          accessibilityRole="header"
        >
          {event.title || "Untitled event"}
        </Text>
        <EncryptionStatusIcon
          item={event}
          color={theme.colors.mutedForeground}
          size={16}
        />
      </View>
      <EventWhen
        event={event}
        timezone={resolvedTimezone}
        timeFormat={timeFormat}
        cancelled={cancelled}
        styles={styles}
      />
      {event.isSynced ? (
        <Text style={styles.viewHint}>
          Synced from an external calendar (view only)
        </Text>
      ) : null}
      {event.contentUnavailable ? (
        <Text style={styles.viewHint}>{EVENT_CONTENT_UNAVAILABLE_MESSAGE}</Text>
      ) : null}

      {viewActions.showInvitationActions ? (
        <EventInvitationAnswer
          styles={styles}
          status={viewActions.invitationStatus}
          disabled={isPending}
          onRespond={onRespond}
        />
      ) : null}

      <DetailRows
        event={event}
        recurrenceLabel={recurrenceLabel}
        reminders={eventReminders}
        category={categoryInfo}
        styles={styles}
      />

      <GuestList event={event} styles={styles} />

      <View style={styles.actionRows}>
        {onDuplicate ? (
          <ActionRow
            icon="copy"
            label="Duplicate event"
            disabled={isPending}
            styles={styles}
            onPress={onDuplicate}
          />
        ) : null}
        {onExport ? (
          <ActionRow
            icon="share"
            label="Export .ics"
            disabled={exporting}
            styles={styles}
            onPress={onExport}
          />
        ) : null}
      </View>

      <FormErrorList errors={serverErrors} styles={styles} />
    </BottomSheetScrollView>
  );
}
