/** @jest-environment jsdom */

import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { renderToStaticMarkup } from "react-dom/server.node";

jest.mock("lucide-react", () => {
  const Icon = () => null;

  return {
    ArrowLeft: Icon,
    BookOpen: Icon,
    Calendar: Icon,
    Check: Icon,
    CheckIcon: Icon,
    ChevronDownIcon: Icon,
    ChevronLeft: Icon,
    ChevronRight: Icon,
    ChevronUpIcon: Icon,
    Clock: Icon,
    Bell: Icon,
    Key: Icon,
    Keyboard: Icon,
    Loader2: Icon,
    Lock: Icon,
    Mail: Icon,
    Search: Icon,
    Send: Icon,
    Shield: Icon,
    Smartphone: Icon,
  };
});

jest.mock("../../hooks/use-private-search-index-controls", () => ({
  usePrivateSearchIndexControls: () => ({
    enabled: false,
    paused: false,
    consent: "undecided",
    hasMadeChoice: false,
    isClearing: false,
    enable: jest.fn(),
    disable: jest.fn(),
    accept: jest.fn(),
    decline: jest.fn(),
    pause: jest.fn(),
    resume: jest.fn(),
    clearIndex: jest.fn(),
  }),
}));

jest.mock("sonner", () => ({
  toast: {
    success: jest.fn(),
    error: jest.fn(),
  },
}));

jest.mock("../../lib/calendar-api-service", () => ({
  calendarApiService: {
    sendTestPushNotification: jest.fn(async () => ({
      success: true,
      jobId: "job-1",
    })),
    listPushDevices: jest.fn(async () => ({ devices: [] })),
  },
}));

jest.mock("../../components/calendar-data-provider", () => ({
  useSharedCalendarData: () => ({
    calendars: [],
    updateCalendar: jest.fn(),
    refetchCalendars: jest.fn(),
  }),
}));

import {
  PUSH_DEVICES_SECTION,
  SOLACE_CALENDAR_IOS_BUNDLE_ID,
} from "@workspace/calendar-core";
import type { UserSettings } from "@/lib/types/calendar";
import { CalendarDefaultsSettings } from "../../components/command-palette/calendar-defaults-settings";
import { NotificationSettingsView } from "../../components/command-palette/notification-settings";
import { SecuritySettings } from "../../components/command-palette/security-settings";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

describe("settings toggle rows", () => {
  it("renders security encryption as informational text without a toggle", () => {
    const html = renderToStaticMarkup(
      <SecuritySettings
        localSettings={{} as any}
        updateSetting={jest.fn()}
        goBack={() => {}}
        goForward={() => {}}
      />,
    );

    expect(html).toContain("Event Encryption");
    expect(html).toContain("encrypted on your device");
    expect(html).toContain("participants remain readable to the server");
    expect(html).toContain("invitations share readable details");
    expect(html).not.toContain("Full Event Encryption");
    expect(html).toContain("Mail Encryption");
    expect(html).toContain("Drafts and Sent copies, including their attachments");
    expect(html).not.toMatch(/\bmay\b/i);
  });

  it("renders email and app toggles plus registered devices", () => {
    const html = renderToStaticMarkup(
      <NotificationSettingsView
        localSettings={
          {
            emailNotifications: true,
            pushNotifications: true,
          } as any
        }
        updateSetting={jest.fn()}
        goBack={() => {}}
        isSendingTest={false}
        onSendTest={() => {}}
        devices={[
          {
            id: "dev-1",
            platform: "ios",
            bundleId: SOLACE_CALENDAR_IOS_BUNDLE_ID,
            environment: "production",
            isEnabled: true,
            lastSeenAt: new Date("2026-08-26T10:00:00.000Z"),
            createdAt: new Date("2026-08-01T10:00:00.000Z"),
          },
        ]}
        devicesLoading={false}
        devicesError={false}
      />,
    );

    expect(html).toContain("Email reminders");
    expect(html).toContain("App notifications");
    expect(html).toContain("Mail");
    expect(html).toContain("iPhone");
    expect(html).toContain("Send test notification");
    expect(html).toContain("Devices");
    expect(html).toContain("Last seen");
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="true"');
  });

  it("shows only the paused device message when app notifications are off", () => {
    const html = renderToStaticMarkup(
      <NotificationSettingsView
        localSettings={
          {
            emailNotifications: true,
            pushNotifications: false,
          } as any
        }
        updateSetting={jest.fn()}
        goBack={() => {}}
        isSendingTest={false}
        onSendTest={() => {}}
        devices={[
          {
            id: "dev-1",
            platform: "ios",
            bundleId: SOLACE_CALENDAR_IOS_BUNDLE_ID,
            environment: "production",
            isEnabled: true,
            lastSeenAt: new Date("2026-08-26T10:00:00.000Z"),
            createdAt: new Date("2026-08-01T10:00:00.000Z"),
          },
        ]}
        devicesLoading={true}
        devicesError={true}
      />,
    );

    expect(html).toContain(PUSH_DEVICES_SECTION.paused);
    expect(html).not.toContain(PUSH_DEVICES_SECTION.loading);
    expect(html).not.toContain(PUSH_DEVICES_SECTION.error);
    expect(html).not.toContain(PUSH_DEVICES_SECTION.empty);
    expect(html).not.toContain("Last seen");
  });

  it.each([
    [undefined, "true"],
    [true, "true"],
    [false, "false"],
  ])("renders keyboard shortcuts %s as checked=%s", (keyboardShortcuts, checked) => {
    const settings: Pick<
      UserSettings,
      "defaultView" | "weekStartDay" | "keyboardShortcuts"
    > = { defaultView: "week", weekStartDay: 1, keyboardShortcuts };
    const html = renderToStaticMarkup(
      <CalendarDefaultsSettings
        localSettings={settings as UserSettings}
        updateSetting={jest.fn()}
        goBack={() => {}}
        workingDaysList={[1, 2, 3, 4, 5]}
      />,
    );

    expect(html).toContain("Keyboard shortcuts");
    expect(html).toContain("press ? for the list");
    expect(html).toMatch(
      new RegExp(`role="switch" aria-checked="${checked}"[^>]*>(?:(?!role="switch").)*Keyboard shortcuts`),
    );
  });
});
