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
import {
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";
import { resolveMailSignerReview } from "@workspace/calendar-core";
import { classifyMessageEncryption } from "@/lib/mail/message-security";
import { clearQuickReplyDrafts } from "@/lib/mail/quick-reply-drafts";
import { MessageReaderReplyActions } from "@/components/mail/message-reader/message-reader-reply-actions";

let mockDetailsBeside = false;
let mockWideDialog = false;

// jsdom does not implement matchMedia
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: jest.fn((query: string) => ({
    matches:
      (mockDetailsBeside && query === "(min-width: 1400px)") || (mockWideDialog && query === "(min-width: 640px)"),
    media: query,
    onchange: null,
    addListener: jest.fn(),
    removeListener: jest.fn(),
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    dispatchEvent: jest.fn(),
  })),
});

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

Object.defineProperty(navigator, "clipboard", {
  writable: true,
  value: { writeText: jest.fn().mockImplementation(() => Promise.resolve()) },
});

let mockResolvedTheme = "light";
jest.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: mockResolvedTheme }) }));

jest.mock("@/hooks/use-unlocked-user-id", () => ({ useUnlockedUserId: () => "user-1" }));

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, onNavigate, ...rest }: any) => (
    <a
      href={String(href)}
      onClick={(event) => {
        event.preventDefault();
        onNavigate?.();
      }}
      {...rest}
    />
  ),
}));

jest.mock("sonner", () => ({
  toast: Object.assign(jest.fn(), {
    error: jest.fn(),
    success: jest.fn(),
  }),
}));

jest.mock("@workspace/ui/hooks", () => ({
  useIsMobile: () => false,
  usePrefersReducedMotion: () => false,
}));

jest.mock("@workspace/ui/lib/utils", () => ({
  cn: (...args: string[]) => args.filter(Boolean).join(" "),
}));

jest.mock("@workspace/ui/components/ui/popover", () => ({
  Popover: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PopoverTrigger: ({ children, asChild }: any) =>
    asChild ? children : <button>{children}</button>,
  PopoverContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));

jest.mock("@workspace/ui/components/ui/drawer", () => ({
  Drawer: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DrawerContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DrawerHeader: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DrawerTitle: ({ children }: { children: React.ReactNode }) => (
    <h2>{children}</h2>
  ),
  DrawerClose: ({ children, asChild }: any) =>
    asChild ? children : <button>{children}</button>,
}));

jest.mock("@workspace/ui/components/ui/button", () => ({
  Button: ({
    children,
    onClick,
    disabled,
    "aria-label": ariaLabel,
    asChild,
    ...rest
  }: any) =>
    asChild ? (
      children
    ) : (
      <button
        onClick={onClick}
        disabled={disabled}
        aria-label={ariaLabel}
        {...rest}
      >
        {children}
      </button>
    ),
}));

jest.mock("@workspace/ui/components/ui/separator", () => ({
  Separator: ({ className, orientation }: any) => (
    <hr className={className} data-orientation={orientation} aria-hidden />
  ),
}));

jest.mock("@workspace/ui/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children, asChild }: any) =>
    asChild ? children : <span>{children}</span>,
  TooltipContent: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
  SimpleTooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

jest.mock("@workspace/ui/components/ui/dropdown-menu", () => {
  const Passthrough = ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  );
  const PassthroughItem = ({ children, onClick, className }: any) => (
    <button onClick={onClick} className={className}>
      {children}
    </button>
  );
  const SubTrigger = ({ children }: any) => <button>{children}</button>;
  return {
    DropdownMenu: Passthrough,
    DropdownMenuTrigger: ({ children, asChild }: any) =>
      asChild ? children : <button>{children}</button>,
    DropdownMenuContent: Passthrough,
    DropdownMenuGroup: Passthrough,
    DropdownMenuItem: PassthroughItem,
    DropdownMenuSeparator: () => <hr />,
    DropdownMenuSub: Passthrough,
    DropdownMenuSubTrigger: SubTrigger,
    DropdownMenuSubContent: Passthrough,
  };
});

jest.mock("@workspace/ui/components/ui/collapsible", () => ({
  Collapsible: ({ children, defaultOpen }: any) => (
    <div data-state={defaultOpen ? "open" : "closed"}>{children}</div>
  ),
  CollapsibleTrigger: ({ children, asChild }: any) =>
    asChild ? children : <button>{children}</button>,
  CollapsibleContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));

jest.mock("lucide-react", () => {
  const Icon = ({ "aria-hidden": _h, ...props }: any) => (
    <svg data-testid={props["data-testid"]} {...props} />
  );
  const icons: Record<string, typeof Icon> = {
    Archive: Icon,
    Bell: Icon,
    ChevronDown: Icon,
    ChevronLeft: Icon,
    ChevronRight: Icon,
    Check: Icon,
    Copy: Icon,
    Download: Icon,
    Eye: Icon,
    EllipsisVertical: Icon,
    FileText: Icon,
    FolderInput: Icon,
    Forward: Icon,
    Inbox: Icon,
    Lock: Icon,
    Loader2: Icon,
    MailOpen: Icon,
    CalendarDays: Icon,
    Clock: Icon,
    MapPin: Icon,
    ExternalLink: Icon,
    MoreHorizontal: Icon,
    Paperclip: Icon,
    Pin: Icon,
    Plus: Icon,
    Reply: Icon,
    Send: Icon,
    ShieldAlert: Icon,
    OctagonAlert: Icon,
    ShieldCheck: Icon,
    Smile: Icon,
    Star: Icon,
    Tag: Icon,
    Trash2: Icon,
    X: Icon,
  };
  return new Proxy(icons, {
    get: (target, prop) =>
      typeof prop === "string" ? (target[prop] ?? Icon) : Icon,
  });
});

jest.mock("@/components/mail/mail-avatar", () => ({
  SenderAvatar: ({ email }: { email: string }) => (
    <div data-testid="sender-avatar">{email[0]?.toUpperCase()}</div>
  ),
}));

jest.mock("@/components/mail/attachment-preview-dialog", () => ({
  PdfAttachmentThumbnail: () => <div data-testid="pdf-thumbnail" />,
}));

jest.mock("@/lib/mail/message-security", () => ({
  classifyMessageEncryption: jest.fn(() => "plain"),
  extractMessageBodies: (msg: any) => ({
    text: msg.bodyValues?.["1"]?.value ?? null,
    html: null,
  }),
}));

jest.mock("@/components/mail/mail-helpers", () => ({
  formatAddressFull: (addresses: any[]) =>
    addresses?.map((a: any) => a.email).join(", ") ?? "",
  formatMessageDate: (value: string) => value,
}));

jest.mock("@/lib/calendar-api-service", () => ({
  calendarApiService: {
    getEvent: jest.fn(),
    getInvitationByExternalId: jest.fn(),
    importInvitationIcs: jest.fn(),
    declineInvitationIcs: jest.fn(),
    respondToInvitation: jest.fn(),
    deleteEvent: jest.fn(),
    sealImportedInvitationIfNeeded: jest.fn(),
    getCalendars: jest.fn(),
    getEventNotifications: jest.fn(),
    getEvents: jest.fn(),
  },
}));

import { toast } from "sonner";
import {
  MessageReader,
  type MessageReaderProps,
} from "@/components/mail/message-reader";
import { calendarApiService } from "@/lib/calendar-api-service";
import { takeNewEventSeed } from "@/lib/new-event-seed";
import { composeBridgeRef } from "@/components/mail/mail-compose-bridge";

const mockToast = jest.mocked(toast);

const mockCalendarApiService = jest.mocked(calendarApiService);

const baseMessage = {
  id: "msg-1",
  subject: "Hello World",
  from: [{ name: "Alice Smith", email: "alice@example.com" }],
  to: [{ name: "Bob", email: "bob@example.com" }],
  receivedAt: "2024-03-15T10:00:00Z",
  keywords: {},
  bodyValues: { "1": { value: "Hello, this is the message body." } },
};

const defaultProps: MessageReaderProps = {
  message: baseMessage as any,
  plaintext: "Hello, this is the message body.",
  timeFormat: "24h",
  decryptedHtml: null,
  signatureVerificationState: "not_signed",
  decryptError: null,
  accountEncryptedAtRest: false,
  isBusy: false,
  mailboxes: [],
  currentMailboxId: null,
  labels: [],
  onReply: jest.fn(),
  onForward: jest.fn(),
  onDelete: jest.fn(),
  onMove: jest.fn(),
  onMarkAsUnread: jest.fn(),
};

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  jest.mocked(classifyMessageEncryption).mockReturnValue("plain");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
  mockCalendarApiService.getEvent.mockResolvedValue({
    id: "event-1",
    title: "Planning sync",
    description: "Discuss launch details.",
    start: new Date("2026-05-13T09:00:00Z"),
    end: new Date("2026-05-13T10:00:00Z"),
    allDay: false,
    location: "Room 42",
    calendarId: "cal-1",
    calendar: { id: "cal-1", name: "Work" },
    userId: "user-1",
    createdAt: new Date("2026-05-01T00:00:00Z"),
    updatedAt: new Date("2026-05-01T00:00:00Z"),
  } as any);
  mockCalendarApiService.getInvitationByExternalId.mockResolvedValue(null);
  mockCalendarApiService.importInvitationIcs.mockResolvedValue({
    messagesScanned: 1,
    icsPartsFound: 1,
    eventsCreated: 1,
    eventsUpdated: 0,
    eventsDeleted: 0,
    errors: [],
  });
  mockCalendarApiService.respondToInvitation.mockResolvedValue({
    id: "event-1",
  } as any);
  mockCalendarApiService.deleteEvent.mockResolvedValue({
    success: true,
    message: "Event deleted successfully",
    deletedEventId: "event-1",
  } as any);
  mockCalendarApiService.sealImportedInvitationIfNeeded.mockImplementation(
    async (event) => event,
  );
});

afterEach(() => {
  clearQuickReplyDrafts();
  mockDetailsBeside = false;
  localStorage.removeItem("mail:composeSettings");
  act(() => {
    root.unmount();
  });
  container.remove();
  jest.clearAllMocks();
});

async function waitForCalendarInvitation(): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (
      mockCalendarApiService.importInvitationIcs.mock.calls.length > 0 ||
      container.textContent?.includes("Going")
    ) {
      return;
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
}

async function waitForText(
  substring: string,
  timeoutMs: number = 2000,
): Promise<void> {
  const startedAt = Date.now();
  while (!container.textContent?.includes(substring)) {
    if (Date.now() - startedAt >= timeoutMs) {
      throw new Error(
        `Timed out waiting for text "${substring}". Got: ${container.textContent?.slice(0, 400) ?? ""}`,
      );
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
}

function render(props: Partial<MessageReaderProps> = {}) {
  act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <MessageReader {...defaultProps} {...props} />
      </QueryClientProvider>,
    );
  });
}

describe("MessageReader — empty state", () => {
  it("shows placeholder when no message is selected", () => {
    render({ message: null });
    expect(container.textContent).toContain("Select a conversation");
  });
});

describe("MessageReader — email header", () => {
  it("renders subject line", () => {
    render();
    expect(container.textContent).toContain("Hello World");
  });

  it("shows the header with pulsing lines for the body while its conversation loads", () => {
    render({ loading: { conversation: true } });
    expect(container.textContent).toContain("Hello World");
    expect(container.querySelector("[aria-busy]")?.textContent).toContain("Loading message");
    expect(container.textContent).not.toContain("Hello, this is the message body.");

    render({ loading: { conversation: false } });
    expect(container.querySelector("[aria-busy]")).toBeNull();
    expect(container.textContent).toContain("Hello, this is the message body.");
  });

  it("renders sender avatar", () => {
    render();
    expect(
      container.querySelector("[data-testid='sender-avatar']"),
    ).not.toBeNull();
  });

  it("renders From address", () => {
    render();
    expect(container.textContent).toContain("alice@example.com");
  });

  it("renders To address", () => {
    render();
    // Header shows the recipient name, not the raw email.
    expect(container.textContent).toContain("Bob");
  });

  it("counts Cc recipients in the header and lists them when the recipients open", () => {
    render({
      message: {
        ...baseMessage,
        cc: [{ name: "Charlie", email: "charlie@example.com" }],
      } as any,
    });
    const recipients = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Recipients:"),
    );
    expect(recipients?.textContent).toContain("Recipients: to Bob & 1 other");
    act(() => recipients?.click());
    expect(document.body.textContent).toContain("Cc");
    expect(document.body.textContent).toContain("Charlie");
  });

  it("renders (No subject) when subject is empty", () => {
    render({ message: { ...baseMessage, subject: null } as any });
    expect(container.textContent).toContain("(No subject)");
  });
});

describe("MessageReader — links", () => {
  afterEach(() => {
    mockWideDialog = false;
  });

  it("shows the address and copies it on a wide window", async () => {
    mockWideDialog = true;
    render({ plaintext: "Read https://example.com/news?id=1 today" });
    await act(async () => container.querySelector<HTMLElement>('a[href*="/mail/link#"]')?.click());
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("https://example.com/news?id=1");
    expect(dialog?.querySelector("strong")?.textContent).toBe("example.com");
    expect(document.activeElement).toBe(dialog);
    await act(async () => dialog?.querySelector<HTMLElement>('button[aria-label="Copy link"]')?.click());
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("https://example.com/news?id=1");
  });

  it("asks before a clicked link opens, and opens it in a tab without an opener", () => {
    const open = jest.spyOn(window, "open").mockReturnValue(null);
    render({ plaintext: "Read https://example.com/news?utm_source=mail&id=1 today" });
    const click = (element: Element | null | undefined) =>
      act(() => {
        element?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
    const link = () => container.querySelector('a[href*="/mail/link#"]');
    const button = (name: string) => [...document.querySelectorAll('[role="dialog"] button')].find(({ textContent }) => textContent === name);

    click(link());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Opens example.com.");
    expect(document.activeElement?.textContent).toBe("Cancel");
    click(button("Cancel"));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(open).not.toHaveBeenCalled();

    click(link());
    click(button("Open link"));
    expect(open).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/example\.com\/news/), "_blank", "noopener,noreferrer");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    open.mockRestore();
  });
});

describe("MessageReader — linked calendar event", () => {
  it("replaces Solace reminder mail with decrypted event details", async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <MessageReader
            {...defaultProps}
            message={
              {
                ...baseMessage,
                subject: "Encrypted event in 15 minutes",
                bodyValues: {
                  "1": {
                    value: [
                      "Encrypted event",
                      "",
                      "15 minutes",
                      "When",
                      "Friday, Jun 5 · 2:00 PM - 3:00 PM",
                      "Event ID: event-1",
                      "Open event: https://solace.onl/calendar?eventId=event-1",
                    ].join("\n"),
                  },
                },
              } as any
            }
            plaintext={[
              "Encrypted event",
              "15 minutes",
              "Event ID: event-1",
              "Open event: https://solace.onl/calendar?eventId=event-1",
            ].join("\n")}
          />
        </QueryClientProvider>,
      );
    });

    await waitForText("Planning sync");

    expect(mockCalendarApiService.getEvent).toHaveBeenCalledWith("event-1");
    expect(container.textContent).toContain("Planning sync");
    expect(container.textContent).toContain("Room 42");
    expect(container.textContent).toContain("Work");
    expect(container.textContent).toContain("Open Event");
    expect(container.textContent).toContain("Solace");
    expect(container.textContent).toContain("15 minutes");
    expect(container.textContent).not.toContain("Linked calendar event");
    expect(container.textContent).not.toContain("Event ID: event-1");
    expect(
      container.querySelector('a[href="/calendar?eventId=event-1"]'),
    ).not.toBeNull();
  });

  it("says a reminder's event was deleted when it no longer exists", async () => {
    mockCalendarApiService.getEvent.mockRejectedValue({
      error: "Not Found",
      code: "EVENT_NOT_FOUND",
      message: "Event not found or access denied",
      statusCode: 404,
    });
    const reminderText = [
      "Event reminder",
      "30 minutes",
      "Event ID: event-1",
      "Open event: https://solace.onl/calendar?eventId=event-1",
    ].join("\n");

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <MessageReader
            {...defaultProps}
            message={
              {
                ...baseMessage,
                subject: "Event reminder in 30 minutes",
                bodyValues: { "1": { value: reminderText } },
              } as any
            }
            plaintext={reminderText}
          />
        </QueryClientProvider>,
      );
    });

    await waitForText("Event deleted");

    expect(container.textContent).toContain(
      "This event is no longer in your calendar.",
    );
    expect(container.textContent).not.toContain("Couldn't load event");
    expect(container.querySelector('section[aria-label="Event reminder"] a')).toBeNull();
  });

  it("reads a reminder's event again after its details failed to load", async () => {
    queryClient.setDefaultOptions({ queries: { retryDelay: 0 } });
    const answer = mockCalendarApiService.getEvent.getMockImplementation();
    mockCalendarApiService.getEvent.mockRejectedValue(new Error("offline"));
    const reminderText = [
      "Event reminder",
      "30 minutes",
      "Event ID: event-1",
      "Open event: https://solace.onl/calendar?eventId=event-1",
    ].join("\n");
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <MessageReader
            {...defaultProps}
            message={
              {
                ...baseMessage,
                subject: "Event reminder in 30 minutes",
                bodyValues: { "1": { value: reminderText } },
              } as any
            }
            plaintext={reminderText}
          />
        </QueryClientProvider>,
      );
    });
    await waitForText("Couldn't load event");

    if (answer) mockCalendarApiService.getEvent.mockImplementation(answer);
    await act(async () => {
      Array.from(container.querySelectorAll("button"))
        .find((button) => button.textContent === "Try again")
        ?.click();
    });

    await waitForText("Planning sync");
    expect(container.textContent).not.toContain("Couldn't load event");
  });

  it("shows decrypted ICS invitation details without importing before acceptance", async () => {
    const icsContent = [
      "BEGIN:VCALENDAR",
      "METHOD:REQUEST",
      "BEGIN:VEVENT",
      "UID:google-event-1@example.com",
      "DTSTART:20260527T150000Z",
      "DTEND:20260527T160000Z",
      "SUMMARY:testinvite6",
      "LOCATION:google event",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    mockCalendarApiService.getInvitationByExternalId.mockResolvedValueOnce(null);
    const pendingGoogleEvent = {
      id: "event-1",
      title: "testinvite6",
      calendarId: "cal-1",
      userId: "user-1",
      participants: [
        {
          userId: "user-1",
          email: "bob@example.com",
          role: "attendee",
          status: "pending",
        },
      ],
    } as any;
    mockCalendarApiService.getInvitationByExternalId.mockResolvedValueOnce(
      pendingGoogleEvent,
    );

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <MessageReader
            {...defaultProps}
            message={
              {
                ...baseMessage,
                subject: "google event",
                bodyValues: {},
              } as any
            }
            plaintext={"Invitation from Google Calendar"}
            attachments={[
              {
                name: "invite.ics",
                type: "text/calendar; method=REQUEST",
                content: icsContent,
              },
            ]}
          />
        </QueryClientProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitForCalendarInvitation();

    expect(mockCalendarApiService.importInvitationIcs).toHaveBeenCalledWith(
      icsContent,
    );
    expect(
      mockCalendarApiService.getInvitationByExternalId,
    ).toHaveBeenCalledWith("google-event-1@example.com", {
      syncRemote: false,
    });
    expect(container.textContent).toContain("testinvite6");
    expect(container.textContent).toContain("Going");
    expect(mockCalendarApiService.getEvent).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("Linked calendar event");
    expect(container.textContent).not.toContain("Unable to load linked event details");
  });

  it("does not fetch organizer event links for Solace ICS invitations", async () => {
    const icsContent = [
      "BEGIN:VCALENDAR",
      "METHOD:REQUEST",
      "BEGIN:VEVENT",
      "UID:event-uid@solace-calendar.local",
      "DTSTART:20260527T150000Z",
      "DTEND:20260527T160000Z",
      "SUMMARY:Planning sync",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    mockCalendarApiService.getInvitationByExternalId.mockResolvedValueOnce(null);
    const pendingSolaceEvent = {
      id: "event-1",
      title: "Planning sync",
      calendarId: "cal-1",
      userId: "user-1",
      participants: [
        {
          userId: "user-1",
          email: "bob@example.com",
          role: "attendee",
          status: "pending",
        },
      ],
    } as any;
    mockCalendarApiService.getInvitationByExternalId.mockResolvedValueOnce(
      pendingSolaceEvent,
    );

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <MessageReader
            {...defaultProps}
            message={
              {
                ...baseMessage,
                subject: "Bob invited you to Planning sync",
                bodyValues: {
                  "1": {
                    value: [
                      "Bob invited you to Planning sync on Solace.",
                      "Open event: https://solace.onl/calendar?eventId=organizer-event-1",
                    ].join("\n"),
                  },
                },
              } as any
            }
            plaintext={[
              "Bob invited you to Planning sync on Solace.",
              "Open event: https://solace.onl/calendar?eventId=organizer-event-1",
            ].join("\n")}
            attachments={[
              {
                name: "invite.ics",
                type: "text/calendar; method=REQUEST",
                content: icsContent,
              },
              { name: "notes.pdf", type: "application/pdf" },
            ]}
          />
        </QueryClientProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitForCalendarInvitation();

    expect(mockCalendarApiService.getEvent).not.toHaveBeenCalled();
    expect(mockCalendarApiService.importInvitationIcs).toHaveBeenCalledWith(
      icsContent,
    );
    expect(container.textContent).not.toContain("Linked calendar event");
    expect(container.textContent).not.toContain("Unable to load linked event details");
    expect(container.textContent).toContain("Planning sync");
    expect(container.textContent).toContain("Going");
    expect(container.textContent).toContain("notes.pdf");
    expect(container.textContent).not.toContain("invite.ics");
  });

  it("responds to a staged invitation when accepting from mail", async () => {
    const icsContent = [
      "BEGIN:VCALENDAR",
      "METHOD:REQUEST",
      "BEGIN:VEVENT",
      "UID:google-event-1@example.com",
      "DTSTART:20260527T150000Z",
      "DTEND:20260527T160000Z",
      "SUMMARY:testinvite6",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const pendingEvent = {
      id: "event-1",
      title: "testinvite6",
      calendarId: "cal-1",
      userId: "user-1",
      participants: [
        {
          userId: "user-1",
          email: "bob@example.com",
          role: "attendee",
          status: "pending",
        },
      ],
    } as any;
    const acceptedEvent = {
      ...pendingEvent,
      participants: [
        {
          userId: "user-1",
          email: "bob@example.com",
          role: "attendee",
          status: "accepted",
        },
      ],
    } as any;

    mockCalendarApiService.getInvitationByExternalId
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(pendingEvent);
    mockCalendarApiService.importInvitationIcs.mockResolvedValueOnce({
      messagesScanned: 1,
      icsPartsFound: 1,
      eventsCreated: 0,
      eventsUpdated: 1,
      eventsDeleted: 0,
      errors: [],
    });
    mockCalendarApiService.getInvitationByExternalId.mockResolvedValueOnce(
      acceptedEvent,
    );

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <MessageReader
            {...defaultProps}
            message={
              {
                ...baseMessage,
                subject: "google event",
                bodyValues: {},
              } as any
            }
            plaintext={"Invitation from Google Calendar"}
            attachments={[
              {
                name: "invite.ics",
                type: "text/calendar; method=REQUEST",
                content: icsContent,
              },
            ]}
          />
        </QueryClientProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitForCalendarInvitation();

    const goingButton = Array.from(
      container.querySelectorAll("button"),
    ).find((button) => button.textContent?.includes("Going"));
    expect(goingButton).toBeTruthy();

    await act(async () => {
      goingButton?.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockCalendarApiService.importInvitationIcs).toHaveBeenCalledWith(
      icsContent,
    );
    expect(mockCalendarApiService.importInvitationIcs).toHaveBeenCalledWith(
      icsContent,
      { status: "accepted" },
    );
    expect(mockCalendarApiService.respondToInvitation).not.toHaveBeenCalled();
  });

  it("responds to a synced invitation via RSVP when Stalwart is linked", async () => {
    const icsContent = [
      "BEGIN:VCALENDAR",
      "METHOD:REQUEST",
      "BEGIN:VEVENT",
      "UID:google-event-1@example.com",
      "DTSTART:20260527T150000Z",
      "DTEND:20260527T160000Z",
      "SUMMARY:testinvite6",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const syncedEvent = {
      id: "event-1",
      title: "testinvite6",
      calendarId: "cal-1",
      userId: "user-1",
      stalwartEventId: "remote-event-1",
      participants: [
        {
          userId: "user-1",
          email: "bob@example.com",
          role: "attendee",
          status: "pending",
        },
      ],
    } as any;
    const acceptedEvent = {
      ...syncedEvent,
      participants: [
        {
          userId: "user-1",
          email: "bob@example.com",
          role: "attendee",
          status: "accepted",
        },
      ],
    } as any;

    mockCalendarApiService.getInvitationByExternalId
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(syncedEvent);
    mockCalendarApiService.respondToInvitation.mockResolvedValueOnce(
      acceptedEvent,
    );

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <MessageReader
            {...defaultProps}
            message={
              {
                ...baseMessage,
                subject: "google event",
                bodyValues: {},
              } as any
            }
            plaintext={"Invitation from Google Calendar"}
            attachments={[
              {
                name: "invite.ics",
                type: "text/calendar; method=REQUEST",
                content: icsContent,
              },
            ]}
          />
        </QueryClientProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitForCalendarInvitation();

    const goingButton = Array.from(
      container.querySelectorAll("button"),
    ).find((button) => button.textContent?.includes("Going"));
    expect(goingButton).toBeTruthy();

    await act(async () => {
      goingButton?.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockCalendarApiService.respondToInvitation).toHaveBeenCalledWith(
      "event-1",
      "accepted",
    );
    expect(mockCalendarApiService.importInvitationIcs).not.toHaveBeenCalledWith(
      icsContent,
      { status: "accepted" },
    );
  });

  it("auto-processes CANCEL invites for already accepted events", async () => {
    const icsContent = [
      "BEGIN:VCALENDAR",
      "METHOD:CANCEL",
      "BEGIN:VEVENT",
      "UID:google-event-1@example.com",
      "DTSTART:20260527T150000Z",
      "DTEND:20260527T160000Z",
      "SUMMARY:testinvite6",
      "LOCATION:google event",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const cancelledEvent = {
      id: "event-1",
      title: "testinvite6",
      description: null,
      start: new Date("2026-05-27T15:00:00Z"),
      end: new Date("2026-05-27T16:00:00Z"),
      allDay: false,
      location: "google event",
      calendarId: "cal-1",
      calendar: { id: "cal-1", name: "Work" },
      userId: "user-1",
      isCancelled: true,
      participants: [
        {
          userId: "user-1",
          email: "bob@example.com",
          role: "attendee",
          status: "accepted",
        },
      ],
      createdAt: new Date("2026-05-01T00:00:00Z"),
      updatedAt: new Date("2026-05-01T00:00:00Z"),
    } as any;

    mockCalendarApiService.getInvitationByExternalId.mockImplementation(
      async () => cancelledEvent,
    );
    mockCalendarApiService.importInvitationIcs.mockResolvedValueOnce({
      messagesScanned: 1,
      icsPartsFound: 1,
      eventsCreated: 0,
      eventsUpdated: 1,
      eventsDeleted: 0,
      errors: [],
    });

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <MessageReader
            {...defaultProps}
            message={
              {
                ...baseMessage,
                subject: "google event cancelled",
                bodyValues: {},
              } as any
            }
            plaintext={"Cancellation from Google Calendar"}
            attachments={[
              {
                name: "cancel.ics",
                type: "text/calendar; method=CANCEL",
                content: icsContent,
              },
            ]}
          />
        </QueryClientProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitForCalendarInvitation();

    expect(mockCalendarApiService.importInvitationIcs).toHaveBeenCalledWith(
      icsContent,
    );
    expect(
      mockCalendarApiService.getInvitationByExternalId,
    ).toHaveBeenNthCalledWith(1, "google-event-1@example.com", {
      syncRemote: false,
    });
    expect(
      mockCalendarApiService.getInvitationByExternalId,
    ).toHaveBeenNthCalledWith(2, "google-event-1@example.com", {
      syncRemote: false,
    });
    expect(container.textContent).toContain("The organiser cancelled this event");
    expect(container.textContent).toContain("Remove from calendar");
  });
});

describe("MessageReader — toolbar navigation", () => {
  it("renders Previous message button", () => {
    render({ navigation: { hasPrev: true }, onNavigatePrev: jest.fn() });
    const btn = container.querySelector("[aria-label='Previous message']");
    expect(btn).not.toBeNull();
  });

  it("renders Next message button", () => {
    render({ navigation: { hasNext: true }, onNavigateNext: jest.fn() });
    const btn = container.querySelector("[aria-label='Next message']");
    expect(btn).not.toBeNull();
  });

  it("calls onNavigatePrev when Previous button is clicked", () => {
    const onNavigatePrev = jest.fn();
    render({ navigation: { hasPrev: true }, onNavigatePrev });
    const btn = container.querySelector(
      "[aria-label='Previous message']",
    ) as HTMLButtonElement;
    act(() => {
      btn.click();
    });
    expect(onNavigatePrev).toHaveBeenCalledTimes(1);
  });

  it("calls onNavigateNext when Next button is clicked", () => {
    const onNavigateNext = jest.fn();
    render({ navigation: { hasNext: true }, onNavigateNext });
    const btn = container.querySelector(
      "[aria-label='Next message']",
    ) as HTMLButtonElement;
    act(() => {
      btn.click();
    });
    expect(onNavigateNext).toHaveBeenCalledTimes(1);
  });

  it("disables Previous button when hasPrev is false", () => {
    const onNavigatePrev = jest.fn();
    render({ navigation: { hasPrev: false }, onNavigatePrev });
    const btn = container.querySelector(
      "[aria-label='Previous message']",
    ) as HTMLButtonElement;
    expect(btn.getAttribute("aria-disabled")).toBe("true");
    act(() => {
      btn.click();
    });
    expect(onNavigatePrev).not.toHaveBeenCalled();
  });

  it("disables Next button when hasNext is false", () => {
    const onNavigateNext = jest.fn();
    render({ navigation: { hasNext: false }, onNavigateNext });
    const btn = container.querySelector(
      "[aria-label='Next message']",
    ) as HTMLButtonElement;
    expect(btn.getAttribute("aria-disabled")).toBe("true");
    act(() => {
      btn.click();
    });
    expect(onNavigateNext).not.toHaveBeenCalled();
  });
});

describe("MessageReader — close button", () => {
  it("renders Close button when onClose is provided", () => {
    render({ onClose: jest.fn() });
    const btn = container.querySelector("[aria-label='Close message']");
    expect(btn).not.toBeNull();
  });

  it("calls onClose when Close button is clicked", () => {
    const onClose = jest.fn();
    render({ onClose });
    const btn = container.querySelector(
      "[aria-label='Close message']",
    ) as HTMLButtonElement;
    act(() => {
      btn.click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not render Close button when onClose is not provided", () => {
    render({ onClose: undefined });
    expect(container.querySelector("[aria-label='Close message']")).toBeNull();
  });
});

describe("MessageReader — archive button", () => {
  it("renders Archive button when onArchive is provided", () => {
    render({ onArchive: jest.fn() });
    const btn = container.querySelector("[aria-label='Archive']");
    expect(btn).not.toBeNull();
  });

  it("calls onArchive when Archive button is clicked", () => {
    const onArchive = jest.fn();
    render({ onArchive });
    const btn = container.querySelector(
      "[aria-label='Archive']",
    ) as HTMLButtonElement;
    act(() => {
      btn.click();
    });
    expect(onArchive).toHaveBeenCalledTimes(1);
  });

  it("does not render Archive button when onArchive is not provided", () => {
    render({ onArchive: undefined });
    expect(
      container.querySelector("[aria-label='Archive']"),
    ).toBeNull();
  });
});

describe("MessageReader — reply button in toolbar", () => {
  it("mobile Reply all closes the drawer and respects the disabled state", () => {
    const onReply = jest.fn();
    const onReplyAll = jest.fn();
    const onClose = jest.fn();
    const draw = (disabled: boolean) => act(() => root.render(
      <MessageReaderReplyActions onReply={onReply} onReplyAll={onReplyAll} onForward={() => {}} onClose={onClose} disabled={disabled} />,
    ));
    draw(false);
    const findReplyAll = () => Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Reply all");
    expect(findReplyAll()).toBeDefined();
    act(() => findReplyAll()?.click());
    expect(onReplyAll).toHaveBeenCalledTimes(1);
    expect(onReply).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
    draw(true);
    act(() => findReplyAll()?.click());
    expect(onReplyAll).toHaveBeenCalledTimes(1);
  });

  it("offers Reply all in More actions, which is unavailable while busy", () => {
    const onReply = jest.fn();
    const onReplyAll = jest.fn();
    render({ onReply, onReplyAll });
    openMoreActions();
    act(() => findMenuItem("Reply all")?.click());
    expect(onReplyAll).toHaveBeenCalledTimes(1);
    expect(onReply).not.toHaveBeenCalled();
    render({ onReplyAll, isBusy: true });
    expect(container.querySelector("[aria-label='More actions']")?.getAttribute("aria-disabled")).toBe("true");
  });

  it("renders a labelled Reply button in the toolbar and calls onReply", () => {
    const onReply = jest.fn();
    render({ onReply });
    const btn = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Reply",
    );
    expect(btn).toBeDefined();
    act(() => btn?.click());
    expect(onReply).toHaveBeenCalledTimes(1);
  });
});

describe("MessageReader — delete dropdown", () => {
  it("renders Move to trash button", () => {
    render();
    const btn = container.querySelector("[aria-label='Move to trash']");
    expect(btn).not.toBeNull();
  });

  it("calls onDelete when 'Move to trash' button is clicked", () => {
    const onDelete = jest.fn();
    render({ onDelete });
    const btn = container.querySelector(
      "[aria-label='Move to trash']",
    ) as HTMLButtonElement;
    expect(btn).not.toBeNull();
    act(() => {
      btn.click();
    });
    expect(onDelete).toHaveBeenCalledTimes(1);
  });
});

function openMoreActions() {
  const trigger = container.querySelector(
    '[aria-label="More actions"]',
  ) as HTMLElement | null;
  expect(trigger).not.toBeNull();
  act(() => {
    trigger!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  });
}

function findMenuItem(text: string) {
  return Array.from(
    document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ).find((item) => item.textContent?.includes(text));
}

describe("MessageReader — more actions dropdown", () => {
  it("renders More actions button", () => {
    render();
    const btn = container.querySelector("[aria-label='More actions']");
    expect(btn).not.toBeNull();
  });

  it("calls onForward when Forward is clicked", () => {
    const onForward = jest.fn();
    render({ onForward });
    act(() => container.querySelector<HTMLElement>('[aria-label="Forward"]')?.click());
    expect(onForward).toHaveBeenCalledTimes(1);
  });

  it("calls onMarkAsUnread when Mark as unread is clicked", () => {
    const onMarkAsUnread = jest.fn();
    render({ onMarkAsUnread });
    openMoreActions();
    const item = findMenuItem("Mark as unread");
    expect(item).toBeDefined();
    act(() => {
      item!.click();
    });
    expect(onMarkAsUnread).toHaveBeenCalledTimes(1);
  });

});

describe("MessageReader — show original look", () => {
  const html = `<p style="color:#0d0d0d">We have been busy.</p>`;
  const frameDoc = () =>
    container.querySelector("iframe")?.getAttribute("srcdoc") ?? "";

  beforeEach(() => {
    mockResolvedTheme = "dark";
  });
  afterEach(() => {
    mockResolvedTheme = "light";
  });

  it("leaves mail light in the light theme", () => {
    mockResolvedTheme = "light";
    render({ decryptedHtml: html });
    expect(frameDoc()).toContain('<meta name="color-scheme" content="light">');
    openMoreActions();
    expect(findMenuItem("Show original")).toBeUndefined();
  });

  it("renders one message in its original light look without touching the saved appearance", () => {
    localStorage.removeItem("mail:displaySettings");
    render({ decryptedHtml: html });
    expect(frameDoc()).toContain('<meta name="color-scheme" content="dark">');
    expect(frameDoc()).not.toContain("color:#0d0d0d");

    openMoreActions();
    act(() => findMenuItem("Show original")!.click());

    expect(frameDoc()).toContain('<meta name="color-scheme" content="light">');
    expect(frameDoc()).toContain("color:#0d0d0d");
    expect(localStorage.getItem("mail:displaySettings")).toBeNull();

    openMoreActions();
    act(() => findMenuItem("Show in dark mode")!.click());
    expect(frameDoc()).toContain('<meta name="color-scheme" content="dark">');
  });

  it("keeps a designed newsletter in its own colors and offers dark mode for it", () => {
    render({ decryptedHtml: '<table width="600" bgcolor="#ffffff"><tr><td style="color:#0d0d0d">Weekly digest</td></tr></table>' });
    expect(frameDoc()).toContain('<meta name="color-scheme" content="light">');
    expect(frameDoc()).toContain("color:#0d0d0d");

    openMoreActions();
    act(() => findMenuItem("Show in dark mode")!.click());
    expect(frameDoc()).toContain('<meta name="color-scheme" content="dark">');
  });

  it("returns to the saved appearance on the next message", () => {
    render({ decryptedHtml: html });
    openMoreActions();
    act(() => findMenuItem("Show original")!.click());
    expect(frameDoc()).toContain('<meta name="color-scheme" content="light">');

    render({ decryptedHtml: html, message: { ...baseMessage, id: "msg-2" } as any });
    expect(frameDoc()).toContain('<meta name="color-scheme" content="dark">');
  });
});

function openSubmenu(label: string) {
  const trigger = findMenuItem(label);
  expect(trigger).toBeDefined();
  act(() => trigger?.click());
}

describe("MessageReader — More actions submenus", () => {
  it("moves the message to a mailbox picked under More → Move to", () => {
    const onMove = jest.fn();
    render({
      onMove,
      mailboxes: [
        { id: "inbox", name: "Inbox", role: "inbox" } as any,
        { id: "archive", name: "Archive", role: "archive" } as any,
      ],
      currentMailboxId: "inbox",
    });
    openMoreActions();
    openSubmenu("Move to");
    const archive = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
      (item) => item.textContent?.trim() === "Archive",
    );
    expect(archive).toBeDefined();
    act(() => archive?.click());
    expect(onMove).toHaveBeenCalledWith("archive");
  });

  it("toggles a label under More → Label as and offers the full label editor", () => {
    const onSetLabel = jest.fn();
    render({
      onSetLabel,
      onCreateLabel: async (name: string, color: string) => ({ id: "l2", name, color }),
      labels: [{ id: "l1", name: "Work", color: "blue" }],
      message: { ...baseMessage, keywords: { "label:l1": true } } as any,
    });
    openMoreActions();
    openSubmenu("Label as");
    act(() => findMenuItem("Work")?.click());
    expect(onSetLabel).toHaveBeenCalledWith("l1", false);
    openMoreActions();
    openSubmenu("Label as");
    expect(findMenuItem("Edit labels…")).toBeDefined();
  });
});

describe("MessageReader — attachments", () => {
  it("shows attachments section when message has attachments", () => {
    render({
      message: {
        ...baseMessage,
        attachments: [
          { name: "report.pdf", type: "application/pdf" },
          { name: "photo.jpg", type: "image/jpeg" },
        ],
      } as any,
    });
    expect(container.textContent).toContain("2 files");
    expect(container.textContent).toContain("report.pdf");
    expect(container.textContent).toContain("photo.jpg");
  });

  it("shows file extension from MIME type", () => {
    render({
      message: {
        ...baseMessage,
        attachments: [{ name: "document.pdf", type: "application/pdf" }],
      } as any,
    });
    expect(container.textContent).toContain("PDF");
  });

  it("does not show attachments section when there are no attachments", () => {
    render({ message: { ...baseMessage, attachments: [] } as any });
    expect(container.textContent).not.toContain("Attachments (");
  });

  it("handles attachments with missing name gracefully", () => {
    render({
      message: {
        ...baseMessage,
        attachments: [{ name: null, type: "image/png" }],
      } as any,
    });
    expect(container.textContent).toContain("Attachment");
  });

  it("leaves only pictures the mail already shows in place out of the files", () => {
    const attachments = [
      { name: "shown.png", type: "image/png", shownInline: true },
      { name: "unplaced.png", type: "image/png", cid: "unplaced", disposition: "inline" },
    ];
    render({ message: baseMessage as any, decryptedHtml: "<p>Hello</p>", attachments });
    expect(container.textContent).toContain("unplaced.png");
    expect(container.textContent).not.toContain("shown.png");
  });

  it("shows an invitation that came as a calendar part once, and never as a file", () => {
    const content = ["BEGIN:VCALENDAR", "METHOD:REQUEST", "BEGIN:VEVENT", "UID:walk@example.com", "SUMMARY:Trail walk", "DTSTART:20270108T090000Z", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
    const part = { name: "invite.ics", type: "text/calendar", content, unlisted: true };
    render({ message: baseMessage as any, plaintext: "See you there", attachments: [part, { name: "invite.ics", type: "application/ics", content }] });
    expect(container.textContent?.split("Trail walk")).toHaveLength(2);
    expect(container.textContent).not.toMatch(/\d files?|invite\.ics/);
  });

  it.each(["BEGIN:VCALENDAR", "BEGIN:VCALENDAR\r\nMETHOD:PUBLISH\r\nBEGIN:VEVENT\r\nUID:walk@example.com\r\nEND:VEVENT\r\nEND:VCALENDAR"])("lists a calendar part no invitation is shown from: %j", (content) => {
    const part = { name: "invite.ics", type: "text/calendar", content, unlisted: true };
    render({ message: baseMessage as any, plaintext: "Hello", attachments: [part] });
    expect(container.textContent).toContain("invite.ics");
  });

  it("shows the HTML of a mail with pictures in place even when only its text holds a quote", () => {
    const quoted = "Hello\n\nOn Monday, Ann wrote:\n> earlier";
    const reader = { message: baseMessage as any, plaintext: quoted, decryptedHtml: "<p>Hello</p>" };
    render({ ...reader, attachments: [] });
    expect(container.querySelector("iframe")).toBeNull();
    render({ ...reader, attachments: [{ name: "shown.png", type: "image/png", shownInline: true }] });
    expect(container.querySelector("iframe")).not.toBeNull();
  });

  it("prefers decrypted attachments over raw PGP control parts", () => {
    render({
      message: {
        ...baseMessage,
        attachments: [
          { name: "Attachment", type: "application/pgp-encrypted" },
          { name: "encrypted.asc", type: "application/octet-stream" },
        ],
      } as any,
      attachments: [{ name: "forwarded.pdf", type: "application/pdf" }],
    });

    expect(container.textContent).toContain("forwarded.pdf");
    expect(container.textContent).not.toContain("encrypted.asc");
    expect(container.textContent).not.toContain("PGP-ENCRYPTED");
  });

  it("can hide raw PGP control parts while decrypted attachments load", () => {
    render({
      message: {
        ...baseMessage,
        attachments: [
          { name: "Attachment", type: "application/pgp-encrypted" },
          { name: "encrypted.asc", type: "application/octet-stream" },
        ],
      } as any,
      attachments: [],
    });

    expect(container.textContent).not.toContain("Attachments (");
    expect(container.textContent).not.toContain("encrypted.asc");
  });

  it("shows preview and download actions for PDF attachments", () => {
    const onPreviewAttachment = jest.fn();
    const onDownloadAttachment = jest.fn();
    render({
      message: baseMessage as any,
      attachments: [
        { name: "document.pdf", type: "application/pdf", content: "pdf-data" },
      ],
      onPreviewAttachment,
      onDownloadAttachment,
    });

    const previewButton = container.querySelector(
      "button[aria-label^='Preview document.pdf']",
    ) as HTMLButtonElement | null;
    expect(previewButton).not.toBeNull();
    expect(
      container.querySelector("button[aria-label='Download document.pdf']"),
    ).not.toBeNull();

    act(() => {
      previewButton!.click();
    });

    expect(onPreviewAttachment).toHaveBeenCalledWith(
      expect.objectContaining({ name: "document.pdf" }),
    );
  });

  it("does not crash when a PDF hover preview has not loaded yet", () => {
    const onLoadAttachmentPreview: NonNullable<
      MessageReaderProps["onLoadAttachmentPreview"]
    > = jest.fn(async () => null);

    render({
      message: baseMessage as any,
      attachments: [
        { name: "document.pdf", type: "application/pdf", content: "pdf-data" },
      ],
      onPreviewAttachment: jest.fn(),
      onLoadAttachmentPreview,
      onDownloadAttachment: jest.fn(),
    });

    expect(container.textContent).toContain("document.pdf");
  });

  it("does not show a preview action for non-previewable attachments", () => {
    render({
      message: {
        ...baseMessage,
        attachments: [
          { name: "archive.zip", type: "application/zip", blobId: "blob-1" },
        ],
      } as any,
      onPreviewAttachment: jest.fn(),
      onDownloadAttachment: jest.fn(),
    });

    expect(
      container.querySelector("button[aria-label^='Preview archive.zip']"),
    ).toBeNull();
    expect(
      container.querySelector("button[aria-label^='Download archive.zip']"),
    ).not.toBeNull();
  });
});

describe("MessageReader — reply bar", () => {
  function expandReplyBar() {
    const pillBtn = container.querySelector(
      "button[data-test='message-reply']",
    ) as HTMLButtonElement | null;
    if (pillBtn) {
      act(() => {
        pillBtn.click();
      });
    }
  }

  it("renders collapsed reply button when a message is selected", () => {
    render();
    const pillBtn = container.querySelector("button[data-test='message-reply']");
    expect(pillBtn).not.toBeNull();
  });

  it("renders reply textarea after expanding the reply bar", () => {
    render();
    expandReplyBar();
    const textarea = container.querySelector(
      "textarea[aria-label*='Reply to']",
    ) as HTMLTextAreaElement;
    expect(textarea).not.toBeNull();
  });

  it("leaves the open mail's document alone while a reply is typed", () => {
    render({ decryptedHtml: '<p>Read <a href="https://news.example.com/a">this</a></p>', readState: "decrypted" });
    expandReplyBar();
    const frameDocument = () => container.querySelector("iframe")?.getAttribute("srcdoc");
    const opened = frameDocument();
    expect(opened).toContain("Read");
    const textarea = container.querySelector<HTMLTextAreaElement>("textarea[aria-label*='Reply to']");
    if (!textarea) throw new Error("The reply field did not open");
    for (const value of ["T", "Th", "Tha"]) {
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(textarea, value);
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(textarea.value).toBe(value);
      expect(frameDocument()).toBe(opened);
    }
  });

  it("shows sender name in reply bar aria-label", () => {
    render();
    expandReplyBar();
    const textarea = container.querySelector(
      "textarea[aria-label*='Alice Smith']",
    ) as HTMLTextAreaElement;
    expect(textarea).not.toBeNull();
  });

  const replyPill = () => container.querySelector<HTMLButtonElement>("button[data-test='message-reply']");
  const bob = [{ id: "bob", email: "bob@solace.test", name: "Bob" }];
  const toBobsShop = { ...baseMessage, to: [{ email: "bob+shop@solace.test" }] };

  it("opens the composer instead of naming someone from the conversation when only the user is on the message", () => {
    const onReply = jest.fn();
    const onSendReply = jest.fn(async () => undefined);
    const note = { ...baseMessage, id: "note", from: [{ email: "bob@solace.test", name: "Bob" }], to: [{ email: "bob@solace.test" }] };
    render({ identities: bob, accountEmail: "bob@solace.test", message: note, conversationMessages: [baseMessage, note], onReply, onSendReply });
    expect(replyPill()?.textContent).toBe("Reply…");
    expandReplyBar();
    expect(onReply).toHaveBeenCalledTimes(1);
    expect(container.querySelector("textarea")).toBeNull();
    act(() => container.querySelector<HTMLButtonElement>("[aria-label='Attach file to reply']")?.click());
    expect(onReply).toHaveBeenCalledTimes(2);
    expect(container.querySelector("textarea")).toBeNull();
    expect(onSendReply).not.toHaveBeenCalled();
  });

  it("counts everyone the reply goes to", () => {
    render({ message: { ...baseMessage, replyTo: [{ email: "desk@example.com", name: "Desk" }, { email: "ann@example.com" }] } });
    expect(replyPill()?.textContent).toBe("Reply to Desk and 1 other…");
  });

  it("can't answer a message that didn't load, because it doesn't say where it was delivered", () => {
    const { bodyValues: _bodyValues, ...listCopy } = baseMessage;
    render({ message: listCopy });
    expandReplyBar();
    expect(container.querySelector<HTMLButtonElement>("[aria-label='Send reply']")?.disabled).toBe(true);
    const reply = Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Reply");
    expect(reply?.disabled).toBe(true);
  });

  it("can't answer a message that is still being decrypted", () => {
    render({ message: baseMessage, loading: { messageBody: false, decrypting: true, conversation: false } });
    expandReplyBar();
    expect(container.querySelector<HTMLButtonElement>("[aria-label='Send reply']")?.disabled).toBe(true);
    const reply = Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Reply");
    expect(reply?.disabled).toBe(true);
  });

  it("says which of the user's addresses the recipient will see", () => {
    const identities = bob;
    render({ identities, message: toBobsShop });
    expandReplyBar();
    expect(container.textContent).toContain("Reply to Alice Smith as bob+shop@solace.test");
    expect(container.querySelector("textarea[aria-label='Reply to Alice Smith as bob+shop@solace.test']")).not.toBeNull();
    render({
      identities,
      message: { ...baseMessage, id: "msg-2", to: [{ email: "33mlvoaoncwjahoj.aa48g7xuzj6gnzvlsmlj1l9s@solace.test" }] },
    });
    expandReplyBar();
    const textarea = container.querySelector("textarea[aria-label*='Reply to']");
    const notice = document.getElementById(textarea?.getAttribute("aria-describedby") ?? "");
    expect(notice?.textContent).toBe("You got this at a masked address, which can't send. The recipient will see bob@solace.test.");
  });

  it("names who the reply goes to when Reply-To is not the sender", () => {
    render({ message: { ...baseMessage, replyTo: [{ email: "support@example.org" }] } as any });
    expect(container.querySelector("button[data-test='message-reply']")?.textContent).toBe("Reply to support@example.org…");
    expandReplyBar();
    expect(container.querySelector("textarea[aria-label='Reply to support@example.org']")).not.toBeNull();
    expect(container.textContent).toContain("Reply to support@example.org");
  });

  it("accepts text input in reply bar", () => {
    render();
    expandReplyBar();
    const textarea = container.querySelector(
      "textarea[aria-label*='Reply to']",
    ) as HTMLTextAreaElement;
    act(() => {
      textarea.value = "Hello there";
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(textarea.value).toBe("Hello there");
  });

  it("pressing Ctrl+Enter in reply bar calls onReply", () => {
    const onReply = jest.fn();
    render({ onReply });
    expandReplyBar();
    const textarea = container.querySelector(
      "textarea[aria-label*='Reply to']",
    ) as HTMLTextAreaElement;
    act(() => {
      textarea.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          ctrlKey: true,
          bubbles: true,
        }),
      );
    });
    expect(onReply).toHaveBeenCalledTimes(1);
  });

  it("plain Enter in reply bar does not send", () => {
    const onReply = jest.fn();
    render({ onReply });
    expandReplyBar();
    const textarea = container.querySelector(
      "textarea[aria-label*='Reply to']",
    ) as HTMLTextAreaElement;
    act(() => {
      textarea.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(onReply).not.toHaveBeenCalled();
  });

  it("clicking Send button in reply bar calls onReply", () => {
    const onReply = jest.fn();
    render({ onReply });
    expandReplyBar();
    const sendBtn = container.querySelector(
      "[aria-label='Send reply']",
    ) as HTMLButtonElement;
    act(() => {
      sendBtn.click();
    });
    expect(onReply).toHaveBeenCalledTimes(1);
  });

  it("shows error toast when onSendReply rejects", async () => {
    const onSendReply = jest
      .fn<(text: string, files: File[]) => Promise<void>>()
      .mockRejectedValue(new Error("Network error"));
    render({ onSendReply });
    expandReplyBar();
    const textarea = container.querySelector(
      "textarea[aria-label*='Reply to']",
    ) as HTMLTextAreaElement;
    const nativeValueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    act(() => {
      nativeValueSetter?.call(textarea, "Thanks for the update");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const sendBtn = container.querySelector(
      "[aria-label='Send reply']",
    ) as HTMLButtonElement;
    expect(sendBtn.disabled).toBe(false);
    await act(async () => {
      sendBtn.click();
      await Promise.resolve();
    });
    expect(onSendReply).toHaveBeenCalledWith("Thanks for the update", []);
    expect(mockToast.error).toHaveBeenCalledWith(
      "Network error",
      expect.objectContaining({ duration: 8000 }),
    );
  });

  it("keeps replacement reply edits when an old completion says its editor is retired", async () => {
    let finish: ((value: boolean) => void) | undefined;
    const onSendReply = jest.fn<(text: string, files: File[]) => Promise<boolean>>(() => new Promise((resolve) => { finish = resolve; }));
    render({ onSendReply });
    expandReplyBar();
    const fill = (value: string) => {
      const textarea = container.querySelector<HTMLTextAreaElement>("textarea[aria-label*='Reply to']");
      if (!textarea) throw new Error("Missing reply editor");
      act(() => {
        Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set?.call(textarea, value);
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    fill("Old reply");
    await act(async () => { container.querySelector<HTMLButtonElement>("[aria-label='Send reply']")?.click(); await Promise.resolve(); });
    render({ message: { ...baseMessage, id: "new-message", from: [{ email: "new@example.test", name: "New sender" }] }, onSendReply });
    expandReplyBar();
    fill("Keep replacement reply");
    await act(async () => { finish?.(false); await Promise.resolve(); });
    expect(container.querySelector<HTMLTextAreaElement>("textarea[aria-label*='Reply to']")?.value).toBe("Keep replacement reply");
  });

  it("keeps a typed reply with its own message, also after the reader closed", () => {
    const carol = { ...baseMessage, id: "msg-2", subject: "Another message", from: [{ name: "Carol Example", email: "carol@example.com" }] };
    const replyField = () => container.querySelector<HTMLTextAreaElement>("textarea[aria-label*='Reply to']");
    render();
    expandReplyBar();
    act(() => {
      const textarea = replyField();
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set?.call(textarea, "Draft reply");
      textarea?.dispatchEvent(new Event("input", { bubbles: true }));
    });

    render({ message: carol });
    expect(replyField()).toBeNull();
    expandReplyBar();
    expect(replyField()?.value).toBe("");
    expect(container.textContent).toContain("Reply to Carol Example");

    act(() => root.unmount());
    root = createRoot(container);
    render();
    expect(replyField()?.value).toBe("Draft reply");
  });
});

describe("MessageReader — pin / star", () => {
  it("shows star button when onToggleFlagged is provided", () => {
    render({ onToggleFlagged: jest.fn() });
    const starBtn = container.querySelector("[aria-label='Star']");
    expect(starBtn).not.toBeNull();
  });

  it("shows 'Unstar' label when message is flagged", () => {
    render({
      onToggleFlagged: jest.fn(),
      message: {
        ...baseMessage,
        keywords: { $flagged: true },
      } as any,
    });
    const starBtn = container.querySelector("[aria-label='Unstar']");
    expect(starBtn).not.toBeNull();
  });

  it("calls onToggleFlagged when star button is clicked", () => {
    const onToggleFlagged = jest.fn();
    render({ onToggleFlagged });
    const starBtn = container.querySelector(
      "[aria-label='Star']",
    ) as HTMLButtonElement;
    act(() => {
      starBtn.click();
    });
    expect(onToggleFlagged).toHaveBeenCalledTimes(1);
  });

  it("updates star state when message keywords change", () => {
    render({
      onToggleFlagged: jest.fn(),
      message: { ...baseMessage, keywords: {} } as any,
    });
    expect(container.querySelector("[aria-label='Star']")).not.toBeNull();

    render({
      onToggleFlagged: jest.fn(),
      message: {
        ...baseMessage,
        keywords: { $flagged: true },
      } as any,
    });
    expect(container.querySelector("[aria-label='Unstar']")).not.toBeNull();
  });
});

describe("MessageReader — labels", () => {
  it("renders assigned label badges", () => {
    render({
      labels: [{ id: "l1", name: "Important", color: "#ff0000" }],
      message: {
        ...baseMessage,
        keywords: { "label:l1": true },
      } as any,
    });
    expect(container.textContent).toContain("Important");
  });
});

describe("MessageReader — message body", () => {
  it("renders plaintext body", () => {
    render({ plaintext: "This is the email content." });
    expect(container.textContent).toContain("This is the email content.");
  });

  it("renders 'No message body' when body is empty", () => {
    render({
      plaintext: null,
      message: { ...baseMessage, bodyValues: {} } as any,
    });
    expect(container.textContent).toContain("No message body");
  });
});

describe("MessageReader — body that failed to load", () => {
  it("says so in place of the text and tries again", () => {
    const onRetryBody = jest.fn();
    render({
      plaintext: null,
      message: { ...baseMessage, bodyValues: {} } as any,
      onRetryBody,
    });
    expect(container.textContent).not.toContain("No message body");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Couldn't load this message");

    act(() => {
      Array.from(container.querySelectorAll("button"))
        .find((button) => button.textContent === "Try again")
        ?.click();
    });
    expect(onRetryBody).toHaveBeenCalledTimes(1);
  });
});

describe("MessageReader — untrash / restore", () => {
  const trashMailboxes = [
    { id: "trash", name: "Trash", role: "trash" } as any,
    { id: "inbox", name: "Inbox", role: "inbox" } as any,
  ];
  const spamMailboxes = [
    { id: "junk", name: "Junk", role: "junk" } as any,
    { id: "inbox", name: "Inbox", role: "inbox" } as any,
  ];

  it("shows 'Restore to inbox' in dropdown when in trash", () => {
    render({
      mailboxes: trashMailboxes,
      currentMailboxId: "trash",
      onUntrash: jest.fn(),
    });
    openMoreActions();
    expect(findMenuItem("Restore to inbox")).toBeDefined();
  });

  it("shows 'Not spam' in dropdown when in spam folder", () => {
    render({
      mailboxes: spamMailboxes,
      currentMailboxId: "junk",
      onUntrash: jest.fn(),
    });
    openMoreActions();
    expect(findMenuItem("Not spam")).toBeDefined();
  });

  it("calls onUntrash when 'Restore to inbox' is clicked", () => {
    const onUntrash = jest.fn();
    render({
      mailboxes: trashMailboxes,
      currentMailboxId: "trash",
      onUntrash,
    });
    openMoreActions();
    const btn = findMenuItem("Restore to inbox");
    expect(btn).not.toBeUndefined();
    act(() => {
      btn!.click();
    });
    expect(onUntrash).toHaveBeenCalledTimes(1);
  });

  it("does not show restore button when onUntrash is not provided", () => {
    render({
      mailboxes: trashMailboxes,
      currentMailboxId: "trash",
    });
    expect(container.textContent).not.toContain("Restore to inbox");
  });

  it("shows 'Delete permanently' trash button label when in trash mailbox", () => {
    render({
      mailboxes: trashMailboxes,
      currentMailboxId: "trash",
    });
    const btn = container.querySelector("[aria-label='Delete permanently']");
    expect(btn).not.toBeNull();
  });

  it("shows 'Move to trash' trash button label when not in trash mailbox", () => {
    render({
      mailboxes: [{ id: "inbox", name: "Inbox", role: "inbox" } as any],
      currentMailboxId: "inbox",
    });
    const btn = container.querySelector("[aria-label='Move to trash']");
    expect(btn).not.toBeNull();
  });
});

describe("MessageReader — thread", () => {
  const senders = [
    { name: "Ali", email: "ali@example.com" },
    { name: "Me", email: "me@solace.onl" },
    { name: "Sarah", email: "sarah@example.com" },
  ];
  const thread = [1, 2, 3, 4, 5, 6].map((day, index) => ({
    ...baseMessage,
    id: `t${day}`,
    threadId: "thread-1",
    subject: day === 1 ? "Project kickoff" : "Re: Project kickoff",
    from: [senders[index % senders.length]],
    to: [senders[(index + 1) % senders.length]],
    receivedAt: `2024-03-0${day}T10:00:00Z`,
    keywords: { $seen: true },
  }));
  const previews = Object.fromEntries(
    thread.map((entry) => [entry.id, `Preview of ${entry.id}`]),
  );
  const openNewest = (props: Partial<MessageReaderProps> = {}) =>
    render({
      message: thread[5] as any,
      conversationMessages: thread as any,
      conversationPreviews: previews,
      accountEmail: "me@solace.onl",
      timezone: "UTC",
      ...props,
    });

  it("opens the newest message in place and folds the long run before it", () => {
    openNewest();
    expect(container.querySelector("h2")?.textContent).toBe("Re: Project kickoff");
    expect(container.textContent).toContain("Preview of t1");
    expect(container.textContent).toContain("Preview of t5");
    expect(container.textContent).not.toContain("Preview of t3");

    const fold = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("3 more messages"),
    );
    expect(fold?.getAttribute("aria-expanded")).toBe("false");
    act(() => {
      fold?.focus();
      fold?.click();
    });
    expect(container.textContent).toContain("Preview of t3");
    expect(container.textContent).not.toContain("more messages");
    expect(document.activeElement?.textContent).toContain("Preview of t2");
  });

  it("opens a collapsed message from its row", () => {
    const onSelectConversationMessage = jest.fn();
    openNewest({ onSelectConversationMessage });
    const row = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("Preview of t1"),
    );
    act(() => {
      row?.click();
    });
    expect(onSelectConversationMessage).toHaveBeenCalledWith("t1");
  });

  it("summarizes the dates, the people and every attachment in the thread", () => {
    openNewest({
      attachments: [{ name: "notes.txt", type: "text/plain", content: "n" }],
      conversationAttachments: {
        t2: [{ name: "plan.pdf", type: "application/pdf", content: "p" }],
      },
    });
    expect(container.textContent).toContain("Mar 1, 2024 – Mar 6, 2024");
    const people = container.querySelector('[aria-label="People in this thread"]');
    expect(people?.textContent).toContain("Ali");
    expect(people?.textContent).toContain("Sarah");
    expect(people?.textContent).toContain("You");
    expect(container.textContent).toContain("In this thread (2)");
    expect(container.textContent).toContain("plan.pdf");
    expect(container.textContent).toContain("notes.txt");
  });

  it("keeps a single message free of thread chrome", () => {
    render();
    expect(container.querySelector('[aria-label="People in this thread"]')).toBeNull();
    expect(container.textContent).not.toContain("In this thread");
  });
});

describe("MessageReader — details beside", () => {
  beforeEach(() => {
    mockDetailsBeside = true;
    mockCalendarApiService.getCalendars.mockResolvedValue([
      { id: "cal-1", name: "Work", color: "#3b82f6", kind: "owned", isVisible: true },
      { id: "cal-2", name: "Personal", color: "#10b981", kind: "owned", isVisible: true },
      { id: "cal-3", name: "Holidays", color: "#f43f5e", kind: "owned", isVisible: false },
      { id: "staging", name: "Invitations", color: "#8b5cf6", kind: "owned", isVisible: false },
    ] as any);
    mockCalendarApiService.getEventNotifications.mockResolvedValue({
      success: true,
      data: { notifications: [{ id: "n-1", notificationType: "email", minutesBefore: 30, isEnabled: true }] },
    } as any);
    mockCalendarApiService.getEvents.mockResolvedValue({ events: [] } as any);
  });

  afterEach(() => {
    composeBridgeRef.current = null;
    takeNewEventSeed();
  });

  const details = () => {
    const aside = container.querySelector<HTMLElement>('aside[aria-label="Message details"]');
    if (!aside) throw new Error("The details sheet is missing");
    return aside;
  };
  const row = (id: string) => details().querySelector<HTMLButtonElement>(`[data-message-id="${id}"]`);

  const alice = { name: "Alice Smith", email: "alice@example.com" };
  const bob = { name: "Bob", email: "bob@example.com" };
  const conversation = ["c1", "c2", "c3"].map((id, index) => ({
    ...baseMessage,
    id,
    threadId: "thread-1",
    from: [index === 1 ? bob : alice],
    to: [index === 1 ? alice : bob],
    receivedAt: `2024-03-0${index + 1}T10:00:00Z`,
    keywords: { $seen: true },
  }));

  const inviteIcs = [
    "BEGIN:VCALENDAR",
    "METHOD:REQUEST",
    "BEGIN:VEVENT",
    "UID:review@example.com",
    "DTSTART:20260513T090000Z",
    "DTEND:20260513T100000Z",
    "SUMMARY:Planning sync",
    "LOCATION:Room 42",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const invitedEvent = {
    id: "event-1",
    title: "Planning sync",
    start: new Date("2026-05-13T09:00:00Z"),
    end: new Date("2026-05-13T10:00:00Z"),
    allDay: false,
    calendarId: "cal-1",
    userId: "user-1",
    participants: [
      { id: "p-1", eventId: "event-1", email: "alice@example.com", displayName: "Alice Smith", role: "organizer", status: "accepted" },
      { id: "p-2", eventId: "event-1", email: "bob@example.com", userId: "user-1", role: "attendee", status: "accepted" },
    ],
  };
  const openInvitation = async (event: Record<string, unknown>) => {
    mockCalendarApiService.getInvitationByExternalId.mockResolvedValue({ ...invitedEvent, ...event } as any);
    render({
      timezone: "UTC",
      attachments: [
        { name: "invite.ics", type: "text/calendar; method=REQUEST", content: inviteIcs },
        { type: "text/calendar; method=REQUEST", content: inviteIcs },
      ],
    });
    await waitForText("Your Wednesday");
  };

  it("keeps sender, date, recipients and the selected message's checks in the side sheet", () => {
    const message = {
      ...baseMessage,
      "header:Authentication-Results:asRaw:all": ["mx.solace.test; dkim=pass; spf=fail; dmarc=pass"],
    };
    render({
      message: message as MessageReaderProps["message"],
      accountEmail: bob.email,
      readState: "decrypted",
      signatureVerificationState: "verified",
      senderKeyTrustState: { kind: "pinned" },
    });
    const article = container.querySelector("article")!;
    expect(container.querySelector("h2")?.textContent).toBe(baseMessage.subject);
    expect(article.textContent).toContain(defaultProps.plaintext);
    expect(article.textContent).not.toContain(alice.email);
    expect(article.querySelector('time, [data-testid="sender-avatar"], [aria-label^="Validation"]')).toBeNull();
    expect(container.querySelectorAll('[data-testid="sender-avatar"]')).toHaveLength(1);
    expect(details().querySelector("time")?.dateTime).toBe(message.receivedAt);
    expect(details().textContent).toContain("To you");
    const checks = details().querySelector<HTMLButtonElement>('[aria-label="Validation failed"]');
    expect(checks?.textContent).toBe("Validation failed");
    expect(details().textContent).not.toMatch(/SPF|DKIM|DMARC/);
    act(() => checks?.click());
    expect(document.body.textContent).toContain("SPF: fail");
    expect(document.body.textContent).toContain("DKIM: pass");
    act(() => checks?.click());
    const signature = details().querySelector<HTMLButtonElement>('[title="PGP-signed message"]');
    expect(signature?.textContent).toContain("PGP verified");
    act(() => signature?.click());
    expect(document.body.textContent).toContain("Signature matches saved key");
    render({
      message: conversation[0] as MessageReaderProps["message"],
      readState: "decrypted",
      senderKeyTrustState: { kind: "pinned" },
    });
    expect(details().querySelector("time")?.dateTime).toBe(conversation[0]?.receivedAt);
    expect(details().textContent).toContain("Unsigned");
    expect(container.textContent).not.toContain("PGP verified");
    expect(details().querySelector('[aria-label^="Validation"]')).toBeNull();
  });

  it("keeps server validation separate from a verified signature even when no DKIM result is available", () => {
    const signed = {
      readState: "decrypted",
      signatureVerificationState: "verified",
      senderKeyTrustState: { kind: "pinned" },
    } as const;
    render(signed);
    expect(details().textContent).toContain("PGP verified");
    const unavailable = details().querySelector<HTMLButtonElement>('[aria-label="Validation unavailable"]');
    expect(unavailable?.textContent).toBe("Validation unavailable");
    act(() => unavailable?.click());
    expect(document.body.textContent).toContain("DKIM: unavailable");
    act(() => unavailable?.click());
    render({
      ...signed,
      message: {
        ...baseMessage,
        "header:Authentication-Results:asRaw:all": ["mx.solace.test; dkim=pass header.d=example.com; spf=pass; dmarc=pass header.from=example.com policy.dmarc=reject"],
      } as MessageReaderProps["message"],
    });
    expect(details().textContent).toContain("PGP verified");
    expect(details().textContent).not.toContain("DKIM");
    const passed = details().querySelector<HTMLButtonElement>('[aria-label="Validation passed"]');
    expect(passed?.textContent).toBe("Validation passed");
    act(() => passed?.click());
    expect(document.body.textContent).toContain("DKIM: pass");
  });

  it("shows that unsigned mail passed validation and reveals the checks on demand", () => {
    render({
      message: {
        ...baseMessage,
        "header:Authentication-Results:asRaw:all": ["mx.solace.test; dkim=pass header.d=example.com; spf=pass; dmarc=pass header.from=example.com policy.dmarc=reject"],
      } as MessageReaderProps["message"],
      readState: "decrypted",
      signatureVerificationState: "not_signed",
      senderKeyTrustState: { kind: "pinned" },
    });
    expect(details().textContent).toContain("Unsigned");
    expect(details().textContent).not.toContain("PGP verified");
    expect(document.body.textContent).not.toMatch(/SPF|DKIM|DMARC/);
    const validation = details().querySelector<HTMLButtonElement>('[aria-label="Validation passed"]');
    expect(validation?.textContent).toBe("Validation passed");
    act(() => validation?.click());
    for (const check of ["SPF", "DKIM", "DMARC"]) {
      expect(document.body.textContent).toContain(`${check}: pass`);
    }
  });

  it("shows dashed lines, comments and links of a mail as they were sent", () => {
    render({ decryptedHtml: '<p>Above ------------ below</p><a href="https://example.com/a-----------b">Join with Google Meet: room</a><!------------ x --><p>End</p>' });
    const text = container.querySelector("iframe")?.getAttribute("srcdoc") ?? "";
    expect(text).toContain("Above ------------ below");
    expect(text).toContain("Join with Google Meet: room");
    expect(text).toContain("End");
  });

  it("keeps tracker, image and unsubscribe controls accessible outside the message", () => {
    render({
      message: {
        ...baseMessage,
        "header:Authentication-Results:asRaw:all": ["mx.solace.test; dkim=pass header.d=example.com"],
        "header:List-Unsubscribe:asURLs": ["https://example.com/leave"],
      } as MessageReaderProps["message"],
      onUnsubscribe: jest.fn(),
      decryptedHtml: '<p>Hello</p><img src="https://cdn.example/p.gif" width="1" height="1"><img src="https://cdn.example/banner.png" width="600">',
    });
    for (const label of ["Blocked 1 tracker", "Load images", "Unsubscribe"]) {
      expect(details().textContent).toContain(label);
      expect(container.querySelector("article")?.textContent).not.toContain(label);
    }
  });

  it("keeps the mail's own sheet to the open message and lists the conversation beside it", () => {
    const onSelectConversationMessage = jest.fn();
    render({
      message: conversation[1] as any,
      conversationMessages: conversation as any,
      conversationPreviews: { c1: "First words", c2: "Second words", c3: "Third words" },
      conversationAttachments: { c1: [{ name: "plan.pdf", type: "application/pdf", content: "p" }] },
      labels: [{ id: "work", name: "Work", color: "green" }] as any,
      accountEmail: "bob@example.com",
      onSelectConversationMessage,
    });
    const rows = Array.from(container.querySelectorAll("[data-message-id]"));
    expect(rows.map((entry) => entry.getAttribute("data-message-id"))).toEqual(["c3", "c2", "c1"]);
    expect(rows.every((entry) => details().contains(entry))).toBe(true);
    expect(row("c2")?.getAttribute("aria-current")).toBe("true");
    expect(row("c2")?.textContent).toContain("You");
    expect(details().textContent).toContain("1 file");
    expect(details().textContent).toContain("plan.pdf");
    expect(container.textContent).not.toContain("In this thread");
    act(() => row("c2")?.click());
    expect(onSelectConversationMessage).not.toHaveBeenCalled();
    act(() => row("c3")?.click());
    expect(onSelectConversationMessage).toHaveBeenCalledWith("c3");
  });

  it("starts a mail, an event or a search with the sender", () => {
    const seedNewMessage = jest.fn();
    composeBridgeRef.current = { seedNewMessage } as any;
    const onSearchAddress = jest.fn();
    render({ onSearchAddress });
    const press = (label: string) =>
      act(() => details().querySelector<HTMLElement>(`[aria-label="${label}"]`)?.click());

    press("Mail Alice Smith");
    expect(seedNewMessage).toHaveBeenCalledWith({ email: "alice@example.com", name: "Alice Smith" });
    press("Search mail from Alice Smith");
    expect(onSearchAddress).toHaveBeenCalledWith("alice@example.com");
    press("Event with Alice Smith");
    expect(details().querySelector('[aria-label="Event with Alice Smith"]')?.getAttribute("href")).toBe("/calendar");
    expect(takeNewEventSeed()).toEqual({ guest: { email: "alice@example.com", name: "Alice Smith" } });
  });

  it("is about the person a mail of the user's own went to", () => {
    render({ accountEmail: "alice@example.com" });
    expect(details().querySelector('section[aria-label="Bob"]')?.textContent).toContain("bob@example.com");
    expect(details().textContent).toContain("alice@example.com");
  });

  it("offers no event with an address that cannot be invited", () => {
    render({ message: { ...baseMessage, from: [{ name: "Solace", email: "noreply@solace.onl" }] } as any });
    expect(details().querySelector('[aria-label="Mail Solace"]')).not.toBeNull();
    expect(details().querySelector('[aria-label="Event with Solace"]')).toBeNull();
  });

  it("shows an invitation's event with its answer, guests, day and file", async () => {
    mockCalendarApiService.getEvents.mockResolvedValue({
      events: [
        { ...invitedEvent, id: "lunch", title: "Lunch", calendarId: "cal-2", participants: [], start: new Date("2026-05-13T12:00:00Z"), end: new Date("2026-05-13T13:00:00Z") },
        { ...invitedEvent, id: "hidden", title: "Hidden away", calendarId: "cal-3", participants: [], start: new Date("2026-05-13T14:00:00Z"), end: new Date("2026-05-13T15:00:00Z") },
        { ...invitedEvent, id: "later", title: "Another day", calendarId: "cal-2", participants: [], start: new Date("2026-05-14T12:00:00Z"), end: new Date("2026-05-14T13:00:00Z") },
      ],
    } as any);
    await openInvitation({});
    await waitForText("Lunch");
    const text = details().textContent ?? "";
    expect(text).toContain("Work");
    expect(text).toContain("Wednesday 13 May");
    expect(text).toContain("09:00 – 10:00");
    expect(text).toContain("Room 42");
    expect(text).toContain("30 min before");
    expect(text).toContain("Alice Smith");
    expect(details().querySelector('[aria-label="About this mail"]')?.textContent).toContain(alice.email);
    expect(text).not.toContain("Hidden away");
    expect(text).not.toContain("Another day");
    expect(text).toContain("1 file");
    expect(details().querySelector('[aria-current="true"]')?.textContent).toContain("Planning sync");
    expect(container.querySelectorAll('[aria-label="Your answer"]')).toHaveLength(1);
    expect(container.querySelector('[aria-label="Event invitation"]')).toBe(
      details().querySelector('[aria-label="Event invitation"]'),
    );
  });

  it("does not name the hidden calendar an unanswered invitation waits in", async () => {
    await openInvitation({ calendarId: "staging" });
    expect(details().textContent).not.toContain("Invitations");
    expect(details().textContent).toContain("Event invitation");
  });

  it("joins the mail's own sheet where the window has no room beside it", () => {
    mockDetailsBeside = false;
    render();
    expect(container.querySelector("aside")).toBeNull();
    expect(container.querySelector("article time")?.getAttribute("datetime")).toBe(baseMessage.receivedAt);
    expect(container.querySelector("article")?.textContent).toContain(alice.email);
  });
});

it.each([
  { kind: "unpinned" },
  { kind: "key_changed", oldFingerprint: "A".repeat(40), newFingerprint: "B".repeat(40) },
] as const)("keeps $kind security status out of the readable message", (senderKeyTrustState) => {
  jest.mocked(classifyMessageEncryption).mockReturnValue("pgp_mime");
  render({ readState: "decrypted", signatureVerificationState: "verified", senderKeyTrustState });
  expect(container.textContent).toContain("Hello World");
  expect(container.textContent).not.toContain("Sender key not saved");
  expect(container.textContent).not.toContain("Reading does not establish one");
  expect(container.textContent).not.toContain("Sender key changed");
  const security = Array.from(container.querySelectorAll("button")).find((button) =>
    button.textContent?.startsWith("PGP encrypted"),
  );
  expect(security).toBeDefined();
  if (!security) throw new Error("Security details action is missing");
  act(() => security.click());
  if (senderKeyTrustState.kind === "key_changed") {
    expect(document.body.textContent).toContain("sender key changed");
    expect(document.body.textContent).toContain("previous saved key");
  }
});

describe("MessageReader — tracker line", () => {
  it("says how many trackers stayed blocked and lists their hosts", () => {
    render({
      decryptedHtml:
        '<p>Hi</p><img src="https://us5.list-manage.com/track/open.php?u=1" width="600"><img src="https://cdn.example/p.gif" width="1" height="1">',
    });
    const trigger = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Blocked 2 trackers",
    );
    expect(trigger).toBeDefined();

    act(() => trigger!.click());
    expect(document.body.textContent).toContain("us5.list-manage.com");
    expect(document.body.textContent).toContain("cdn.example");
    expect(document.body.textContent).toContain("They never load, even after you load images.");
  });

  it("shows no tracker line for mail without trackers", () => {
    render({ decryptedHtml: '<p>Hi</p><img src="https://cdn.example/banner.png" width="600">' });
    expect(container.textContent).not.toContain("tracker");
  });
});

describe("MessageReader — unsubscribe", () => {
  const listMessage = {
    ...baseMessage,
    to: [{ email: "bob@example.com" }],
    "header:Authentication-Results:asRaw:all": ["mx.solace.test; dkim=pass header.d=news.example"],
    "header:List-Unsubscribe:asURLs": ["mailto:leave@news.example", "https://news.example/u"],
  };
  const findButton = (text: string) =>
    Array.from(document.body.querySelectorAll("button")).find((button) => button.textContent === text);

  it("confirms with what will happen, then unsubscribes", () => {
    const onUnsubscribe = jest.fn();
    render({
      message: listMessage as any,
      identities: [{ id: "bob", email: "bob@example.com" }],
      onUnsubscribe,
    });

    act(() => findButton("Unsubscribe")!.click());
    expect(document.body.textContent).toContain("Unsubscribe?");
    expect(document.body.textContent).toContain(
      "Solace sends an unsubscribe email from bob@example.com to leave@news.example.",
    );
    const confirm = Array.from(document.body.querySelectorAll('[role="dialog"] button')).find(
      (button) => button.textContent === "Unsubscribe",
    ) as HTMLButtonElement | undefined;
    act(() => confirm!.click());
    expect(onUnsubscribe).toHaveBeenCalledWith(expect.objectContaining({ id: "msg-1" }));
  });

  it("hands one-click straight to the link page, which asks before posting", () => {
    const onUnsubscribe = jest.fn();
    render({
      message: { ...listMessage, "header:List-Unsubscribe-Post:asText": "List-Unsubscribe=One-Click" } as any,
      identities: [{ id: "bob", email: "bob@example.com" }],
      onUnsubscribe,
    });
    act(() => findButton("Unsubscribe")!.click());
    expect(onUnsubscribe).toHaveBeenCalledWith(expect.objectContaining({ id: "msg-1" }));
    expect(document.body.textContent).not.toContain("Unsubscribe?");
  });

  it("offers the sender's page when the message did not reach one of your addresses", () => {
    render({ message: listMessage as any, identities: [], onUnsubscribe: jest.fn() });
    act(() => findButton("Unsubscribe")!.click());
    expect(document.body.textContent).toContain("Opens the sender's unsubscribe page at news.example.");
  });

  it("shows the done state and hides the line for unauthenticated mail", () => {
    render({ message: { ...listMessage, keywords: { $unsubscribed: true } } as any, onUnsubscribe: jest.fn() });
    expect(container.textContent).toContain("Unsubscribed");
    expect(findButton("Unsubscribe")).toBeUndefined();

    render({
      message: { ...listMessage, id: "msg-2", "header:Authentication-Results:asRaw:all": ["mx; dkim=fail"] } as any,
      onUnsubscribe: jest.fn(),
    });
    expect(container.textContent).not.toContain("Unsubscribe");
  });
});

it("asks to save a validated public key on unsigned encrypted mail after a failed history lookup", async () => {
  mockDetailsBeside = true;
  jest.mocked(classifyMessageEncryption).mockReturnValue("pgp_mime");
  const key = { publicKeyArmored: "SYNTHETIC", fingerprint: "A".repeat(40) };
  const review = jest.fn<() => Promise<boolean>>().mockResolvedValue(false);
  const signer = resolveMailSignerReview({
    senderKeyTrustState: { kind: "unavailable", reason: "history" },
    reviewAttachedKey: review,
  }, key);
  render({
    readState: "decrypted",
    signatureVerificationState: "not_signed",
    accountEncryptedAtRest: true,
    onReviewSigner: signer.reviewSigner,
    senderKeyTrustState: signer.senderKeyTrustState,
  });
  expect(container.querySelector("aside")?.textContent).toContain("Save the attached public key");
  expect(container.querySelector("article")?.textContent).not.toContain("Review key");
  expect(container.textContent).not.toContain("key history unavailable");
  expect(container.querySelector('[title="PGP-signed message"]')).toBeNull();
  expect(review).not.toHaveBeenCalled();
  const button = Array.from(container.querySelectorAll("button")).find((item) => item.textContent === "Review key");
  if (!button) throw new Error("Missing key review");
  await act(async () => button.click());
  expect(review.mock.calls).toEqual([[key]]);
});

it("reports a rejected key write without blaming connectivity or exposing the response", async () => {
  const review = jest.fn<() => Promise<boolean>>().mockRejectedValue({
    statusCode: 400, error: "Validation Error", message: "private response",
  });
  render({ readState: "decrypted", signatureVerificationState: "not_signed", onReviewSigner: review });
  const button = Array.from(container.querySelectorAll("button")).find((item) => item.textContent === "Review key");
  if (!button) throw new Error("Missing key review");
  await act(async () => button.click());
  expect(mockToast.error).toHaveBeenCalledWith(
    "The mail server rejected the key update. The key was not saved.",
    expect.objectContaining({ duration: 8000 }),
  );
  expect(button.disabled).toBe(false);
});

it("distinguishes an attached signing key from a trusted signature beside the sender", async () => {
  const review = jest.fn<() => Promise<boolean>>().mockResolvedValue(false);
  render({ readState: "decrypted", signatureVerificationState: "attached_key", onReviewSigner: review });
  expect(container.querySelector('[title="PGP-signed message · Unconfirmed key"]')).not.toBeNull();
  expect(review).not.toHaveBeenCalled();
  const button = Array.from(container.querySelectorAll("button")).find((item) => item.textContent === "Review key");
  if (!button) throw new Error("Missing key review");
  await act(async () => button.click());
  expect(review).toHaveBeenCalledTimes(1);
  render({ readState: "decrypted", signatureVerificationState: "verified", senderKeyTrustState: { kind: "pinned" } });
  const verified = container.querySelector<HTMLButtonElement>('[title="PGP-signed message"]');
  expect(verified?.textContent).toBe("PGP verified");
  expect(container.textContent).not.toContain("PGP-signed message");
  act(() => verified?.click());
  expect(document.body.textContent).toContain("Signature matches saved key");
  expect(container.textContent).not.toContain("Review key");
  render({ readState: "decrypted", signatureVerificationState: "not_signed", senderKeyTrustState: { kind: "pinned" } });
  expect(container.querySelector('[title="Saved key · Unsigned message"]')?.textContent).toBe("Unsigned");
  expect(container.textContent).not.toContain("PGP verified");
  jest.mocked(classifyMessageEncryption).mockReturnValue("pgp_mime");
  render({
    message: {
      ...baseMessage,
      from: [{ name: "Alice Smith", email: "alice@solace.test" }],
      to: [{ name: "Bob", email: "bob@solace.test" }],
    } as MessageReaderProps["message"],
    readState: "decrypted",
    signatureVerificationState: "not_signed",
    senderKeyTrustState: { kind: "pinned" },
  });
  expect(container.querySelector('[title="Not signed"]')?.textContent).toBe("Encrypted, not signed");
  render({ readState: "decrypted", signatureVerificationState: "failed" });
  expect(container.querySelector('[title="PGP signature check failed"]')).not.toBeNull();
  expect(container.querySelector('[title="PGP-signed message"]')).toBeNull();
  render({ readState: "pending", signatureVerificationState: "verified" });
  expect(container.querySelector('[title="PGP-signed message"]')).toBeNull();
});
