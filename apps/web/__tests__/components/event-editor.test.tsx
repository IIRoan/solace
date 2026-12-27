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
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";

jest.mock("@/components/calendar-data-provider", () => ({
  useSharedCalendarData: jest.fn(),
}));

jest.mock("@/hooks/use-settings", () => ({
  useSettings: jest.fn(() => ({ settings: null })),
}));

jest.mock("@/components/command-palette/recurring-scope-modal", () => ({
  RecurringScopeModal: ({ action, onSelect }: { action: string; onSelect: (scope: string) => void }) =>
    action === "delete" ? (
      <button type="button" onClick={() => onSelect("all")}>
        All events
      </button>
    ) : null,
}));

jest.mock("@/components/event-editor/event-editor-body", () => ({
  EventEditorBody: ({
    answer,
    eventForm,
    isViewMode,
  }: {
    answer: React.ReactNode;
    eventForm: {
      eventTitle: string;
      eventParticipants: { email: string }[];
      setEventTitle: (title: string) => void;
    };
    isViewMode: boolean;
  }) => (
    <div
      data-testid="event-editor-body"
      data-title={eventForm.eventTitle}
      data-guests={eventForm.eventParticipants.map((guest) => guest.email).join(",")}
      data-view-mode={String(isViewMode)}
    >
      <button type="button" onClick={() => eventForm.setEventTitle("Lunch")}>
        Type title
      </button>
      {answer}
    </div>
  ),
}));

jest.mock("@/components/event-editor/event-editor-footer", () => ({
  EventEditorFooter: ({
    onCancel,
    handleEventSave,
  }: {
    onCancel: () => void;
    handleEventSave: () => void;
  }) => (
    <>
      <button type="button" onClick={onCancel}>
        Cancel
      </button>
      <button type="button" onClick={() => handleEventSave()}>
        Save
      </button>
    </>
  ),
}));

jest.mock("@/components/event-editor/event-editor-read-header", () => ({
  EventEditorReadHeader: ({
    eventForm,
    onDelete,
  }: {
    eventForm: { setEventViewMode: (mode: "edit") => void };
    onDelete: () => void;
  }) => (
    <>
      <button type="button" onClick={() => eventForm.setEventViewMode("edit")}>
        Edit
      </button>
      <button type="button" onClick={onDelete}>
        Delete
      </button>
    </>
  ),
}));

jest.mock("@/components/event-editor/event-confirm-dialog", () => ({
  EventConfirmDialog: ({
    confirmLabel,
    open,
    onConfirm,
  }: {
    confirmLabel: string;
    open: boolean;
    onConfirm: () => void;
  }) =>
    open ? (
      <button type="button" onClick={onConfirm}>
        {confirmLabel}
      </button>
    ) : null,
}));

jest.mock("@/components/event-editor/event-editor-header", () => ({
  EventEditorFormHeader: ({ dialogTitle }: { dialogTitle: string }) => (
    <div data-testid="event-editor-header">{dialogTitle}</div>
  ),
}));

jest.mock("@/components/event-editor/event-editor-popover", () => ({
  EventEditorPopover: () => <div data-testid="event-editor-popover" />,
}));

jest.mock("@/lib/calendar-api-service", () => ({
  calendarApiService: {
    deleteRecurringEvent: jest.fn(),
    getCategories: jest.fn(async () => []),
    getEventNotifications: jest.fn(),
    respondToInvitation: jest.fn(),
    updateEventNotifications: jest.fn(),
    validateRecurrence: jest.fn(),
  },
}));

jest.mock("@/lib/e2ee-session", () => ({
  getActiveE2eeSession: () => null,
  hasActiveE2eeSession: () => false,
}));

jest.mock("@workspace/logger", () => ({
  createLogger: () => ({
    debug: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
  }),
}));

jest.mock("@workspace/ui/components/calendar", () => ({
  EncryptionStatusBadge: () => <div data-testid="encryption-status-badge" />,
}));

jest.mock("@workspace/ui/components/ui/drawer", () => ({
  Drawer: ({ children, dismissible, onAnimationEnd }: { children: React.ReactNode; dismissible?: boolean; onAnimationEnd?: (open: boolean) => void }) => (
    <div data-testid="drawer" data-dismissible={String(dismissible)}>
      {children}
      <button onClick={() => onAnimationEnd?.(false)}>Slid away</button>
    </div>
  ),
  DrawerContent: ({
    children,
    className,
    style,
    responsive,
    responsiveHeight,
  }: {
    children: React.ReactNode;
    className?: string;
    style?: React.CSSProperties;
    responsive?: boolean;
    responsiveHeight?: string;
  }) => (
    <div
      data-testid="drawer-content"
      data-responsive={responsive ? "true" : "false"}
      data-responsive-height={responsiveHeight}
      className={className}
      style={style}
    >
      {children}
    </div>
  ),
  DrawerShell: ({
    children,
    header,
    footer,
  }: {
    children: React.ReactNode;
    header?: React.ReactNode;
    footer?: React.ReactNode;
  }) => (
    <div data-testid="drawer-shell">
      <div data-testid="drawer-shell-header">{header}</div>
      <div data-testid="drawer-shell-body">{children}</div>
      <div data-testid="drawer-shell-footer">{footer}</div>
    </div>
  ),
  DrawerTitle: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DrawerClose: ({ children }: { children: React.ReactNode }) => (
    <button type="button">{children}</button>
  ),
}));

jest.mock("@workspace/ui/hooks/use-mobile", () => ({
  useIsMobile: jest.fn(() => false),
}));

jest.mock("lucide-react", () => {
  const Icon = () => null;

  return {
    ArrowLeft: Icon,
    Check: Icon,
    Loader2: Icon,
    Plus: Icon,
    X: Icon,
  };
});

jest.mock("sonner", () => ({
  toast: {
    error: jest.fn(),
    success: jest.fn(),
  },
}));

import { toast } from "sonner";
import { useSharedCalendarData } from "@/components/calendar-data-provider";
import { CalendarEventPanel } from "@/components/calendar-event-panel";
import { CommandPaletteProvider, useCommandPalette } from "@/components/command-palette-context";
import {
  EventEditor,
  type EventEditorCloseHandle,
} from "@/components/event-editor";
import { useSettings } from "@/hooks/use-settings";
import { hasUnsavedWork } from "@/hooks/use-unsaved-work";
import { calendarApiService } from "@/lib/calendar-api-service";
import { useIsMobile } from "@workspace/ui/hooks/use-mobile";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const mockUseSharedCalendarData = useSharedCalendarData as jest.MockedFunction<
  typeof useSharedCalendarData
>;
const mockUseIsMobile = useIsMobile as jest.MockedFunction<typeof useIsMobile>;
const mockGetEventNotifications =
  calendarApiService.getEventNotifications as jest.MockedFunction<
    typeof calendarApiService.getEventNotifications
  >;

const calendars = [
  {
    color: "blue",
    createdAt: new Date("2026-04-24T10:00:00.000Z"),
    id: "cal-1",
    isDefault: true,
    isPublic: false,
    isSyncOnly: false,
    isVisible: true,
    kind: "owned",
    name: "Primary",
    updatedAt: new Date("2026-04-24T10:00:00.000Z"),
    userId: "user-1",
  },
] as const;

const localSettings = {
  browserNotifications: false,
  compactView: false,
  createdAt: new Date("2026-04-24T10:00:00.000Z"),
  defaultCalendarId: "cal-1",
  defaultEventDuration: 60,
  defaultView: "month",
  emailNotifications: true,
  pushNotifications: true,
  id: "settings-1",
  reminderSound: true,
  showDeclinedEvents: false,
  showWeekNumbers: false,
  theme: "system",
  timeFormat: "24h",
  timezone: "UTC",
  updatedAt: new Date("2026-04-24T10:00:00.000Z"),
  userId: "user-1",
  weekStartDay: 1,
  workingDays: "[1,2,3,4,5]",
  workingHoursEnd: 1020,
  workingHoursStart: 540,
} as const;

const existingEvent = {
  allDay: false,
  calendarId: "cal-1",
  createdAt: new Date("2026-04-24T09:00:00.000Z"),
  description: null,
  end: new Date("2026-04-24T11:00:00.000Z"),
  id: "event-1",
  start: new Date("2026-04-24T10:00:00.000Z"),
  title: "Planning",
  updatedAt: new Date("2026-04-24T09:00:00.000Z"),
  userId: "user-1",
} as const;

let container: HTMLDivElement;
let queryClient: QueryClient;
let root: Root;
let consoleErrorSpy: jest.SpiedFunction<typeof console.error>;

describe("EventEditor", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    container = document.createElement("div");
    document.body.appendChild(container);
    queryClient = new QueryClient({
      defaultOptions: {
        mutations: { retry: false },
        queries: { retry: false },
      },
    });
    root = createRoot(container);

    mockUseSharedCalendarData.mockReturnValue({
      calendars: [...calendars],
    } as any);
    mockUseIsMobile.mockReturnValue(false);
    mockGetEventNotifications.mockResolvedValue({
      data: { notifications: [] },
      success: true,
    } as any);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    queryClient.clear();
    container.remove();
    consoleErrorSpy.mockRestore();
  });

  it("loads an existing event without triggering a maximum update depth loop", async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <EventEditor
            open={true}
            onOpenChange={() => {}}
            eventToEdit={existingEvent as any}
            onBack={() => {}}
            localSettings={localSettings as any}
            initialEventViewMode="edit"
          />
        </QueryClientProvider>,
      );

      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockGetEventNotifications).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Edit event");
    expect(
      consoleErrorSpy.mock.calls
        .flat()
        .join(" ")
        .includes("Maximum update depth exceeded"),
    ).toBe(false);
  });

  it("uses a bounded mobile drawer height so the footer can stay visible", async () => {
    mockUseIsMobile.mockReturnValue(true);

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <EventEditor
            open={true}
            onOpenChange={() => {}}
            eventToEdit={existingEvent as any}
            onBack={() => {}}
            localSettings={localSettings as any}
            initialEventViewMode="edit"
          />
        </QueryClientProvider>,
      );

      await Promise.resolve();
      await Promise.resolve();
    });

    const drawerContent = container.querySelector(
      '[data-testid="drawer-content"]',
    ) as HTMLDivElement | null;
    const drawerShell = container.querySelector(
      '[data-testid="drawer-shell"]',
    ) as HTMLDivElement | null;
    const drawerMain = container.querySelector(
      '[data-testid="drawer-shell-body"]',
    ) as HTMLDivElement | null;

    expect(drawerContent).not.toBeNull();
    expect(drawerShell).not.toBeNull();
    expect(drawerMain).not.toBeNull();
    expect(drawerContent?.dataset.responsive).toBe("true");
    expect(drawerContent?.dataset.responsiveHeight).toBe("92dvh");
    expect(drawerContent?.textContent).toContain("Edit event");
  });

  it("asks for confirmation before deleting an event", async () => {
    const deleteEvent = jest.fn(async (_eventId: string) => {});
    const onOpenChange = jest.fn();
    const onEventSaved = jest.fn();
    mockUseSharedCalendarData.mockReturnValue({
      calendars: [...calendars],
      deleteEvent,
    } as any);

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <EventEditor
            open={true}
            onOpenChange={onOpenChange}
            onEventSaved={onEventSaved}
            eventToEdit={existingEvent as any}
            onBack={() => {}}
            localSettings={localSettings as any}
          />
        </QueryClientProvider>,
      );

      await Promise.resolve();
      await Promise.resolve();
    });

    const deleteButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Delete",
    );
    await act(async () => {
      deleteButton?.click();
    });

    expect(deleteEvent).not.toHaveBeenCalled();
    expect(findButton("Delete event")).toBeDefined();

    await act(async () => {
      findButton("Delete event").click();
      await Promise.resolve();
    });

    expect(deleteEvent).toHaveBeenCalledWith("event-1");
    expect(findButton("Delete event")).toBeUndefined();
    expect(onEventSaved).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("says a series is declined before it deletes an invitation to it", async () => {
    const deleteRecurringEvent = jest.fn(async (_input: unknown) => ({}));
    mockUseSharedCalendarData.mockReturnValue({
      calendars: [...calendars],
      deleteRecurringEvent,
    } as any);
    const invited = {
      ...existingEvent,
      recurrence: JSON.stringify({ frequency: "weekly", interval: 1 }),
      externalId: "uid-1",
      participants: [{ id: "p-1", eventId: "event-1", userId: "user-1", email: "me@solace.test", role: "attendee", status: "accepted" }],
    };

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <EventEditor
            open={true}
            onOpenChange={() => {}}
            eventToEdit={invited as any}
            onBack={() => {}}
            localSettings={localSettings as any}
          />
        </QueryClientProvider>,
      );
    });
    await act(async () => findButton("Delete").click());
    await act(async () => findButton("All events").click());
    expect(deleteRecurringEvent).not.toHaveBeenCalled();

    await act(async () => findButton("Decline and remove").click());
    expect(deleteRecurringEvent).toHaveBeenCalledWith(expect.objectContaining({ scope: "all" }));
  });

  it("asks before discarding a new event with input and closes a clean one at once", async () => {
    const onOpenChange = jest.fn();
    const draft = { ...existingEvent, id: undefined, title: "" };

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <EventEditor
            open={true}
            onOpenChange={onOpenChange}
            eventToEdit={draft as any}
            onBack={() => {}}
            localSettings={localSettings as any}
          />
        </QueryClientProvider>,
      );
      await Promise.resolve();
    });

    await act(async () => {
      findButton("Cancel").click();
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    onOpenChange.mockClear();

    await act(async () => {
      findButton("Type title").click();
    });
    await act(async () => {
      findButton("Cancel").click();
    });
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(findButton("Discard event")).toBeDefined();

    await act(async () => {
      findButton("Discard event").click();
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(findButton("Discard event")).toBeUndefined();
  });

  it("keeps the form of a failed save open and counts it as unsaved until it is saved or discarded", async () => {
    let failSave: (error: Error) => void = () => {};
    const createEvent = jest.fn(
      () => new Promise((_resolve, reject: (error: Error) => void) => { failSave = reject; }),
    );
    mockUseSharedCalendarData.mockReturnValue({ calendars: [...calendars], createEvent } as any);
    const onOpenChange = jest.fn();
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <EventEditor
            open={true}
            onOpenChange={onOpenChange}
            eventToEdit={{ ...existingEvent, id: undefined, title: "" } as any}
            onBack={() => {}}
            localSettings={localSettings as any}
          />
        </QueryClientProvider>,
      );
      await Promise.resolve();
    });
    expect(hasUnsavedWork(queryClient)).toBe(false);

    await act(async () => findButton("Type title").click());
    expect(hasUnsavedWork(queryClient)).toBe(true);

    await act(async () => findButton("Save").click());
    expect(createEvent).toHaveBeenCalledTimes(1);
    await act(async () => failSave(new Error("offline")));

    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
    const body = container.querySelector<HTMLElement>('[data-testid="event-editor-body"]');
    expect(body?.dataset.title).toBe("Lunch");
    expect(hasUnsavedWork(queryClient)).toBe(true);

    await act(async () => findButton("Cancel").click());
    await act(async () => findButton("Discard event").click());
    act(() => root.unmount());
    expect(hasUnsavedWork(queryClient)).toBe(false);
    root = createRoot(container);
  });

  describe("while a change is still being stored", () => {
    const closeHandle = React.createRef<EventEditorCloseHandle>();
    const onOpenChange = jest.fn();
    const draft = { ...existingEvent, id: undefined, title: "" };
    const title = () =>
      container.querySelector<HTMLElement>('[data-testid="event-editor-body"]')?.dataset.title;
    const show = (event: object, open = true, settings: object = localSettings) =>
      act(async () => {
        root.render(
          <QueryClientProvider client={queryClient}>
            <EventEditor
              open={open}
              onOpenChange={onOpenChange}
              eventToEdit={event as any}
              onBack={() => {}}
              localSettings={settings as any}
              closeHandleRef={closeHandle}
            />
          </QueryClientProvider>,
        );
        await Promise.resolve();
      });
    const deferred = () => {
      let settle: { resolve: (value?: unknown) => void; reject: (error: Error) => void } | undefined;
      const promise = new Promise((resolve, reject) => { settle = { resolve, reject }; });
      return { promise, resolve: (value?: unknown) => settle?.resolve(value), reject: (error: Error) => settle?.reject(error) };
    };

    it("opens what was asked for once the save is done, without asking to discard", async () => {
      const save = deferred();
      mockUseSharedCalendarData.mockReturnValue({ calendars: [...calendars], createEvent: () => save.promise } as any);
      await show(draft);
      await act(async () => findButton("Type title").click());
      await act(async () => findButton("Save").click());

      const openAnother = jest.fn();
      await act(async () => closeHandle.current?.requestLeave(openAnother));
      expect(findButton("Discard event")).toBeUndefined();
      expect(openAnother).not.toHaveBeenCalled();

      await act(async () => save.resolve({ ...existingEvent, id: "created", title: "Lunch" }));
      expect(openAnother).toHaveBeenCalledTimes(1);
      expect(onOpenChange).toHaveBeenCalledTimes(1);
      expect(onOpenChange.mock.invocationCallOrder[0]).toBeLessThan(openAnother.mock.invocationCallOrder[0] ?? 0);
    });

    it("shows the saved event when it is asked for again during its own save", async () => {
      const save = deferred();
      mockUseSharedCalendarData.mockReturnValue({ calendars: [...calendars], updateEvent: () => save.promise } as any);
      (useSettings as jest.Mock).mockReturnValue({ settings: localSettings });
      const palette: { current: ReturnType<typeof useCommandPalette> | null } = { current: null };
      function Host({ events }: { events: any[] }) {
        const value = useCommandPalette();
        React.useEffect(() => { palette.current = value; }, [value]);
        return <CalendarEventPanel events={events} />;
      }
      const showCalendar = (event: object) =>
        act(async () =>
          root.render(
            <QueryClientProvider client={queryClient}>
              <CommandPaletteProvider CommandPaletteComponent={() => null}>
                <Host events={[event]} />
              </CommandPaletteProvider>
            </QueryClientProvider>,
          ),
        );
      await showCalendar(existingEvent);
      await act(async () => palette.current?.openEventEditor(existingEvent as any, { eventViewMode: "edit" }));
      await act(async () => findButton("Type title").click());
      await act(async () => findButton("Save").click());

      const stored = { ...existingEvent, title: "Lunch" };
      await showCalendar(stored);
      await act(async () => palette.current?.openEventEditor(stored as any));
      const refreshed = { ...stored, updatedAt: new Date("2026-04-24T09:05:00.000Z") };
      await showCalendar(refreshed);
      await act(async () => save.resolve(refreshed));
      expect(title()).toBe("Lunch");
    });

    const startSave = async (event: object, calendarData: object) => {
      mockUseSharedCalendarData.mockReturnValue({ calendars: [...calendars], ...calendarData } as any);
      await show(event);
      await act(async () => findButton("Type title").click());
      await act(async () => findButton("Save").click());
    };

    it("asks at once when it is asked again, and says the save is still running", async () => {
      await startSave(draft, { createEvent: () => new Promise(() => {}) });
      await act(async () => closeHandle.current?.requestClose());
      expect(findButton("Close anyway")).toBeUndefined();
      await act(async () => closeHandle.current?.requestClose());
      expect(findButton("Discard event")).toBeUndefined();
      await act(async () => findButton("Close anyway").click());
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it("does not take a double click on another event for asking again", async () => {
      await startSave(draft, { createEvent: () => new Promise(() => {}) });
      await act(async () => closeHandle.current?.requestLeave(() => {}));
      await act(async () => closeHandle.current?.requestLeave(() => {}));
      expect(findButton("Close anyway")).toBeUndefined();
    });

    it("keeps a new event being typed when a setting changes", async () => {
      await show(draft);
      await act(async () => findButton("Type title").click());
      await show(draft, true, { ...localSettings, timezone: "Asia/Tokyo" });
      expect(title()).toBe("Lunch");
    });

    it("closes a discarded draft when what was asked for opens nothing", async () => {
      await show(draft);
      await act(async () => findButton("Type title").click());
      const followLink = jest.fn();
      await act(async () => closeHandle.current?.requestLeave(followLink));
      await act(async () => findButton("Discard event").click());
      expect(onOpenChange).toHaveBeenCalledWith(false);
      expect(followLink).toHaveBeenCalledTimes(1);
    });

    it("returns a cancelled edit to what the event became meanwhile", async () => {
      await show(existingEvent);
      await act(async () => findButton("Edit").click());
      await act(async () => findButton("Type title").click());
      await show({ ...existingEvent, title: "Moved elsewhere" });
      expect(title()).toBe("Lunch");
      await act(async () => findButton("Cancel").click());
      await act(async () => findButton("Discard changes").click());
      expect(title()).toBe("Moved elsewhere");
    });

    it("keeps an event opened on a phone while the last one still slides away", async () => {
      mockUseIsMobile.mockReturnValue(true);
      await show(existingEvent);
      await show(existingEvent, false);
      await show({ ...existingEvent, id: "event-2", title: "Next" });
      await act(async () => findButton("Slid away").click());
      expect(title()).toBe("Next");
    });

    it("closes nothing and forgets the text once a save was abandoned", async () => {
      const save = deferred();
      await startSave(draft, { createEvent: () => save.promise });
      await act(async () => closeHandle.current?.requestClose());
      await act(async () => closeHandle.current?.requestClose());
      await act(async () => findButton("Close anyway").click());
      expect(title()).toBe("");
      onOpenChange.mockClear();

      await act(async () => save.resolve({ ...existingEvent, id: "created", title: "Lunch" }));
      expect(onOpenChange).not.toHaveBeenCalled();
    });

    it("saves nothing offline, so a discarded event is not stored later", async () => {
      const createEvent = jest.fn(() => new Promise(() => {}));
      onlineManager.setOnline(false);
      await startSave(draft, { createEvent });
      onlineManager.setOnline(true);
      expect(createEvent).not.toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalledWith("You’re offline. Save again once you’re connected.", expect.anything());
      expect(title()).toBe("Lunch");
      await act(async () => findButton("Save").click());
      expect(createEvent).toHaveBeenCalledTimes(1);
    });

    it("closes when an edit is cancelled during its save", async () => {
      const save = deferred();
      mockUseSharedCalendarData.mockReturnValue({ calendars: [...calendars], updateEvent: () => save.promise } as any);
      await show(existingEvent);
      await act(async () => findButton("Edit").click());
      await act(async () => findButton("Save").click());
      await act(async () => findButton("Cancel").click());
      await act(async () => findButton("Cancel").click());
      await act(async () => findButton("Close anyway").click());
      expect(onOpenChange).toHaveBeenCalledWith(false);
      onOpenChange.mockClear();
      const openAnother = jest.fn();
      await act(async () => closeHandle.current?.requestLeave(openAnother));
      expect(openAnother).toHaveBeenCalledTimes(1);

      await act(async () => save.resolve(existingEvent));
      expect(onOpenChange).not.toHaveBeenCalled();
    });

    it("does not bring discarded edits back on a phone", async () => {
      mockUseIsMobile.mockReturnValue(true);
      await show(existingEvent);
      await act(async () => findButton("Edit").click());
      await act(async () => findButton("Type title").click());
      await act(async () => closeHandle.current?.requestClose());
      await act(async () => findButton("Discard changes").click());
      await show(existingEvent, false);
      await show(existingEvent);
      expect(title()).toBe("Planning");
    });

    it("stops asking once the editor closed for another reason", async () => {
      await show(draft);
      await act(async () => findButton("Type title").click());
      await act(async () => closeHandle.current?.requestClose());
      expect(findButton("Discard event")).toBeDefined();
      await show(draft, false);
      expect(findButton("Discard event")).toBeUndefined();
      await show(draft);
      expect(findButton("Discard event")).toBeUndefined();
    });

    it("leaves another event alone when an abandoned save ends", async () => {
      const save = deferred();
      const updateEvent = jest.fn(async () => existingEvent);
      await startSave(draft, { createEvent: () => save.promise, updateEvent });
      await act(async () => closeHandle.current?.requestClose());
      await act(async () => closeHandle.current?.requestLeave(() => {}));
      await act(async () => findButton("Close anyway").click());
      await show(existingEvent);
      onOpenChange.mockClear();

      await act(async () => save.resolve({ ...existingEvent, id: "created", title: "Lunch" }));
      expect(toast.success).toHaveBeenCalledWith('Event "Lunch" created');
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(title()).toBe("Planning");
    });

    it("still asks when the event turns out to be deleted elsewhere", async () => {
      const save = deferred();
      await startSave(draft, { createEvent: () => save.promise });
      const openAnother = jest.fn();
      await act(async () => closeHandle.current?.requestLeave(openAnother));
      await act(async () => save.reject(Object.assign(new Error("gone"), { code: "EVENT_NOT_FOUND", statusCode: 404 })));
      await act(async () => findButton("Discard event").click());
      expect(openAnother).toHaveBeenCalledTimes(1);
    });

    it("closes a cancelled edit whose event was deleted elsewhere", async () => {
      const save = deferred();
      mockUseSharedCalendarData.mockReturnValue({ calendars: [...calendars], updateEvent: () => save.promise } as any);
      await show(existingEvent);
      await act(async () => findButton("Edit").click());
      await act(async () => findButton("Type title").click());
      await act(async () => findButton("Save").click());
      await act(async () => findButton("Cancel").click());
      await act(async () => save.reject(Object.assign(new Error("gone"), { code: "EVENT_NOT_FOUND", statusCode: 404 })));
      await act(async () => findButton("Discard event").click());
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it("keeps the request when Save is pressed again", async () => {
      const save = deferred();
      await startSave(draft, { createEvent: () => save.promise });
      const openAnother = jest.fn();
      await act(async () => closeHandle.current?.requestLeave(openAnother));
      await act(async () => findButton("Save").click());
      await act(async () => save.resolve({ ...existingEvent, id: "created", title: "Lunch" }));
      expect(openAnother).toHaveBeenCalledTimes(1);
    });

    it("cannot be swiped away on a phone", async () => {
      mockUseIsMobile.mockReturnValue(true);
      mockUseSharedCalendarData.mockReturnValue({ calendars: [...calendars], createEvent: () => new Promise(() => {}) } as any);
      const dismissible = () => container.querySelector<HTMLElement>('[data-testid="drawer"]')?.dataset.dismissible;
      await show({ ...draft, title: "Copied" });
      expect(dismissible()).toBe("true");
      await act(async () => findButton("Save").click());
      expect(dismissible()).toBe("false");
    });

    it("saves another event while a delete is running", async () => {
      const createEvent = jest.fn(() => new Promise(() => {}));
      mockUseSharedCalendarData.mockReturnValue({ calendars: [...calendars], createEvent, deleteEvent: () => new Promise(() => {}) } as any);
      await show(existingEvent);
      await act(async () => findButton("Delete").click());
      await act(async () => findButton("Delete event").click());
      await startSave(draft, { createEvent });
      expect(createEvent).toHaveBeenCalledTimes(1);
    });

    it("asks to discard when the save failed after something else was asked for", async () => {
      const save = deferred();
      mockUseSharedCalendarData.mockReturnValue({ calendars: [...calendars], createEvent: () => save.promise } as any);
      await show(draft);
      await act(async () => findButton("Type title").click());
      await act(async () => findButton("Save").click());
      const openAnother = jest.fn();
      await act(async () => closeHandle.current?.requestLeave(openAnother));

      await act(async () => save.reject(new Error("offline")));
      expect(title()).toBe("Lunch");
      expect(openAnother).not.toHaveBeenCalled();
      expect(onOpenChange).not.toHaveBeenCalled();
      await act(async () => findButton("Discard event").click());
      expect(openAnother).toHaveBeenCalledTimes(1);
    });

    it("keeps an event opened during a delete", async () => {
      const deletion = deferred();
      mockUseSharedCalendarData.mockReturnValue({ calendars: [...calendars], deleteEvent: () => deletion.promise } as any);
      await show(existingEvent);
      await act(async () => findButton("Delete").click());
      await act(async () => findButton("Delete event").click());

      await show(draft);
      await act(async () => findButton("Type title").click());
      await act(async () => deletion.resolve());
      expect(toast.success).toHaveBeenCalledWith('Event "Planning" deleted');
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(title()).toBe("Lunch");
    });

    it.each([
      ["accepted", { ...existingEvent, title: "Answered" }],
      ["removed", { deleted: true }],
    ])("keeps an event opened while an invitation is %s", async (_outcome, result) => {
      const answer = deferred();
      (calendarApiService.respondToInvitation as jest.Mock).mockReturnValue(answer.promise);
      mockUseSharedCalendarData.mockReturnValue({ calendars: [...calendars], refetchEvents: async () => undefined } as any);
      await show({
        ...existingEvent,
        participants: [
          { id: "p1", eventId: "event-1", userId: "user-1", email: "me@example.com", role: "attendee", status: "pending" },
        ],
      });
      await act(async () => findButton("Going").click());
      expect(calendarApiService.respondToInvitation).toHaveBeenCalledTimes(1);

      await show(draft);
      await act(async () => findButton("Type title").click());
      await act(async () => answer.resolve(result));
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(title()).toBe("Lunch");
    });
  });

  it("opens a new event with the guest it was asked for", async () => {
    const draft = {
      ...existingEvent,
      id: undefined,
      title: "",
      participants: [
        { id: "", eventId: "", email: "mara@example.com", displayName: "Mara", role: "attendee", status: "pending" },
      ],
    };

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <EventEditor
            open={true}
            onOpenChange={jest.fn()}
            eventToEdit={draft as any}
            onBack={() => {}}
            localSettings={localSettings as any}
          />
        </QueryClientProvider>,
      );
      await Promise.resolve();
    });

    const body = document.querySelector<HTMLElement>('[data-testid="event-editor-body"]');
    expect(body?.dataset.guests).toBe("mara@example.com");
  });

  it("routes a host's close request through the discard check", async () => {
    const onOpenChange = jest.fn();
    const closeHandle = React.createRef<EventEditorCloseHandle>();
    const draft = { ...existingEvent, id: undefined, title: "" };

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <EventEditor
            open={true}
            onOpenChange={onOpenChange}
            eventToEdit={draft as any}
            onBack={() => {}}
            localSettings={localSettings as any}
            closeHandleRef={closeHandle}
          />
        </QueryClientProvider>,
      );
      await Promise.resolve();
    });

    await act(async () => {
      closeHandle.current?.requestClose();
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    onOpenChange.mockClear();

    await act(async () => {
      findButton("Type title").click();
    });
    await act(async () => {
      closeHandle.current?.requestClose();
    });
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(findButton("Discard event")).toBeDefined();
  });

  it("restores the stored event when edits are cancelled", async () => {
    mockUseIsMobile.mockReturnValue(true);
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <EventEditor
            open={true}
            onOpenChange={() => {}}
            eventToEdit={existingEvent as any}
            onBack={() => {}}
            localSettings={localSettings as any}
            initialEventViewMode="edit"
          />
        </QueryClientProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const body = () =>
      container.querySelector('[data-testid="event-editor-body"]') as HTMLElement;
    await act(async () => {
      findButton("Type title").click();
    });
    expect(body().dataset.title).toBe("Lunch");

    await act(async () => {
      findButton("Cancel").click();
    });
    expect(findButton("Discard changes")).toBeDefined();

    await act(async () => {
      findButton("Discard changes").click();
      await Promise.resolve();
    });
    expect(body().dataset.title).toBe("Planning");
    expect(body().dataset.viewMode).toBe("true");
  });
});

function findButton(label: string): HTMLButtonElement {
  return Array.from(container.querySelectorAll("button")).find(
    (candidate) => candidate.textContent === label,
  ) as HTMLButtonElement;
}
