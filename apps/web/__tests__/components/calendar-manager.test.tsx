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
import { createRoot, type Root } from "react-dom/client";

jest.mock("../../components/calendar-data-provider", () => ({
  useSharedCalendarData: jest.fn(),
}));

jest.mock("../../components/command-palette/index", () => ({
  PRESET_COLORS: ["blue", "red"],
  resetCalendarForm: jest.fn(),
  validateCalendarForm: jest.fn(() => ({})),
  handleCalendarCreate: jest.fn(),
  handleCalendarUpdate: jest.fn(),
  handleCalendarDelete: jest.fn(),
  SettingToggleRow: ({ children }: { children?: React.ReactNode }) => (
    <div>{children}</div>
  ),
  ToggleIndicator: () => <span />,
}));

jest.mock("../../components/command-palette/calendar-utils", () => ({
  resetCalendarForm: jest.fn(),
  handleCalendarCreate: jest.fn(),
  handleCalendarUpdate: jest.fn(),
  handleCalendarDelete: jest.fn(),
}));

jest.mock("../../lib/calendar-api-service", () => ({
  calendarApiService: {
    getSubscriptions: jest.fn(async () => []),
  },
}));

jest.mock("../../hooks/use-settings", () => ({
  useSettings: () => ({ settings: { timezone: "Europe/Amsterdam" } }),
}));

jest.mock("../../lib/ics-download", () => ({ saveIcsFile: jest.fn() }));

jest.mock("@workspace/calendar-client", () => ({
  ...jest.requireActual<object>("@workspace/calendar-client"),
  loadCalendarIcsExport: jest.fn(async () => ({ icsContent: "BEGIN:VCALENDAR", filename: "solace-calendars.ics" })),
}));

const mockConfirmActionToast = jest.fn();

jest.mock("../../components/settings/settings-confirm-toast", () => ({
  confirmActionToast: (...args: unknown[]) => mockConfirmActionToast(...args),
}));

jest.mock("sonner", () => ({
  toast: {
    error: jest.fn(),
    success: jest.fn(),
  },
}));

jest.mock("@workspace/ui/components/calendar", () => ({
  EncryptionStatusBadge: ({
    asIcon,
    item,
  }: {
    asIcon?: boolean;
    item: { id?: string; name?: string };
  }) => {
    if (asIcon) {
      return <span data-testid={`badge-${item.id ?? item.name ?? "icon"}`} />;
    }

    return (
      <button
        type="button"
        data-testid={`badge-${item.id ?? item.name ?? "button"}`}
      >
        badge
      </button>
    );
  },
  getColorSwatchValue: () => "#2563eb",
  useCalendarContext: () => ({
    toggleCalendarVisibility: jest.fn(),
    isCalendarVisible: () => true,
  }),
}));

jest.mock("lucide-react", () => {
  const Icon = () => null;

  return {
    AlertTriangle: Icon,
    Check: Icon,
    ChevronLeft: Icon,
    ChevronRight: Icon,
    CircleX: Icon,
    Copy: Icon,
    Download: Icon,
    Eye: Icon,
    EyeOff: Icon,
    Globe: Icon,
    Link2: Icon,
    Loader2: Icon,
    Plus: Icon,
    RefreshCw: Icon,
    Save: Icon,
    ShieldCheck: Icon,
    Star: Icon,
    Tag: Icon,
    Trash2: Icon,
  };
});

import { loadCalendarIcsExport } from "@workspace/calendar-client";
import { useSharedCalendarData } from "../../components/calendar-data-provider";
import { saveIcsFile } from "../../lib/ics-download";
import { handleCalendarDelete } from "../../components/command-palette/calendar-utils";
import { calendarApiService } from "../../lib/calendar-api-service";
import { CalendarManager } from "../../components/calendar-manager";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const mockUseSharedCalendarData = useSharedCalendarData as jest.MockedFunction<
  typeof useSharedCalendarData
>;

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

const mockCalendarApiService = jest.mocked(calendarApiService);

describe("CalendarManager", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
        },
      },
    });

    mockUseSharedCalendarData.mockReturnValue({
      calendars: [
        {
          color: "blue",
          encryptionState: "encrypted",
          id: "cal-1",
          isDefault: true,
          isSyncOnly: false,
          kind: "owned",
          name: "Primary",
        },
      ],
    } as any);
    mockCalendarApiService.getSubscriptions.mockResolvedValue([]);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    jest.clearAllMocks();
  });

  it("renders calendar rows without encryption badges", async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <CalendarManager
            currentView="calendars"
            onBack={() => {}}
            onGoToSubscriptions={() => {}}
            onNavigateTo={() => {}}
          />
        </QueryClientProvider>,
      );

      await Promise.resolve();
    });

    const calendarRow = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent?.includes("Primary"),
    );

    expect(calendarRow).toBeDefined();
    expect(calendarRow?.querySelector("button")).toBeNull();
    expect(
      container.querySelector('[data-testid="badge-cal-1"]'),
    ).toBeNull();
  });

  it("exports a calendar from its page as a file built in the browser, with no export or trash on the calendar list", async () => {
    const renderView = (currentView: "calendars" | "calendar-edit") =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <CalendarManager
            currentView={currentView}
            onBack={() => {}}
            onGoToSubscriptions={() => {}}
            onNavigateTo={() => {}}
          />
        </QueryClientProvider>,
      );
    await act(async () => {
      renderView("calendars");
      await Promise.resolve();
    });
    for (const misplaced of ["Export all calendars", "Trash", "Categories"]) {
      expect(container.textContent).not.toContain(misplaced);
    }

    act(() => {
      Array.from(container.querySelectorAll("button"))
        .find((element) => element.textContent?.includes("Primary"))
        ?.click();
    });
    await act(async () => {
      renderView("calendar-edit");
      await Promise.resolve();
    });
    await act(async () => {
      Array.from(container.querySelectorAll("button"))
        .find((element) => element.textContent?.includes("Export as .ics"))
        ?.click();
      await Promise.resolve();
    });

    expect(loadCalendarIcsExport).toHaveBeenCalledWith(calendarApiService, {
      calendars: [expect.objectContaining({ id: "cal-1" })],
      timezone: "Europe/Amsterdam",
    });
    expect(saveIcsFile).toHaveBeenCalledWith({
      icsContent: "BEGIN:VCALENDAR",
      filename: "solace-calendars.ics",
    });
  });

  it("asks before deleting a calendar and all of its events", async () => {
    const renderView = (currentView: "calendars" | "calendar-edit") =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <CalendarManager
            currentView={currentView}
            onBack={() => {}}
            onGoToSubscriptions={() => {}}
            onNavigateTo={() => {}}
          />
        </QueryClientProvider>,
      );
    const findButton = (text: string) =>
      Array.from(container.querySelectorAll("button")).find(
        (element) => element.textContent?.trim() === text,
      );

    await act(async () => {
      renderView("calendars");
      await Promise.resolve();
    });
    act(() => {
      Array.from(container.querySelectorAll("button"))
        .find((element) => element.textContent?.includes("Primary"))
        ?.click();
    });
    await act(async () => {
      renderView("calendar-edit");
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="badge-cal-1"]')).toBeNull();

    act(() => findButton("Delete")?.click());
    expect(handleCalendarDelete).not.toHaveBeenCalled();
    expect(mockConfirmActionToast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Delete “Primary”?",
        confirmLabel: "Delete calendar",
        destructive: true,
      }),
    );

    const options = mockConfirmActionToast.mock.calls[0]?.[0] as {
      onConfirm: () => void;
    };
    act(() => options.onConfirm());
    expect(handleCalendarDelete).toHaveBeenCalledWith(
      expect.objectContaining({ id: "cal-1" }),
      expect.anything(),
      expect.any(Function),
      expect.any(Function),
    );
  });

  it.each(["calendars", "calendar-create"] as const)(
    "names the %s back button and focuses it visibly",
    async (currentView) => {
      const onBack = jest.fn();
      await act(async () => {
        root.render(
          <QueryClientProvider client={queryClient}>
            <CalendarManager
              currentView={currentView}
              onBack={onBack}
              onGoToSubscriptions={() => {}}
              onNavigateTo={() => {}}
            />
          </QueryClientProvider>,
        );

        await Promise.resolve();
      });

      const back = container.querySelector<HTMLButtonElement>(
        'button[aria-label^="Back"]',
      );

      expect(back?.className).toContain("focus-visible:");
      act(() => back?.click());
      expect(onBack).toHaveBeenCalledTimes(1);
    },
  );
});
