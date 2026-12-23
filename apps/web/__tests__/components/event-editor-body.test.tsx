/** @jest-environment jsdom */

import React, { act } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("@workspace/ui/components/calendar", () => ({
  NotificationManager: () => null,
  formatEventDescription: (value: string) => value,
  getColorSwatchValue: () => "#3b82f6",
}));

jest.mock("@workspace/ui/components/ui/identity-avatar", () => ({
  IdentityAvatar: ({ email }: { email?: string }) => (
    <div data-testid="identity-avatar">{email}</div>
  ),
}));
jest.mock("@/components/solace-avatar", () => ({
  SolaceAvatar: ({ email }: { email?: string }) => (
    <div data-testid="solace-avatar">{email}</div>
  ),
}));
jest.mock("@/hooks/use-solace-profile-image", () => ({
  useSolaceProfileImage: () => null,
}));
jest.mock("@workspace/ui/components/ui/avatar", () => ({
  Avatar: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AvatarImage: ({ alt }: { alt?: string }) => <div aria-label={alt} />,
  AvatarFallback: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
}));

jest.mock("@workspace/ui/components/ui/calendar", () => ({
  Calendar: () => null,
}));
jest.mock("@workspace/ui/components/ui/button", () => ({
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
}));
jest.mock("@workspace/ui/components/ui/checkbox", () => ({
  Checkbox: () => null,
}));
jest.mock("@workspace/ui/components/ui/drawer", () => ({
  Drawer: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DrawerContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DrawerTitle: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DrawerTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock("@workspace/ui/components/ui/input", () => ({
  Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
}));
jest.mock("@workspace/ui/components/ui/label", () => ({
  Label: ({ children }: { children: React.ReactNode }) => <label>{children}</label>,
}));
jest.mock("@workspace/ui/components/ui/popover", () => ({
  Popover: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PopoverContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PopoverTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock("@workspace/ui/components/ui/select", () => ({
  Select: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectValue: () => null,
}));
jest.mock("@workspace/ui/components/ui/switch", () => ({
  Switch: () => null,
}));
jest.mock("@workspace/ui/components/ui/textarea", () => ({
  Textarea: (props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) => (
    <textarea {...props} />
  ),
}));
jest.mock("@workspace/ui/components/ui/autocompletetimepicker", () => ({
  ShadcnAutocomleteTimePicker: () => null,
}));
jest.mock("@workspace/ui/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuContent: () => null,
  DropdownMenuItem: () => null,
  DropdownMenuSeparator: () => null,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock("@/components/mail/recipient-suggest-input", () => ({
  RecipientSuggestInput: ({
    id,
    placeholder,
  }: {
    id?: string;
    placeholder?: string;
  }) => <input id={id} placeholder={placeholder} />,
}));
jest.mock("@workspace/ui/hooks/use-mobile", () => ({
  useIsMobile: () => false,
}));
jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));

jest.mock("@/components/command-palette/recurring-event-form", () => ({
  RecurringEventForm: () => null,
}));
jest.mock("@/lib/event-propagation", () => ({
  stopEventPropagation: () => undefined,
}));
jest.mock("@/lib/event-editor-view-model", () => ({
  formatReminderMinutes: (value: number) => `${value} minutes`,
  getEnabledEmailReminderMinutes: () => [],
  getRecurringRuleSummary: () => "Every week",
}));

import { EventEditorBody } from "@/components/event-editor/event-editor-body";

let container: HTMLDivElement;
let root: Root;

describe("EventEditorBody", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it.each([true, false])("renders event details (desktop: %s)", async (desktop) => {
    await act(async () => {
      root.render(
        <EventEditorBody
          categories={[]}
          calendars={[
            {
              id: "cal-1",
              name: "Primary",
              color: "blue",
              kind: "owned",
              isPublic: false,
              isVisible: true,
              isDefault: true,
              isSyncOnly: false,
              userId: "user-1",
              createdAt: new Date("2026-05-27T09:00:00.000Z"),
              updatedAt: new Date("2026-05-27T09:00:00.000Z"),
            },
          ]}
          desktop={desktop}
          isViewMode={true}
          localSettings={{ timeFormat: "24h" } as any}
          onSubmit={() => {}}
          eventForm={
            {
              eventAllDay: false,
              eventCalendarId: "cal-1",
              eventDescription: "",
              eventEndDate: new Date("2026-05-27T11:00:00.000Z"),
              eventEndTime: "11:00",
              eventLocation: "",
              eventNotifications: [],
              eventParticipants: [
                {
                  email: "owner@example.com",
                  displayName: "Owner",
                  role: "organizer",
                  status: "accepted",
                },
                {
                  email: "teammate@example.com",
                  displayName: "Teammate",
                  role: "attendee",
                  status: "pending",
                },
              ],
              eventStartDate: new Date("2026-05-27T10:00:00.000Z"),
              eventStartTime: "10:00",
              eventTitle: "Planning sync",
              eventViewMode: "view",
              isRecurring: false,
              notificationsLoading: false,
              recurrenceRule: null,
              selectedEvent: {
                id: "event-1",
                calendarId: "cal-1",
                title: "Planning sync",
                start: new Date("2026-05-27T10:00:00.000Z"),
                end: new Date("2026-05-27T11:00:00.000Z"),
                userId: "user-1",
                createdAt: new Date("2026-05-27T09:00:00.000Z"),
                updatedAt: new Date("2026-05-27T09:00:00.000Z"),
                participants: [
                  {
                    id: "participant-1",
                    eventId: "event-1",
                    email: "owner@example.com",
                    displayName: "Owner",
                    role: "organizer",
                    status: "accepted",
                    image: "https://example.com/owner.png",
                  },
                  {
                    id: "participant-2",
                    eventId: "event-1",
                    email: "teammate@example.com",
                    displayName: "Teammate",
                    role: "attendee",
                    status: "pending",
                  },
                ],
                attendees: [
                  {
                    email: "imported@example.org",
                    displayName: "Named in the file",
                    role: "attendee",
                    status: "accepted",
                  },
                ],
              },
              showNotifications: false,
            } as any
          }
        />,
      );
    });

    expect(container.textContent).toContain("Owner");
    expect(container.textContent).toContain("Organizer");
    expect(container.textContent).toContain("Teammate");
    expect(container.textContent).toContain("Named in the file");
    expect(container.textContent).toContain("No reply");
    expect(
      container.querySelector('[data-testid="solace-avatar"]'),
    ).not.toBeNull();
    const heading = container.querySelector("h3");
    expect(heading?.textContent).toBe("Planning sync");
    expect(heading?.previousElementSibling).toBeNull();
  });

  it("shows a cancelled banner for cancelled events in view mode", async () => {
    await act(async () => {
      root.render(
        <EventEditorBody
          categories={[]}
          calendars={[
            {
              id: "cal-1",
              name: "Primary",
              color: "blue",
              kind: "owned",
              isPublic: false,
              isVisible: true,
              isDefault: true,
              isSyncOnly: false,
              userId: "user-1",
              createdAt: new Date("2026-05-27T09:00:00.000Z"),
              updatedAt: new Date("2026-05-27T09:00:00.000Z"),
            },
          ]}
          desktop={true}
          isViewMode={true}
          localSettings={{ timeFormat: "24h" } as any}
          onSubmit={() => {}}
          eventForm={
            {
              eventAllDay: false,
              eventCalendarId: "cal-1",
              eventDescription: "",
              eventEndDate: new Date("2026-05-27T11:00:00.000Z"),
              eventEndTime: "11:00",
              eventLocation: "",
              eventNotifications: [],
              eventParticipants: [],
              eventStartDate: new Date("2026-05-27T10:00:00.000Z"),
              eventStartTime: "10:00",
              eventTitle: "Planning sync",
              eventViewMode: "view",
              isRecurring: false,
              notificationsLoading: false,
              recurrenceRule: null,
              selectedEvent: {
                id: "event-1",
                calendarId: "cal-1",
                title: "Planning sync",
                start: new Date("2026-05-27T10:00:00.000Z"),
                end: new Date("2026-05-27T11:00:00.000Z"),
                userId: "user-1",
                isCancelled: true,
                createdAt: new Date("2026-05-27T09:00:00.000Z"),
                updatedAt: new Date("2026-05-27T09:00:00.000Z"),
              },
              showNotifications: false,
            } as any
          }
        />,
      );
    });

    expect(container.textContent).toContain("Cancelled event");
    expect(container.textContent).toContain(
      "It stays on your calendar until you remove it.",
    );
  });
  it("shows every edit field up front and submits on Enter in the title", async () => {
    const onSubmit = jest.fn();
    await act(async () => {
      root.render(
        <EventEditorBody
          categories={[]}
          calendars={[]}
          desktop={true}
          isViewMode={false}
          localSettings={{ timeFormat: "24h" } as any}
          onSubmit={onSubmit}
          eventForm={
            {
              eventAllDay: false,
              eventCalendarId: "cal-1",
              eventDescription: "",
              eventEndDate: new Date(2026, 4, 27),
              eventEndTime: "11:00",
              eventLocation: "",
              eventNotifications: [],
              eventParticipants: [],
              eventStartDate: new Date(2026, 4, 27),
              eventStartTime: "10:00",
              eventTitle: "Planning sync",
              isRecurring: false,
              notificationsLoading: false,
              recurrenceRule: null,
              selectedEvent: null,
              setEventTitle: () => {},
            } as any
          }
        />,
      );
    });

    expect(container.querySelector('input[placeholder="Add location"]')?.getAttribute("maxlength")).toBe("255");
    expect(container.querySelector('textarea[placeholder="Add description"]')?.getAttribute("maxlength")).toBe("1000");
    const participants = container.querySelector(
      'input[placeholder="Add participants"]',
    ) as HTMLInputElement | null;
    expect(participants?.labels?.[0]?.textContent).toBe("Participants");
    expect(container.textContent).toContain("Does not repeat");

    const title = container.querySelector(
      'input[aria-label="Event title"]',
    ) as HTMLInputElement;
    await act(async () => {
      title.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  const renderEditForm = async (overrides: Record<string, unknown>) => {
    await act(async () => {
      root.render(
        <EventEditorBody
          categories={[]}
          calendars={[]}
          desktop={true}
          isViewMode={false}
          localSettings={
            {
              timeFormat: "24h",
              timezone: "Europe/Amsterdam",
              defaultEventDuration: 30,
            } as any
          }
          onSubmit={() => {}}
          eventForm={
            {
              eventAllDay: false,
              eventCalendarId: "cal-1",
              eventDescription: "",
              eventEndDate: new Date(2026, 4, 27),
              eventEndTime: "11:00",
              eventLocation: "",
              eventNotifications: [],
              eventParticipants: [],
              eventStartDate: new Date(2026, 4, 27),
              eventStartTime: "10:00",
              isRecurring: false,
              notificationsLoading: false,
              recurrenceRule: null,
              setEventTitle: () => {},
              ...overrides,
            } as any
          }
        />,
      );
    });
  };

  it("offers the date and time typed into a new event's title", async () => {
    const applyQuickAdd = jest.fn();
    await renderEditForm({
      eventTitle: "Lunch with Ana 2026-12-01 1pm",
      selectedEvent: null,
      applyQuickAdd,
    });

    const suggestion = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.startsWith("Use "),
    );
    expect(suggestion?.textContent).toBe("Use Tue 1 Dec · 13:00–13:30");
    expect(suggestion?.parentElement?.getAttribute("aria-live")).toBe("polite");
    await act(async () => {
      suggestion?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(applyQuickAdd).toHaveBeenCalledWith({
      title: "Lunch with Ana",
      start: new Date("2026-12-01T12:00:00.000Z"),
      end: new Date("2026-12-01T12:30:00.000Z"),
      allDay: false,
    });
  });

  it("offers nothing for plain titles or existing events", async () => {
    await renderEditForm({ eventTitle: "Planning sync", selectedEvent: null });
    expect(container.textContent).not.toContain("Use ");

    await renderEditForm({
      eventTitle: "Planning 2026-12-01 1pm",
      selectedEvent: { id: "event-1" },
    });
    expect(container.textContent).not.toContain("Use ");
  });

  it("shows the current category and clears it in edit mode", async () => {
    const setEventCategoryId = jest.fn();
    await act(async () => {
      root.render(
        <EventEditorBody
          categories={[
            {
              id: "cat-1",
              name: "Work",
              color: "blue",
              isActive: true,
              userId: "user-1",
              createdAt: new Date("2026-05-27T09:00:00.000Z"),
              updatedAt: new Date("2026-05-27T09:00:00.000Z"),
            },
          ]}
          calendars={[]}
          desktop={true}
          isViewMode={false}
          localSettings={{ timeFormat: "24h" } as any}
          onSubmit={() => {}}
          eventForm={
            {
              eventAllDay: false,
              eventCalendarId: "cal-1",
              eventCategoryId: "cat-1",
              eventDescription: "",
              eventEndDate: new Date(2026, 4, 27),
              eventEndTime: "11:00",
              eventLocation: "",
              eventNotifications: [],
              eventParticipants: [],
              eventStartDate: new Date(2026, 4, 27),
              eventStartTime: "10:00",
              eventTitle: "Planning sync",
              isRecurring: false,
              notificationsLoading: false,
              recurrenceRule: null,
              selectedEvent: null,
              setEventCategoryId,
              setEventTitle: () => {},
            } as any
          }
        />,
      );
    });

    expect(container.textContent).toContain("Work");
    const clearButton = container.querySelector(
      'button[aria-label="Remove category"]',
    ) as HTMLButtonElement;
    expect(clearButton).not.toBeNull();
    await act(async () => {
      clearButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(setEventCategoryId).toHaveBeenCalledWith("");
  });

  it("shows the category in view mode", async () => {
    await act(async () => {
      root.render(
        <EventEditorBody
          categories={[
            {
              id: "cat-1",
              name: "Work",
              color: "blue",
              isActive: true,
              userId: "user-1",
              createdAt: new Date("2026-05-27T09:00:00.000Z"),
              updatedAt: new Date("2026-05-27T09:00:00.000Z"),
            },
          ]}
          calendars={[]}
          desktop={true}
          isViewMode={true}
          localSettings={{ timeFormat: "24h" } as any}
          onSubmit={() => {}}
          eventForm={
            {
              eventAllDay: false,
              eventCalendarId: "cal-1",
              eventCategoryId: "cat-1",
              eventDescription: "",
              eventEndDate: new Date("2026-05-27T11:00:00.000Z"),
              eventEndTime: "11:00",
              eventLocation: "",
              eventNotifications: [],
              eventParticipants: [],
              eventStartDate: new Date("2026-05-27T10:00:00.000Z"),
              eventStartTime: "10:00",
              eventTitle: "Planning sync",
              eventViewMode: "view",
              isRecurring: false,
              notificationsLoading: false,
              recurrenceRule: null,
              selectedEvent: {
                id: "event-1",
                calendarId: "cal-1",
                categoryId: "cat-1",
                title: "Planning sync",
                start: new Date("2026-05-27T10:00:00.000Z"),
                end: new Date("2026-05-27T11:00:00.000Z"),
                userId: "user-1",
                createdAt: new Date("2026-05-27T09:00:00.000Z"),
                updatedAt: new Date("2026-05-27T09:00:00.000Z"),
              },
              showNotifications: false,
            } as any
          }
        />,
      );
    });

    expect(container.querySelector("dl")?.textContent).toContain("CategoryWork");
  });
});
