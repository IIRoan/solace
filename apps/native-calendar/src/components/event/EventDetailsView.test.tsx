/** @jest-environment jsdom */

import React, { act, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { CalendarEvent } from "@workspace/calendar-core";
import { nativeLightTheme } from "@workspace/design-tokens";
import { EventDetailsView } from "./EventDetailsView";
import { EventSheetHeader } from "./EventSheetHeader";
import { createEventSheetStyles } from "./event-sheet-styles";
import { resolveEventSheetViewActions } from "./event-sheet-view-actions";

let mockNow: Date;
jest.mock("@/components/calendar/useCurrentDateTime", () => ({
  useCurrentDateTime: () => mockNow,
}));
jest.mock("react-native", () => ({
  ActivityIndicator: () => null,
  Alert: { alert: jest.fn() },
  StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
  View: ({
    children,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
  }) => <div aria-label={accessibilityLabel}>{children}</div>,
  Text: ({ children, testID }: { children: ReactNode; testID?: string }) => (
    <span data-testid={testID}>{children}</span>
  ),
  Pressable: ({
    accessibilityLabel,
    accessibilityState,
    children,
    disabled,
    onPress,
  }: {
    accessibilityLabel?: string;
    accessibilityState?: { selected?: boolean };
    children?: ReactNode;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button
      type="button"
      aria-label={accessibilityLabel}
      aria-pressed={accessibilityState?.selected}
      disabled={disabled}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));
jest.mock("@expo/vector-icons", () => ({ Feather: () => null }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
jest.mock("@workspace/native-core/providers/ThemeProvider", () => ({
  useTheme: () => ({
    theme: jest.requireActual("@workspace/design-tokens").nativeLightTheme,
  }),
}));
jest.mock("@workspace/native-core/components/BottomSheet", () => ({
  BottomSheetClose: () => null,
  BottomSheetHeader: ({ children }: { children: ReactNode }) => children,
  BottomSheetScrollView: ({ children }: { children: ReactNode }) => children,
}));
jest.mock("@workspace/native-core/components/IdentityAvatar", () => ({
  IdentityAvatar: () => null,
}));
jest.mock("@workspace/native-core/lib/open-external-link", () => ({
  openExternalLink: jest.fn(),
}));

const NOW = new Date("2026-12-03T13:20:00.000Z");
const styles = createEventSheetStyles(nativeLightTheme);
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mockNow = NOW;
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
});

function makeEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: "event-1",
    title: "Design review",
    start: new Date("2026-12-03T14:00:00.000Z"),
    end: new Date("2026-12-03T15:15:00.000Z"),
    allDay: false,
    calendarId: "calendar-1",
    userId: "user-1",
    createdAt: NOW,
    updatedAt: NOW,
    encryptionState: "encrypted",
    ...overrides,
  } as CalendarEvent;
}

const INVITATION = makeEvent({
  canEdit: false,
  accessRole: "participant",
  participants: [
    {
      id: "participant-1",
      eventId: "event-1",
      userId: "user-2",
      email: "organizer@example.com",
      displayName: "Robin",
      role: "organizer",
      status: "accepted",
    },
    {
      id: "participant-2",
      eventId: "event-1",
      userId: "user-1",
      email: "me@example.com",
      role: "attendee",
      status: "tentative",
    },
  ],
} as Partial<CalendarEvent>);

function renderDetails(
  event: CalendarEvent,
  props: Partial<ComponentProps<typeof EventDetailsView>> = {},
) {
  act(() =>
    root.render(
      <EventDetailsView
        event={event}
        styles={styles}
        resolvedTimezone="Europe/Amsterdam"
        timeFormat="24h"
        recurrenceLabel={null}
        categoryInfo={null}
        eventReminders={[]}
        serverErrors={[]}
        viewActions={resolveEventSheetViewActions(event)}
        isPending={false}
        exporting={false}
        onRespond={jest.fn()}
        onDuplicate={jest.fn()}
        onExport={jest.fn()}
        {...props}
      />,
    ),
  );
}

function button(label: string) {
  return container.querySelector<HTMLButtonElement>(
    `button[aria-label="${label}"]`,
  );
}

describe("EventDetailsView", () => {
  it("counts down to an event that starts soon, until it ends", () => {
    renderDetails(makeEvent());
    expect(container.textContent).toContain("in 40 minutes");
    mockNow = new Date("2026-12-03T14:30:00.000Z");
    renderDetails(makeEvent());
    expect(container.textContent).toContain("now");
    mockNow = new Date("2026-12-03T15:15:00.000Z");
    renderDetails(makeEvent());
    expect(container.textContent).not.toContain("now");
  });

  it.each([
    ["all-day", { allDay: true }],
    ["cancelled", { isCancelled: true }],
  ])("shows no countdown on an %s event", (_kind, overrides) => {
    renderDetails(makeEvent(overrides as Partial<CalendarEvent>));
    expect(container.textContent).not.toContain("in 40 minutes");
  });

  it("lists the people an imported file named", () => {
    renderDetails(
      makeEvent({
        attendees: [
          { email: "host@example.org", displayName: "Host", role: "organizer", status: "accepted" },
          { email: "guest@example.org", role: "attendee", status: "pending" },
        ],
      }),
    );
    expect(container.textContent).toContain("Guests · 2");
    expect(container.textContent).toContain("guest@example.org");
  });

  it("answers an invitation and marks the current answer", () => {
    const onRespond = jest.fn();
    renderDetails(INVITATION, { onRespond });
    expect(button("Maybe")?.getAttribute("aria-pressed")).toBe("true");
    expect(button("Going")?.getAttribute("aria-pressed")).toBe("false");
    for (const label of ["Going", "Maybe", "No"]) {
      act(() => button(label)?.click());
    }
    expect(onRespond.mock.calls).toEqual([
      ["accepted"],
      ["tentative"],
      ["declined"],
    ]);
  });

  it("blocks answers while a change is being saved", () => {
    const onRespond = jest.fn();
    renderDetails(INVITATION, { onRespond, isPending: true });
    act(() => button("Going")?.click());
    expect(onRespond).not.toHaveBeenCalled();
  });

  it("offers no answer on the user's own event", () => {
    renderDetails(makeEvent());
    expect(button("Going")).toBeNull();
  });

  it("lists guests with their reply", () => {
    renderDetails(INVITATION);
    expect(
      container.querySelector(
        '[aria-label="Robin, Organizer · organizer@example.com, Going"]',
      ),
    ).not.toBeNull();
    expect(
      container.querySelector('[aria-label="me@example.com, Maybe"]'),
    ).not.toBeNull();
  });

  it("keeps duplicate and export reachable, and hides them when unavailable", () => {
    const onDuplicate = jest.fn();
    const onExport = jest.fn();
    renderDetails(makeEvent(), { onDuplicate, onExport });
    act(() => button("Duplicate event")?.click());
    act(() => button("Export .ics")?.click());
    expect(onDuplicate).toHaveBeenCalledTimes(1);
    expect(onExport).toHaveBeenCalledTimes(1);

    renderDetails(makeEvent(), { exporting: true });
    expect(button("Export .ics")?.disabled).toBe(true);

    renderDetails(makeEvent(), { onDuplicate: null, onExport: null });
    expect(button("Duplicate event")).toBeNull();
    expect(button("Export .ics")).toBeNull();
  });
});

describe("EventSheetHeader", () => {
  function renderHeader(
    props: Partial<ComponentProps<typeof EventSheetHeader>> = {},
  ) {
    act(() =>
      root.render(
        <EventSheetHeader
          styles={styles}
          editing={false}
          isCreate={false}
          isPending={false}
          calendar={{ name: "Work", color: "blue" }}
          viewActions={resolveEventSheetViewActions(makeEvent())}
          onCancel={jest.fn()}
          onSave={jest.fn()}
          onEdit={jest.fn()}
          onDelete={jest.fn()}
          onClose={jest.fn()}
          {...props}
        />,
      ),
    );
  }

  it("names the calendar and runs edit, delete and close", () => {
    const onEdit = jest.fn();
    const onDelete = jest.fn();
    const onClose = jest.fn();
    renderHeader({ onEdit, onDelete, onClose });
    expect(container.textContent).toContain("Work");
    act(() => button("Edit")?.click());
    act(() => button("Delete")?.click());
    act(() => button("Close")?.click());
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("only closes before the event has loaded", () => {
    renderHeader({
      calendar: null,
      viewActions: resolveEventSheetViewActions(null),
    });
    expect(button("Edit")).toBeNull();
    expect(button("Delete")).toBeNull();
    expect(button("Close")).not.toBeNull();
  });

  it("saves while editing", () => {
    const onSave = jest.fn();
    renderHeader({ editing: true, onSave });
    expect(button("Edit")).toBeNull();
    act(() => button("Save")?.click());
    expect(onSave).toHaveBeenCalledTimes(1);
  });
});
