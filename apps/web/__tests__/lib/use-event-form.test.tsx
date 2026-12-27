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
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { formatCalendarDayKey } from "@workspace/calendar-core";
import { createRoot, type Root } from "react-dom/client";

jest.mock("@/lib/calendar-api-service", () => ({
  calendarApiService: {
    getEventNotifications: jest.fn(),
    updateEventNotifications: jest.fn(),
    validateRecurrence: jest.fn(),
  },
}));

jest.mock("@/hooks/use-settings", () => ({
  useSettings: () => ({ settings: null }),
}));

jest.mock("@/lib/e2ee-notification-title", () => ({
  encryptReminderTitle: jest.fn(
    async (eventId: string, title: string) => `enc:${eventId}:${title}`,
  ),
}));

jest.mock("@workspace/logger", () => ({
  createLogger: () => ({
    debug: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
  }),
}));

import { calendarApiService } from "@/lib/calendar-api-service";
import { useEventForm } from "@/hooks/use-event-form";
import type { UseCalendarDataReturn } from "@/hooks/use-calendar-data";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const mockGetEventNotifications =
  calendarApiService.getEventNotifications as jest.MockedFunction<
    typeof calendarApiService.getEventNotifications
  >;
const mockUpdateEventNotifications =
  calendarApiService.updateEventNotifications as jest.MockedFunction<
    typeof calendarApiService.updateEventNotifications
  >;
const mockValidateRecurrence =
  calendarApiService.validateRecurrence as jest.MockedFunction<
    typeof calendarApiService.validateRecurrence
  >;

const calendars = [
  {
    color: "blue",
    id: "cal-1",
    isSyncOnly: false,
    name: "Primary",
  },
] as any;

const localSettings = {
  timezone: "UTC",
} as any;

const baseEvent = {
  allDay: false,
  calendarId: "cal-1",
  createdAt: new Date("2026-04-23T09:00:00.000Z"),
  end: new Date("2026-04-23T11:00:00.000Z"),
  id: "event-1",
  start: new Date("2026-04-23T10:00:00.000Z"),
  title: "Encrypted event",
  updatedAt: new Date("2026-04-23T09:00:00.000Z"),
  userId: "user-1",
} as any;

let container: HTMLDivElement;
let queryClient: QueryClient;
let root: Root;
let latestFormRef: { current: ReturnType<typeof useEventForm> | null };

function Harness({
  onReady,
}: {
  onReady: (form: ReturnType<typeof useEventForm>) => void;
}) {
  const form = useEventForm({
    calendars,
    localSettings,
  });

  React.useEffect(() => {
    onReady(form);
  }, [form, onReady]);

  return null;
}

describe("useEventForm reminder hydration", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUpdateEventNotifications.mockResolvedValue({
      message: "ok",
      success: true,
    } as any);
    latestFormRef = { current: null };
    container = document.createElement("div");
    document.body.appendChild(container);
    queryClient = new QueryClient({
      defaultOptions: {
        mutations: { retry: false },
        queries: { retry: false },
      },
    });
    root = createRoot(container);

    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <Harness
            onReady={(form) => {
              latestFormRef.current = form;
            }}
          />
        </QueryClientProvider>,
      );
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    queryClient.clear();
    container.remove();
  });

  it("auto-enables the reminder section when notification rows are loaded", async () => {
    mockGetEventNotifications.mockResolvedValue({
      data: {
        notifications: [
          {
            id: "notif-1",
            isEnabled: true,
            minutesBefore: 45,
            notificationType: "email",
          },
        ],
      },
      success: true,
    } as any);

    await act(async () => {
      await (latestFormRef.current!.loadEventData as any)(baseEvent);
    });

    expect(mockGetEventNotifications).toHaveBeenCalledWith("event-1");
    expect(latestFormRef.current?.eventNotifications).toEqual([
      {
        id: "notif-1",
        isEnabled: true,
        minutesBefore: 45,
        notificationType: "email",
      },
    ]);
    expect(latestFormRef.current?.showNotifications).toBe(true);
  });

  it("falls back to the legacy reminder when no notification rows exist", async () => {
    mockGetEventNotifications.mockResolvedValue({
      data: { notifications: [] },
      success: true,
    } as any);

    await act(async () => {
      await (latestFormRef.current!.loadEventData as any)({
        ...baseEvent,
        reminder: 30,
      });
    });

    expect(latestFormRef.current?.eventNotifications).toEqual([
      {
        isEnabled: true,
        minutesBefore: 30,
        notificationType: "email",
      },
    ]);
    expect(latestFormRef.current?.showNotifications).toBe(true);
  });

  describe("when the saved reminders cannot be read", () => {
    const start = new Date(Date.now() + 86_400_000);
    const event = { ...baseEvent, reminder: 10, start, end: new Date(start.getTime() + 3_600_000) };
    const open = async () => {
      mockGetEventNotifications.mockRejectedValueOnce(new Error("unreachable"));
      await act(async () => latestFormRef.current?.loadEventData(event));
      expect(latestFormRef.current?.eventNotifications).toHaveLength(1);
    };
    const save = () =>
      act(async () =>
        latestFormRef.current?.handleEventSave({ updateEvent: async () => event } as any),
      );
    const savedMinutes = () =>
      mockUpdateEventNotifications.mock.calls.map(([, list]) => list.map((n) => n.minutesBefore));

    it("keeps the ones it never showed when only the title changes", async () => {
      await open();
      act(() => latestFormRef.current?.setEventTitle("Renamed"));
      mockGetEventNotifications.mockResolvedValueOnce({
        data: {
          notifications: [10, 60].map((minutesBefore) => ({
            id: `n-${minutesBefore}`,
            isEnabled: true,
            minutesBefore,
            notificationType: "email",
          })),
        },
        success: true,
      } as any);
      await save();
      expect(savedMinutes()).toEqual([[10, 60]]);
    });

    it("writes nothing while they still cannot be read", async () => {
      await open();
      mockGetEventNotifications.mockRejectedValueOnce(new Error("unreachable"));
      await save();
      expect(savedMinutes()).toEqual([]);
    });

    it("saves the ones chosen instead", async () => {
      await open();
      act(() => latestFormRef.current?.setEventReminder(30));
      await save();
      expect(savedMinutes()).toEqual([[30]]);
    });
  });

  it("starts a new event with the account's default reminder", async () => {
    const newEvent = { ...baseEvent, id: "" };
    await act(async () => {
      await latestFormRef.current!.loadEventData(newEvent);
    });
    expect(latestFormRef.current?.eventReminder).toBe(15);
    expect(latestFormRef.current?.showNotifications).toBe(true);
    expect(latestFormRef.current?.isDirty).toBe(false);

    localSettings.defaultReminderMinutes = 0;
    try {
      await act(async () => {
        await latestFormRef.current!.loadEventData(newEvent);
      });
      expect(latestFormRef.current?.eventNotifications).toEqual([]);
      expect(latestFormRef.current?.showNotifications).toBe(false);
    } finally {
      delete localSettings.defaultReminderMinutes;
    }
    expect(mockGetEventNotifications).not.toHaveBeenCalled();
  });

  it("keeps the reminder section collapsed when no reminders exist", async () => {
    mockGetEventNotifications.mockResolvedValue({
      data: { notifications: [] },
      success: true,
    } as any);

    await act(async () => {
      await (latestFormRef.current!.loadEventData as any)(baseEvent);
    });

    expect(latestFormRef.current?.eventNotifications).toEqual([]);
    expect(latestFormRef.current?.showNotifications).toBe(false);
  });

  it("drops a reminders fetch that resolves after another event loaded", async () => {
    type NotificationsResponse = Awaited<
      ReturnType<typeof calendarApiService.getEventNotifications>
    >;
    let resolveFirst: (response: NotificationsResponse) => void = () => {};
    mockGetEventNotifications
      .mockImplementationOnce(
        () =>
          new Promise<NotificationsResponse>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce({
        data: { count: 0, eventId: "event-2", notifications: [] },
        success: true,
      });

    let firstLoad: unknown;
    act(() => {
      firstLoad = latestFormRef.current!.loadEventData(baseEvent);
    });
    await act(async () => {
      await latestFormRef.current!.loadEventData({
        ...baseEvent,
        id: "event-2",
      });
    });
    await act(async () => {
      resolveFirst({
        data: {
          notifications: [
            {
              id: "notif-1",
              isEnabled: true,
              minutesBefore: 45,
              notificationType: "email",
            },
          ],
        },
        success: true,
      } as NotificationsResponse);
      await firstLoad;
    });

    expect(latestFormRef.current?.selectedEvent?.id).toBe("event-2");
    expect(latestFormRef.current?.eventNotifications).toEqual([]);
    expect(latestFormRef.current?.isDirty).toBe(false);
    expect(latestFormRef.current?.notificationsLoading).toBe(false);
  });

  it("does not re-add the removed minimum reminder when a later reminder remains", async () => {
    const futureEvent = {
      ...baseEvent,
      end: new Date("2099-04-24T17:30:00.000Z"),
      reminder: 15,
      start: new Date("2099-04-24T16:45:00.000Z"),
      title: "Reminder reshuffle",
    };
    const calendarData = {
      createEvent: jest.fn<UseCalendarDataReturn["createEvent"]>(),
      editRecurringEvent: jest.fn<UseCalendarDataReturn["editRecurringEvent"]>(),
      updateEvent: jest.fn(async (_eventId: string, event: any) => ({
        ...futureEvent,
        ...event,
        id: "event-1",
        reminder: 30,
        start: new Date(event.start),
        end: new Date(event.end),
        updatedAt: new Date("2099-04-24T12:00:00.000Z"),
      })),
    };

    mockGetEventNotifications.mockResolvedValueOnce({
      data: {
        notifications: [
          {
            id: "notif-15",
            isEnabled: true,
            minutesBefore: 15,
            notificationType: "email",
          },
          {
            id: "notif-30",
            isEnabled: true,
            minutesBefore: 30,
            notificationType: "email",
          },
        ],
      },
      success: true,
    } as any);

    await act(async () => {
      await latestFormRef.current!.loadEventData(futureEvent as any);
    });

    act(() => {
      latestFormRef.current!.handleNotificationChange([
        {
          id: "notif-30",
          isEnabled: true,
          minutesBefore: 30,
          notificationType: "email",
        },
      ]);
    });

    await act(async () => {
      await latestFormRef.current!.handleEventSave(calendarData);
    });

    expect(calendarData.updateEvent).toHaveBeenCalledWith("event-1", {
      title: "Reminder reshuffle",
      description: "",
      start: "2099-04-24T16:45:00.000Z",
      end: "2099-04-24T17:30:00.000Z",
      timezone: "UTC",
      allDay: false,
      location: "",
      calendarId: "cal-1",
      participants: [],
      reminder: 30,
      recurrence: null,
    });
    expect(mockUpdateEventNotifications).toHaveBeenCalledWith(
      "event-1",
      [
        {
          isEnabled: true,
          minutesBefore: 30,
          notificationType: "email",
        },
      ],
      { encryptedDisplayTitle: "enc:event-1:Reminder reshuffle" },
    );
  });

  it("clears the last reminder without requiring manual legacy reminder resets", async () => {
    const futureEvent = {
      ...baseEvent,
      end: new Date("2099-04-24T17:30:00.000Z"),
      reminder: 15,
      start: new Date("2099-04-24T16:45:00.000Z"),
      title: "Last reminder removal",
    };
    const calendarData = {
      createEvent: jest.fn<UseCalendarDataReturn["createEvent"]>(),
      editRecurringEvent: jest.fn<UseCalendarDataReturn["editRecurringEvent"]>(),
      updateEvent: jest.fn(async (_eventId: string, event: any) => ({
        ...futureEvent,
        ...event,
        id: "event-1",
        reminder: null,
        start: new Date(event.start),
        end: new Date(event.end),
        updatedAt: new Date("2099-04-24T12:00:00.000Z"),
      })),
    };

    mockGetEventNotifications.mockResolvedValueOnce({
      data: {
        notifications: [
          {
            id: "notif-15",
            isEnabled: true,
            minutesBefore: 15,
            notificationType: "email",
          },
        ],
      },
      success: true,
    } as any);

    await act(async () => {
      await latestFormRef.current!.loadEventData(futureEvent as any);
    });

    act(() => {
      latestFormRef.current!.handleNotificationChange([]);
      latestFormRef.current!.setShowNotifications(false);
    });

    await act(async () => {
      await latestFormRef.current!.handleEventSave(calendarData);
    });

    expect(calendarData.updateEvent).toHaveBeenCalledWith("event-1", {
      title: "Last reminder removal",
      description: "",
      start: "2099-04-24T16:45:00.000Z",
      end: "2099-04-24T17:30:00.000Z",
      timezone: "UTC",
      allDay: false,
      location: "",
      calendarId: "cal-1",
      participants: [],
      reminder: null,
      recurrence: null,
    });
    expect(mockUpdateEventNotifications).toHaveBeenCalledWith("event-1", [], {
      encryptedDisplayTitle: "enc:event-1:Last reminder removal",
    });
  });

  it("clears persisted notifications when the last reminder is removed and the event is saved", async () => {
    const futureEvent = {
      ...baseEvent,
      end: new Date("2099-04-24T17:30:00.000Z"),
      reminder: 15,
      start: new Date("2099-04-24T16:45:00.000Z"),
      title: "Manon winkel",
    };
    const eventsQueryKey = [
      "events",
      "2099-04-01T00:00:00.000Z",
      "2099-04-30T23:59:59.999Z",
    ] as const;
    const calendarData = {
      createEvent: jest.fn<UseCalendarDataReturn["createEvent"]>(),
      editRecurringEvent: jest.fn<UseCalendarDataReturn["editRecurringEvent"]>(),
      updateEvent: jest.fn(async (_eventId: string, event: any) => ({
        ...futureEvent,
        ...event,
        id: "event-1",
        reminder: null,
        start: new Date(event.start),
        end: new Date(event.end),
        updatedAt: new Date("2099-04-24T12:00:00.000Z"),
      })),
    };

    queryClient.setQueryData(eventsQueryKey, [futureEvent]);

    mockGetEventNotifications.mockResolvedValueOnce({
      data: {
        notifications: [
          {
            id: "notif-15",
            isEnabled: true,
            minutesBefore: 15,
            notificationType: "email",
          },
        ],
      },
      success: true,
    } as any);

    await act(async () => {
      await latestFormRef.current!.loadEventData(futureEvent as any);
    });

    act(() => {
      latestFormRef.current!.handleNotificationChange([]);
      latestFormRef.current!.setShowNotifications(false);
    });

    await act(async () => {
      await latestFormRef.current!.handleEventSave(calendarData);
    });

    expect(calendarData.updateEvent).toHaveBeenCalledWith("event-1", {
      title: "Manon winkel",
      description: "",
      start: "2099-04-24T16:45:00.000Z",
      end: "2099-04-24T17:30:00.000Z",
      timezone: "UTC",
      allDay: false,
      location: "",
      calendarId: "cal-1",
      participants: [],
      reminder: null,
      recurrence: null,
    });
    expect(mockUpdateEventNotifications).toHaveBeenCalledWith("event-1", [], {
      encryptedDisplayTitle: "enc:event-1:Manon winkel",
    });

    const cachedEvents =
      queryClient.getQueryData<readonly any[]>(eventsQueryKey);
    expect(cachedEvents).toEqual([
      expect.objectContaining({
        id: "event-1",
        reminder: null,
        title: "Manon winkel",
      }),
    ]);

    mockGetEventNotifications.mockResolvedValueOnce({
      data: { notifications: [] },
      success: true,
    } as any);

    await act(async () => {
      await latestFormRef.current!.loadEventData(cachedEvents?.[0] as any);
    });

    expect(latestFormRef.current?.eventReminder).toBeNull();
    expect(latestFormRef.current?.eventNotifications).toEqual([]);
    expect(latestFormRef.current?.showNotifications).toBe(false);
  });

  it("leaves a range the save invalidated stale, so it refetches when shown", async () => {
    const futureEvent = {
      ...baseEvent,
      end: new Date("2099-04-24T17:30:00.000Z"),
      start: new Date("2099-04-24T16:45:00.000Z"),
    };
    const shownMonth = ["events", "2099-04"] as const;
    const invalidatedMonth = ["events", "2099-05"] as const;
    queryClient.setQueryData(shownMonth, [futureEvent]);
    queryClient.setQueryData(invalidatedMonth, [futureEvent]);
    const calendarData = {
      createEvent: jest.fn<UseCalendarDataReturn["createEvent"]>(),
      editRecurringEvent: jest.fn<UseCalendarDataReturn["editRecurringEvent"]>(),
      updateEvent: jest.fn(async (_eventId: string, event: any) => {
        await queryClient.invalidateQueries({
          queryKey: invalidatedMonth,
          refetchType: "none",
        });
        return {
          ...futureEvent,
          ...event,
          start: new Date(event.start),
          end: new Date(event.end),
        };
      }),
    };
    mockGetEventNotifications.mockResolvedValueOnce({
      data: { notifications: [] },
      success: true,
    } as any);

    await act(async () => {
      await latestFormRef.current!.loadEventData(futureEvent as any);
    });
    act(() => {
      latestFormRef.current!.setEventTitle("Renamed");
    });
    await act(async () => {
      await latestFormRef.current!.handleEventSave(calendarData);
    });

    expect(queryClient.getQueryState(invalidatedMonth)?.isInvalidated).toBe(
      true,
    );
    expect(queryClient.getQueryData<any[]>(shownMonth)).toEqual([
      expect.objectContaining({ id: "event-1", title: "Renamed" }),
    ]);
  });

  it("clears selected reminders when the reminder option is disabled", async () => {
    mockGetEventNotifications.mockResolvedValue({
      data: {
        notifications: [
          {
            id: "notif-15",
            isEnabled: true,
            minutesBefore: 15,
            notificationType: "email",
          },
        ],
      },
      success: true,
    } as any);

    await act(async () => {
      await latestFormRef.current!.loadEventData({
        ...baseEvent,
        reminder: 15,
      } as any);
    });

    act(() => {
      latestFormRef.current!.setShowNotifications(false);
    });

    expect(latestFormRef.current?.showNotifications).toBe(false);
    expect(latestFormRef.current?.eventNotifications).toEqual([]);
    expect(latestFormRef.current?.eventReminder).toBeNull();
  });

  it("clears the recurrence rule when repeating is disabled", async () => {
    await act(async () => {
      await latestFormRef.current!.loadEventData({
        ...baseEvent,
        recurrence: JSON.stringify({ frequency: "weekly", interval: 1 }),
      } as any);
    });

    expect(latestFormRef.current?.isRecurring).toBe(true);
    expect(latestFormRef.current?.recurrenceRule).toEqual(
      expect.objectContaining({ frequency: "weekly", interval: 1 }),
    );

    act(() => {
      latestFormRef.current!.setIsRecurring(false);
    });

    expect(latestFormRef.current?.isRecurring).toBe(false);
    expect(latestFormRef.current?.recurrenceRule).toBeNull();
  });

  it("marks only a guest the user added as one to invite, not one the server lists", async () => {
    const calendarData = {
      createEvent: jest.fn<UseCalendarDataReturn["createEvent"]>(),
      editRecurringEvent: jest.fn<UseCalendarDataReturn["editRecurringEvent"]>(),
      updateEvent: jest.fn(async (_eventId: string, event: any) => ({ ...baseEvent, ...event, id: "event-1" })),
    };
    mockGetEventNotifications.mockResolvedValue({ data: { notifications: [] }, success: true } as any);
    await act(async () => {
      await latestFormRef.current!.loadEventData({
        ...baseEvent,
        participants: [{ email: "listed@example.com", role: "attendee", status: "pending", invite: true }],
      } as any);
    });
    act(() => {
      latestFormRef.current!.setEventParticipants([
        ...latestFormRef.current!.eventParticipants,
        { email: "added@example.com", role: "attendee", status: "pending", invite: true },
      ]);
    });

    await act(async () => {
      await latestFormRef.current!.handleEventSave(calendarData);
    });

    const sent = calendarData.updateEvent.mock.calls[0]?.[1].participants;
    expect(sent.map(({ email, invite }: any) => [email, invite])).toEqual([
      ["listed@example.com", undefined],
      ["added@example.com", true],
    ]);
  });

  it("does not invite the guests the server lists when a gone event is saved again as a new one", async () => {
    const calendarData = {
      createEvent: jest.fn(async (event: any) => ({ ...baseEvent, ...event, id: "event-2" })),
      editRecurringEvent: jest.fn<UseCalendarDataReturn["editRecurringEvent"]>(),
      updateEvent: jest.fn<UseCalendarDataReturn["updateEvent"]>().mockRejectedValue({
        error: "Not Found",
        code: "EVENT_NOT_FOUND",
        message: "Event not found or access denied",
        statusCode: 404,
      }),
    };
    mockGetEventNotifications.mockResolvedValue({ data: { notifications: [] }, success: true } as any);
    await act(async () => {
      await latestFormRef.current!.loadEventData({
        ...baseEvent,
        participants: [{ email: "listed@example.com", role: "attendee", status: "pending" }],
      } as any);
    });
    act(() => {
      latestFormRef.current!.setEventParticipants([
        ...latestFormRef.current!.eventParticipants,
        { email: "added@example.com", role: "attendee", status: "pending", invite: true },
      ]);
    });

    await act(async () => {
      await latestFormRef.current!.handleEventSave(calendarData as any);
    });
    await act(async () => {
      await latestFormRef.current!.handleEventSave(calendarData as any);
    });

    expect(calendarData.updateEvent).toHaveBeenCalledTimes(1);
    expect(calendarData.createEvent.mock.calls[0]?.[0].participants.map(({ email }: any) => email)).toEqual([
      "added@example.com",
    ]);
  });

  it("sends empty location, description, and participants when those values are cleared", async () => {
    const calendarData = {
      createEvent: jest.fn<UseCalendarDataReturn["createEvent"]>(),
      editRecurringEvent: jest.fn<UseCalendarDataReturn["editRecurringEvent"]>(),
      updateEvent: jest.fn(async (_eventId: string, event: any) => ({
        ...baseEvent,
        ...event,
        id: "event-1",
        start: new Date(event.start),
        end: new Date(event.end),
      })),
    };

    mockGetEventNotifications.mockResolvedValue({
      data: { notifications: [] },
      success: true,
    } as any);

    await act(async () => {
      await latestFormRef.current!.loadEventData({
        ...baseEvent,
        description: "Agenda",
        location: "Office",
        participants: [
          {
            email: "ada@example.com",
            role: "required",
            status: "needs-action",
          },
        ],
      } as any);
    });

    act(() => {
      latestFormRef.current!.setEventDescription("");
      latestFormRef.current!.setEventLocation("");
      latestFormRef.current!.setEventParticipants([]);
    });

    await act(async () => {
      await latestFormRef.current!.handleEventSave(calendarData);
    });

    expect(calendarData.updateEvent).toHaveBeenCalledWith(
      "event-1",
      expect.objectContaining({
        description: "",
        location: "",
        participants: [],
      }),
    );
  });

  describe("unsaved changes and times", () => {
    const lateEvent = {
      ...baseEvent,
      start: new Date("2026-11-02T22:51:00.000Z"),
      end: new Date("2026-11-02T23:51:00.000Z"),
    };

    beforeEach(() => {
      mockGetEventNotifications.mockResolvedValue({
        data: {
          notifications: [
            {
              id: "notif-1",
              isEnabled: true,
              minutesBefore: 30,
              notificationType: "email",
            },
          ],
        },
        success: true,
      } as any);
    });

    it("is clean after loading an event and dirty only while a field differs", async () => {
      await act(async () => {
        await latestFormRef.current!.loadEventData(baseEvent);
      });
      expect(latestFormRef.current?.isDirty).toBe(false);

      act(() => {
        latestFormRef.current!.setEventTitle("Renamed");
      });
      expect(latestFormRef.current?.isDirty).toBe(true);

      act(() => {
        latestFormRef.current!.setEventTitle(baseEvent.title);
      });
      expect(latestFormRef.current?.isDirty).toBe(false);

      act(() => {
        latestFormRef.current!.handleNotificationChange([]);
      });
      expect(latestFormRef.current?.isDirty).toBe(true);
    });

    it("counts any input on a new event and clears on reset", async () => {
      await act(async () => {
        await latestFormRef.current!.loadEventData({
          ...lateEvent,
          id: undefined,
          title: "",
        } as any);
      });
      expect(latestFormRef.current?.isDirty).toBe(false);

      act(() => {
        latestFormRef.current!.setEventLocation("Office");
      });
      expect(latestFormRef.current?.isDirty).toBe(true);

      act(() => {
        latestFormRef.current!.resetForm();
      });
      expect(latestFormRef.current?.isDirty).toBe(false);
    });

    it("keeps the start and rolls an earlier end time over to the next day", async () => {
      await act(async () => {
        await latestFormRef.current!.loadEventData(lateEvent);
      });

      act(() => {
        latestFormRef.current!.handleEndTimeChange("01:00");
      });
      const form = latestFormRef.current!;
      expect(form.eventStartTime).toBe("22:51");
      expect(formatCalendarDayKey(form.eventStartDate)).toBe("2026-11-02");
      expect(form.eventEndTime).toBe("01:00");
      expect(formatCalendarDayKey(form.eventEndDate)).toBe("2026-11-03");

      act(() => {
        latestFormRef.current!.handleEndTimeChange("23:30");
      });
      expect(formatCalendarDayKey(latestFormRef.current!.eventEndDate)).toBe(
        "2026-11-02",
      );
    });

    it("moves the end past midnight when the start passes it", async () => {
      await act(async () => {
        await latestFormRef.current!.loadEventData(lateEvent);
      });

      act(() => {
        latestFormRef.current!.handleStartTimeChange("23:55");
      });
      const form = latestFormRef.current!;
      expect(form.eventEndTime).toBe("00:55");
      expect(formatCalendarDayKey(form.eventEndDate)).toBe("2026-11-03");
    });
  });

  describe("recurring scopes", () => {
    const occurrence = {
      ...baseEvent,
      id: "series-1_2099-04-24T16:45:00.000Z",
      parentEventId: "series-1",
      isRecurringInstance: true,
      start: new Date("2099-04-24T16:45:00.000Z"),
      end: new Date("2099-04-24T17:30:00.000Z"),
      recurrence: JSON.stringify({ frequency: "weekly", interval: 1 }),
      title: "Weekly sync",
    };

    beforeEach(async () => {
      mockGetEventNotifications.mockResolvedValue({
        data: { notifications: [] },
        success: true,
      } as any);
      mockValidateRecurrence.mockResolvedValue({
        valid: true,
        errors: [],
      } as any);
      await act(async () => {
        await latestFormRef.current!.loadEventData(occurrence as any);
      });
    });

    it("saves through editRecurringEvent with the selected scope and pre-edit occurrence", async () => {
      const calendarData = {
        createEvent: jest.fn<UseCalendarDataReturn["createEvent"]>(),
        editRecurringEvent: jest.fn<UseCalendarDataReturn["editRecurringEvent"]>(async () => ({
          ...occurrence,
          id: "series-2",
        })),
        updateEvent: jest.fn<UseCalendarDataReturn["updateEvent"]>(),
      };

      await act(async () => {
        await latestFormRef.current!.handleEventSave(
          calendarData,
          "this_and_future",
        );
      });

      expect(calendarData.updateEvent).not.toHaveBeenCalled();
      expect(calendarData.editRecurringEvent).toHaveBeenCalledWith({
        event: expect.objectContaining({ id: occurrence.id }),
        scope: "this_and_future",
        updates: expect.objectContaining({
          title: "Weekly sync",
          start: "2099-04-24T16:45:00.000Z",
          end: "2099-04-24T17:30:00.000Z",
        }),
      });
    });

    it("counts as saving while its rule is checked, and stores nothing when that fails", async () => {
      let refuse: () => void = () => {};
      mockValidateRecurrence.mockReturnValue(
        new Promise((resolve) => { refuse = () => resolve({ valid: false, errors: ["bad rule"] } as any); }),
      );
      const editRecurringEvent = jest.fn<UseCalendarDataReturn["editRecurringEvent"]>();
      const calendarData = { createEvent: jest.fn(), editRecurringEvent, updateEvent: jest.fn() } as any;

      let saving: Promise<void> | undefined;
      await act(async () => {
        saving = latestFormRef.current!.handleEventSave(calendarData, "this_and_future");
      });
      expect(latestFormRef.current!.eventSaving).toBe(true);

      await act(async () => {
        refuse();
        await saving;
      });
      expect(latestFormRef.current!.eventSaving).toBe(false);
      expect(editRecurringEvent).not.toHaveBeenCalled();
      expect(latestFormRef.current!.eventTitle).toBe("Weekly sync");
    });

    it("validates an end-dated rule as the string it saves", async () => {
      const rule = { frequency: "weekly", interval: 1, until: "2099-06-01T00:00:00.000Z" };
      await act(async () => {
        await latestFormRef.current!.loadEventData({
          ...occurrence,
          recurrence: JSON.stringify(rule),
        } as any);
      });
      const calendarData = {
        createEvent: jest.fn<UseCalendarDataReturn["createEvent"]>(),
        editRecurringEvent: jest.fn<UseCalendarDataReturn["editRecurringEvent"]>(),
        updateEvent: jest.fn(async (_id: string, event: any) => ({
          ...occurrence,
          ...event,
          start: new Date(event.start),
          end: new Date(event.end),
        })),
      };

      await act(async () => {
        await latestFormRef.current!.handleEventSave(calendarData);
      });

      const [validated] = mockValidateRecurrence.mock.calls.at(-1)!;
      expect(typeof validated).toBe("string");
      expect(JSON.parse(validated as string)).toMatchObject(rule);
    });

    it("keeps plain updates for saves without a scope", async () => {
      const calendarData = {
        createEvent: jest.fn<UseCalendarDataReturn["createEvent"]>(),
        editRecurringEvent: jest.fn<UseCalendarDataReturn["editRecurringEvent"]>(),
        updateEvent: jest.fn(async (_id: string, event: any) => ({
          ...occurrence,
          ...event,
          start: new Date(event.start),
          end: new Date(event.end),
        })),
      };

      await act(async () => {
        await latestFormRef.current!.handleEventSave(calendarData);
      });

      expect(calendarData.editRecurringEvent).not.toHaveBeenCalled();
      expect(calendarData.updateEvent).toHaveBeenCalledWith(
        occurrence.id,
        expect.any(Object),
      );
    });

    it("sends an empty category id through the recurring edit path", async () => {
      await act(async () => {
        await latestFormRef.current!.loadEventData({
          ...occurrence,
          categoryId: "cat-1",
        } as any);
      });
      act(() => {
        latestFormRef.current!.setEventCategoryId("");
      });

      const calendarData = {
        createEvent: jest.fn<UseCalendarDataReturn["createEvent"]>(),
        editRecurringEvent: jest.fn<UseCalendarDataReturn["editRecurringEvent"]>(async () => ({ ...occurrence })),
        updateEvent: jest.fn<UseCalendarDataReturn["updateEvent"]>(),
      };

      await act(async () => {
        await latestFormRef.current!.handleEventSave(calendarData, "all");
      });

      expect(calendarData.editRecurringEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          scope: "all",
          updates: expect.objectContaining({ categoryId: "" }),
        }),
      );
    });

  });

  describe("event categories", () => {
    function makeCalendarData() {
      return {
        editRecurringEvent: jest.fn<UseCalendarDataReturn["editRecurringEvent"]>(),
        createEvent: jest.fn(async (event: any) => ({
          ...baseEvent,
          ...event,
          id: "event-new",
          start: new Date(event.start),
          end: new Date(event.end),
        })),
        updateEvent: jest.fn(async (_eventId: string, event: any) => ({
          ...baseEvent,
          ...event,
          id: "event-1",
          start: new Date(event.start),
          end: new Date(event.end),
        })),
      };
    }

    beforeEach(() => {
      mockGetEventNotifications.mockResolvedValue({
        data: { notifications: [] },
        success: true,
      } as any);
    });

    it.each([["description", 1000], ["location", 255]] as const)("keeps oversized loaded %s intact and refuses a save until shortened", async (field, cap) => {
      const form = latestFormRef.current;
      if (!form) throw new Error("Event form was not mounted");
      await act(async () => { await form.loadEventData({ ...baseEvent, [field]: "x".repeat(cap + 1) }); });
      const data = makeCalendarData();
      await act(async () => { await latestFormRef.current?.handleEventSave(data); });
      expect(data.updateEvent).not.toHaveBeenCalled();
      const current = latestFormRef.current;
      if (!current) throw new Error("Event form was not mounted");
      expect(field === "description" ? current.eventDescription : current.eventLocation).toHaveLength(cap + 1);
      act(() => {
        if (field === "description") current.setEventDescription("x".repeat(cap));
        else current.setEventLocation("x".repeat(cap));
      });
      await act(async () => { await latestFormRef.current?.handleEventSave(data); });
      expect(data.updateEvent).toHaveBeenCalledWith("event-1", expect.objectContaining({ [field]: "x".repeat(cap) }));
    });

    it("keeps the category id when the picker is untouched", async () => {
      await act(async () => {
        await latestFormRef.current!.loadEventData({
          ...baseEvent,
          categoryId: "cat-1",
        } as any);
      });
      const calendarData = makeCalendarData();

      await act(async () => {
        await latestFormRef.current!.handleEventSave(calendarData);
      });

      expect(calendarData.updateEvent).toHaveBeenCalledWith(
        "event-1",
        expect.objectContaining({ categoryId: "cat-1" }),
      );
    });

    it("sends an empty id when the category is cleared", async () => {
      await act(async () => {
        await latestFormRef.current!.loadEventData({
          ...baseEvent,
          categoryId: "cat-1",
        } as any);
      });
      act(() => {
        latestFormRef.current!.setEventCategoryId("");
      });
      const calendarData = makeCalendarData();

      await act(async () => {
        await latestFormRef.current!.handleEventSave(calendarData);
      });

      expect(calendarData.updateEvent).toHaveBeenCalledWith(
        "event-1",
        expect.objectContaining({ categoryId: "" }),
      );
    });

    it("omits the category for events that never had one", async () => {
      await act(async () => {
        await latestFormRef.current!.loadEventData({ ...baseEvent } as any);
      });
      const calendarData = makeCalendarData();

      await act(async () => {
        await latestFormRef.current!.handleEventSave(calendarData);
      });

      const [, updates] = calendarData.updateEvent.mock.calls[0] as any[];
      expect(updates).not.toHaveProperty("categoryId");
    });

    it("sends a picked category on create", async () => {
      act(() => {
        latestFormRef.current!.setEventTitle("Lunch");
        latestFormRef.current!.setEventCalendarId("cal-1");
        latestFormRef.current!.setEventCategoryId("cat-2");
      });
      const calendarData = makeCalendarData();

      await act(async () => {
        await latestFormRef.current!.handleEventSave(calendarData);
      });

      expect(calendarData.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({ categoryId: "cat-2" }),
      );
    });

    it("names the zone its days were picked in", async () => {
      act(() => {
        latestFormRef.current!.setEventTitle("Shift");
        latestFormRef.current!.setEventCalendarId("cal-1");
        latestFormRef.current!.setIsRecurring(true);
        latestFormRef.current!.setRecurrenceRule({ frequency: "weekly", interval: 1, byWeekDay: [1] });
      });
      mockValidateRecurrence.mockResolvedValue({ valid: true, errors: [] } as any);
      const calendarData = makeCalendarData();
      await act(async () => {
        await latestFormRef.current!.handleEventSave(calendarData);
      });
      const [sent] = calendarData.createEvent.mock.calls[0]! as any;
      expect(JSON.parse(sent.recurrence)).toEqual({ frequency: "weekly", interval: 1, byWeekDay: [1], timezone: "UTC" });
    });

    it("omits the category on create when none is picked", async () => {
      act(() => {
        latestFormRef.current!.setEventTitle("Lunch");
        latestFormRef.current!.setEventCalendarId("cal-1");
      });
      const calendarData = makeCalendarData();

      await act(async () => {
        await latestFormRef.current!.handleEventSave(calendarData);
      });

      const [request] = calendarData.createEvent.mock.calls[0] as any[];
      expect(request).not.toHaveProperty("categoryId");
    });

    it("adds the created event to range lists next to a cached event detail", async () => {
      const detailKey = ["events", "detail", "event-1"] as const;
      const rangeKey = ["events", "range"] as const;
      queryClient.setQueryData(detailKey, baseEvent);
      queryClient.setQueryData(rangeKey, []);
      act(() => {
        latestFormRef.current!.setEventTitle("Lunch");
        latestFormRef.current!.setEventCalendarId("cal-1");
      });

      await act(async () => {
        await latestFormRef.current!.handleEventSave(makeCalendarData());
      });

      expect(queryClient.getQueryData(detailKey)).toBe(baseEvent);
      expect(queryClient.getQueryData<any[]>(rangeKey)).toEqual([
        expect.objectContaining({ id: "event-new" }),
      ]);
    });
  });

  it("duplicates an event into an unsaved copy with its reminders and no invitees", async () => {
    mockGetEventNotifications.mockResolvedValue({
      data: {
        notifications: [
          { id: "n1", isEnabled: true, minutesBefore: 45, notificationType: "email" },
          { id: "n2", isEnabled: true, minutesBefore: 5, notificationType: "email" },
        ],
      },
      success: true,
    } as any);
    const source = {
      ...baseEvent,
      location: "Room 4",
      participants: [
        { id: "p1", eventId: "event-1", email: "a@x.test", role: "organizer", status: "accepted" },
      ],
    };

    await act(async () => {
      await latestFormRef.current!.loadEventData(source);
    });
    expect(latestFormRef.current?.canDuplicate).toBe(true);

    await act(async () => {
      latestFormRef.current!.duplicateEvent(source);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const form = latestFormRef.current!;
    expect(form.selectedEvent?.id).toBe("");
    expect(form.eventViewMode).toBe("edit");
    expect(form.eventTitle).toBe("Encrypted event");
    expect(form.eventLocation).toBe("Room 4");
    expect(form.eventCalendarId).toBe("cal-1");
    expect(form.eventParticipants).toEqual([]);
    expect(form.eventNotifications.map((n) => n.minutesBefore)).toEqual([45, 5]);
    expect(form.isDirty).toBe(false);
  });
});
