import type { Calendar } from "@workspace/calendar-core";
import {
  getColorSwatchValue,
  useCalendarContext,
} from "@workspace/ui/components/calendar";
import { ChevronRight, Eye, EyeOff, Globe, Plus } from "lucide-react";
import { useSharedCalendarData } from "@/components/calendar-data-provider";
import { partitionCalendarsByKind } from "@/lib/calendar-ui-helpers";
import {
  PaletteEmptyState,
  PaletteNavRow,
  PaletteSection,
  PaletteView,
} from "../command-palette/palette-ui";
import { PALETTE_ROW_CLASS } from "../command-palette/palette-styles";

function ownedCalendarSubtitle(calendar: Calendar) {
  if (calendar.isSyncOnly) return "Synced (read-only)";
  if (calendar.isDefault) return "Default";
  return null;
}

function CalendarRow({
  calendar,
  subtitle,
  onOpen,
}: {
  calendar: Calendar;
  subtitle: string | null;
  onOpen: () => void;
}) {
  const { toggleCalendarVisibility, isCalendarVisible } = useCalendarContext();
  const isVisible = isCalendarVisible(calendar.id);
  return (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        onClick={onOpen}
        className={`${PALETTE_ROW_CLASS} flex-1 min-w-0`}
      >
        <span className="flex size-5 shrink-0 items-center justify-center">
          <span
            className="size-3 rounded-full"
            style={{ backgroundColor: getColorSwatchValue(calendar.color) }}
          />
        </span>
        <div className="flex-1 min-w-0">
          <div className="truncate text-[14px] leading-[1.35] font-medium text-foreground">
            {calendar.name}
          </div>
          {subtitle ? (
            <div className="mt-0.5 text-[13px] leading-[1.35] text-muted-foreground">
              {subtitle}
            </div>
          ) : null}
        </div>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground/60" />
      </button>
      <button
        type="button"
        onClick={() => toggleCalendarVisibility(calendar.id)}
        aria-label={
          isVisible ? `Hide ${calendar.name}` : `Show ${calendar.name}`
        }
        className="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-[8px] bg-muted text-muted-foreground ring-1 ring-inset ring-border outline-none transition-colors hover:bg-foreground/[0.08] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-foreground/[0.12] md:size-[30px]"
      >
        {isVisible ? (
          <Eye className="size-3.5" strokeWidth={2} />
        ) : (
          <EyeOff className="size-3.5" strokeWidth={2} />
        )}
      </button>
    </div>
  );
}

function ExternalCalendarSection({
  title,
  subtitle,
  calendars,
  onGoToSubscriptions,
}: {
  title: string;
  subtitle: string;
  calendars: Calendar[];
  onGoToSubscriptions: (calendarId?: string) => void;
}) {
  if (calendars.length === 0) return null;
  return (
    <PaletteSection label={title}>
      {calendars.map((calendar) => (
        <CalendarRow
          key={calendar.id}
          calendar={calendar}
          subtitle={subtitle}
          onOpen={() => onGoToSubscriptions(calendar.id)}
        />
      ))}
    </PaletteSection>
  );
}

export function CalendarListView({
  onBack,
  onCreate,
  onEdit,
  onGoToSubscriptions,
}: {
  onBack: () => void;
  onCreate: () => void;
  onEdit: (calendar: Calendar) => void;
  onGoToSubscriptions: (calendarId?: string) => void;
}) {
  const { calendars } = useSharedCalendarData();
  const { ownedCalendars, publicCalendars, subscribedCalendars } =
    partitionCalendarsByKind(calendars);
  return (
    <PaletteView
      title="Calendars and feeds"
      subtitle="Create calendars, manage feeds, and import or export .ics files."
      onBack={onBack}
    >
      <PaletteSection label="Actions">
        <PaletteNavRow
          icon={Plus}
          label="Create New Calendar"
          onClick={onCreate}
        />
        <PaletteNavRow
          icon={Globe}
          label="Public & External Feeds"
          onClick={() => onGoToSubscriptions()}
        />
      </PaletteSection>

      <PaletteSection label="Your Calendars">
        {ownedCalendars.length === 0 ? (
          <PaletteEmptyState>No calendars yet.</PaletteEmptyState>
        ) : (
          ownedCalendars.map((calendar) => (
            <CalendarRow
              key={calendar.id}
              calendar={calendar}
              subtitle={ownedCalendarSubtitle(calendar)}
              onOpen={() =>
                calendar.isSyncOnly
                  ? onGoToSubscriptions(calendar.id)
                  : onEdit(calendar)
              }
            />
          ))
        )}
      </PaletteSection>

      <ExternalCalendarSection
        title="Public Calendars"
        subtitle="Public holiday calendar"
        calendars={publicCalendars}
        onGoToSubscriptions={onGoToSubscriptions}
      />
      <ExternalCalendarSection
        title="Subscribed Calendars"
        subtitle="External subscription"
        calendars={subscribedCalendars}
        onGoToSubscriptions={onGoToSubscriptions}
      />
    </PaletteView>
  );
}
