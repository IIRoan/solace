import { useState } from "react";
import { CalendarDays, Tag, X } from "lucide-react";
import { isMailInvitationStagingCalendar } from "@workspace/calendar-core";
import { getColorSwatchValue } from "@workspace/ui/components/calendar";
import { Input } from "@workspace/ui/components/ui/input";
import { cn } from "@workspace/ui/lib/utils";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/ui/select";
import { SimpleTooltip } from "@workspace/ui/components/ui/tooltip";
import type { RecentContactEntry } from "@workspace/calendar-core";
import { eventGuests, isReservedSystemEmail, normalizeParticipantEmail } from "@workspace/calendar-core";

import {
  getEnabledEmailReminderMinutes,
  getRecurringRuleSummary,
} from "@/lib/event-editor-view-model";
import { EventEditorDateTimeFields } from "./event-editor-datetime-fields";
import { EventEditorOptionalFields } from "./event-editor-optional-fields";
import { EventEditorReadView } from "./event-editor-read-view";
import { EventEditorRow } from "./event-editor-row";
import { QuickAddSuggestion } from "./quick-add-suggestion";
import { chipClass } from "./event-editor-styles";
import type { EventEditorBodyProps } from "./types";

export function EventEditorBody({
  answer = null,
  calendars,
  categories,
  desktop,
  eventForm,
  isViewMode,
  localSettings,
  onSubmit,
}: EventEditorBodyProps) {
  const [participantDraft, setParticipantDraft] = useState("");
  const [participantError, setParticipantError] = useState<string | null>(null);
  const selectableCalendars = calendars.filter(
    (calendar) =>
      !calendar.isSyncOnly && !isMailInvitationStagingCalendar(calendar),
  );
  const reminderMinutes = getEnabledEmailReminderMinutes(
    eventForm.eventNotifications ?? [],
  );
  const recurrenceSummary = eventForm.recurrenceRule
    ? getRecurringRuleSummary(eventForm.recurrenceRule)
    : "";
  const bodyClass = cn(
    "min-h-0 flex-1 overflow-y-auto [scrollbar-width:thin]",
    isViewMode
      ? "px-[26px] pt-3 pb-6 max-md:px-[22px] max-md:pt-2 max-md:pb-[calc(24px+env(safe-area-inset-bottom))]"
      : desktop
        ? "px-4 pt-1 pb-3"
        : "px-4 py-4",
  );
  const participantProfileByEmail = new Map(
    (eventForm.selectedEvent?.participants ?? []).map((participant) => [
      participant.email,
      participant,
    ]),
  );

  const participantItems = [...(eventForm.eventParticipants ?? [])]
    .map((participant) => ({
      ...participant,
      image: participantProfileByEmail.get(participant.email)?.image ?? null,
    }))
    .sort((left, right) => {
      const roleDiff =
        (left.role === "organizer" ? 0 : 1) -
        (right.role === "organizer" ? 0 : 1);
      if (roleDiff !== 0) {
        return roleDiff;
      }

      return (left.displayName || left.email).localeCompare(
        right.displayName || right.email,
        undefined,
        { sensitivity: "base" },
      );
    });

  function addParticipant() {
    const email = normalizeParticipantEmail(participantDraft);
    if (!email) {
      setParticipantError("Enter an email address first.");
      return;
    }

    if (!/^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$/.test(email)) {
      setParticipantError("Enter a valid email address.");
      return;
    }

    if (isReservedSystemEmail(email)) {
      setParticipantError(
        "System and administrative addresses can’t be invited. Enter a personal address.",
      );
      return;
    }

    if (participantItems.some((participant) => participant.email === email)) {
      setParticipantError("That participant is already invited.");
      return;
    }

    setParticipantError(null);
    setParticipantDraft("");
    eventForm.setEventParticipants([
      ...participantItems,
      {
        email,
        role: "attendee",
        status: "pending",
        invite: true,
      },
    ]);
  }

  function addParticipantFromSuggestion(entry: RecentContactEntry) {
    const email = normalizeParticipantEmail(entry.email);
    if (!email || isReservedSystemEmail(email)) {
      return;
    }

    if (!/^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$/.test(email)) {
      setParticipantError("Enter a valid email address.");
      return;
    }

    if (participantItems.some((participant) => participant.email === email)) {
      setParticipantError("That participant is already invited.");
      return;
    }

    setParticipantError(null);
    setParticipantDraft("");
    eventForm.setEventParticipants([
      ...participantItems,
      {
        email,
        displayName: entry.displayName?.trim() || undefined,
        role: "attendee",
        status: "pending",
        invite: true,
      },
    ]);
  }

  function removeParticipant(email: string) {
    eventForm.setEventParticipants(
      participantItems.filter((participant) => participant.email !== email),
    );
  }

  return (
    <div className={bodyClass}>
      {isViewMode ? (
        <EventEditorReadView
          answer={answer}
          categories={categories}
          eventForm={eventForm}
          guests={eventGuests({
            participants: participantItems,
            attendees: eventForm.selectedEvent?.attendees,
          })}
          recurrenceSummary={recurrenceSummary}
          reminderMinutes={reminderMinutes}
          settings={localSettings}
        />
      ) : (
        <div className="space-y-2.5">
          <Input
            value={eventForm.eventTitle}
            onChange={(event) => eventForm.setEventTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                onSubmit();
              }
            }}
            placeholder="Add title"
            aria-label="Event title"
            autoFocus={desktop && !eventForm.selectedEvent?.id}
            className="-mx-2 h-11 w-[calc(100%+1rem)] rounded-md border-0 bg-transparent px-2 text-xl font-semibold text-foreground shadow-none placeholder:text-muted-foreground hover:bg-hover/40 focus-visible:bg-hover/40"
          />
          {eventForm.selectedEvent?.id ? null : (
            <QuickAddSuggestion
              localSettings={localSettings}
              onApply={eventForm.applyQuickAdd}
              title={eventForm.eventTitle}
            />
          )}

          <EventEditorDateTimeFields
            desktop={desktop}
            eventForm={eventForm}
            localSettings={localSettings}
          />

          <EventEditorRow desktop={desktop} icon={CalendarDays} label="Calendar">
            <Select
              value={eventForm.eventCalendarId}
              onValueChange={eventForm.setEventCalendarId}
            >
              <SelectTrigger
                aria-label="Calendar"
                className={cn(chipClass(desktop), "w-auto max-w-full gap-2 [&>svg]:opacity-60")}
              >
                <SelectValue placeholder="Select calendar" />
              </SelectTrigger>
              <SelectContent>
                {selectableCalendars.map((calendar) => (
                  <SelectItem key={calendar.id} value={calendar.id}>
                    <div className="flex items-center gap-2">
                      <span
                        aria-hidden
                        className="size-[11px] rounded-[4px]"
                        style={{
                          backgroundColor: getColorSwatchValue(calendar.color),
                        }}
                      />
                      <span>{calendar.name}</span>
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </EventEditorRow>

          {categories.length > 0 || eventForm.eventCategoryId ? (
            <EventEditorRow desktop={desktop} icon={Tag} label="Category">
              <div className="flex items-center gap-1">
                <Select
                  value={eventForm.eventCategoryId}
                  onValueChange={eventForm.setEventCategoryId}
                >
                  <SelectTrigger
                    aria-label="Category"
                    className={cn(chipClass(desktop), "w-auto max-w-full gap-2 [&>svg]:opacity-60")}
                  >
                    <SelectValue placeholder="No category" />
                  </SelectTrigger>
                  <SelectContent>
                    {categories.map((category) => (
                      <SelectItem key={category.id} value={category.id}>
                        <div className="flex items-center gap-2">
                          <span
                            aria-hidden
                            className="size-[11px] rounded-[4px]"
                            style={{
                              backgroundColor: getColorSwatchValue(category.color),
                            }}
                          />
                          <span>{category.name}</span>
                        </div>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {eventForm.eventCategoryId ? (
                  <SimpleTooltip content="Remove category">
                    <button
                      type="button"
                      aria-label="Remove category"
                      onClick={() => eventForm.setEventCategoryId("")}
                      className="tap-target flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <X className="size-3.5" />
                    </button>
                  </SimpleTooltip>
                ) : null}
              </div>
            </EventEditorRow>
          ) : null}

          <EventEditorOptionalFields
            desktop={desktop}
            eventForm={eventForm}
            onAddParticipant={addParticipant}
            onAddParticipantFromSuggestion={addParticipantFromSuggestion}
            onParticipantDraftChange={(value) => {
              setParticipantDraft(value);
              if (participantError) {
                setParticipantError(null);
              }
            }}
            onRemoveParticipant={removeParticipant}
            participantDraft={participantDraft}
            participantError={participantError}
            participantItems={participantItems}
          />
        </div>
      )}
    </div>
  );
}
