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

jest.mock("@workspace/logger", () => ({
  createLogger: () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));

jest.mock("@/lib/mail/api-service", () => ({
  mailDemoApiService: {
    syncAccount: jest.fn(),
  },
}));

import { useMailRealtime } from "@/hooks/use-mail-realtime";
import { mailDemoApiService } from "@/lib/mail/api-service";

type MailSyncResult = Awaited<ReturnType<typeof mailDemoApiService.syncAccount>>;

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type EventHandler = (event?: Event) => void;

class MockEventSource {
  static instances: MockEventSource[] = [];

  public onerror: EventHandler | null = null;
  private readonly listeners = new Map<string, Set<EventHandler>>();

  constructor(
    public readonly url: string,
    public readonly options?: EventSourceInit,
  ) {
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: EventHandler) {
    const existing = this.listeners.get(type) ?? new Set<EventHandler>();
    existing.add(listener);
    this.listeners.set(type, existing);
  }

  removeEventListener(type: string, listener: EventHandler) {
    this.listeners.get(type)?.delete(listener);
  }

  close = jest.fn();

  emit(type: string, data?: string) {
    const event =
      type === "mail.changed"
        ? ({ data } as MessageEvent<string>)
        : (new Event(type) as Event);
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

function openedSource(): MockEventSource {
  const [source] = MockEventSource.instances;
  if (!source) throw new Error("No event source was opened");
  return source;
}

function HookHarness({
  accountId,
  enabled = true,
  onSync,
}: {
  accountId: string | null;
  enabled?: boolean;
  onSync: (result: unknown) => void | Promise<void>;
}) {
  useMailRealtime({
    accountId,
    enabled,
    onSync: async (result) => {
      onSync(result);
    },
  });

  return null;
}

const mockApi = jest.mocked(mailDemoApiService);

let container: HTMLDivElement;
let root: Root;

describe("useMailRealtime", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    MockEventSource.instances = [];
    Object.defineProperty(window, "EventSource", {
      writable: true,
      value: MockEventSource,
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    mockApi.syncAccount.mockResolvedValue({
      accountId: "acct-1",
      initialized: false,
      changedTypes: ["Email"],
      email: {
        oldState: "email-old",
        newState: "email-new",
        created: [],
        updated: [],
        destroyed: [],
        records: [],
      },
      mailbox: {
        oldState: "mailbox-old",
        newState: "mailbox-new",
        created: [],
        updated: [],
        destroyed: [],
        records: [],
      },
      thread: {
        oldState: "thread-old",
        newState: "thread-new",
        created: [],
        updated: [],
        destroyed: [],
        records: [],
      },
      calendarImport: {
        messagesScanned: 0,
        icsPartsFound: 0,
        eventsCreated: 0,
        eventsUpdated: 0,
        eventsDeleted: 0,
        errors: [],
      },
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    jest.useRealTimers();
  });

  it("debounces mail.changed events and refetches sync data", async () => {
    const onSync = jest.fn<(result: unknown) => void>();

    await act(async () => {
      root.render(<HookHarness accountId="acct-1" onSync={onSync} />);
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(mockApi.syncAccount).toHaveBeenCalledTimes(1);
    const source = openedSource();

    act(() => {
      source.emit(
        "mail.changed",
        JSON.stringify({
          type: "mail.changed",
          accountId: "acct-1",
          changedTypes: ["Email"],
          receivedAt: "2026-05-13T09:00:00.000Z",
        }),
      );
      source.emit(
        "mail.changed",
        JSON.stringify({
          type: "mail.changed",
          accountId: "acct-1",
          changedTypes: ["Mailbox"],
          receivedAt: "2026-05-13T09:00:01.000Z",
        }),
      );
      jest.advanceTimersByTime(749);
    });

    expect(mockApi.syncAccount).toHaveBeenCalledTimes(1);

    await act(async () => {
      jest.advanceTimersByTime(1);
      await Promise.resolve();
    });

    expect(mockApi.syncAccount).toHaveBeenCalledTimes(2);
    expect(onSync).toHaveBeenCalledTimes(2);
  });

  it("ignores mail.changed events for a different accountId", async () => {
    const onSync = jest.fn<(result: unknown) => void>();

    await act(async () => {
      root.render(<HookHarness accountId="acct-1" onSync={onSync} />);
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(mockApi.syncAccount).toHaveBeenCalledTimes(1);
    const source = openedSource();

    await act(async () => {
      source.emit(
        "mail.changed",
        JSON.stringify({
          type: "mail.changed",
          accountId: "acct-OTHER",
          changedTypes: ["Email"],
          receivedAt: "2026-05-13T09:00:00.000Z",
        }),
      );
      jest.advanceTimersByTime(1000);
      await Promise.resolve();
    });

    // Should NOT trigger a sync because the accountId does not match
    expect(mockApi.syncAccount).toHaveBeenCalledTimes(1);
  });

  it("applies server-provided sync payloads without a second fetch", async () => {
    const onSync = jest.fn<(result: unknown) => void>();
    const pushedSync = {
      accountId: "acct-1",
      initialized: false,
      changedTypes: ["Email"],
      email: {
        oldState: "email-old",
        newState: "email-new",
        created: ["email-1"],
        updated: [],
        destroyed: [],
        records: [{ id: "email-1", subject: "Event reminder" }],
      },
      mailbox: {
        oldState: "mailbox-old",
        newState: "mailbox-new",
        created: [],
        updated: [],
        destroyed: [],
        records: [],
      },
      thread: {
        oldState: "thread-old",
        newState: "thread-new",
        created: [],
        updated: [],
        destroyed: [],
        records: [],
      },
      calendarImport: {
        messagesScanned: 0,
        icsPartsFound: 0,
        eventsCreated: 0,
        eventsUpdated: 0,
        eventsDeleted: 0,
        errors: [],
      },
    };

    await act(async () => {
      root.render(<HookHarness accountId="acct-1" onSync={onSync} />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(mockApi.syncAccount).toHaveBeenCalledTimes(1);
    const source = openedSource();

    await act(async () => {
      source.emit(
        "mail.changed",
        JSON.stringify({
          type: "mail.changed",
          accountId: "acct-1",
          changedTypes: ["Email"],
          receivedAt: "2026-05-13T09:00:00.000Z",
          sync: pushedSync,
        }),
      );
      jest.advanceTimersByTime(1000);
      await Promise.resolve();
    });

    expect(mockApi.syncAccount).toHaveBeenCalledTimes(1);
    expect(onSync).toHaveBeenLastCalledWith(pushedSync);
  });

  it.each(["connected", "unsupported", "failed"])(
    "discards a late sync after switching accounts (%s EventSource)",
    async (connection) => {
      if (connection === "unsupported") {
        Object.defineProperty(window, "EventSource", { value: undefined });
      } else if (connection === "failed") {
        Object.defineProperty(window, "EventSource", {
          value: function () {
            throw new Error("Connection unavailable");
          },
        });
      }
      const staleResult = await mockApi.syncAccount("acct-1");
      let finish: ((value: MailSyncResult) => void) | undefined;
      mockApi.syncAccount.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const oldOnSync = jest.fn<(result: unknown) => void>();
      const nextOnSync = jest.fn<(result: unknown) => void>();
      await act(async () =>
        root.render(<HookHarness accountId="acct-1" onSync={oldOnSync} />),
      );
      await act(async () =>
        root.render(<HookHarness accountId="acct-2" onSync={nextOnSync} />),
      );
      nextOnSync.mockClear();

      await act(async () => finish?.(staleResult));

      expect(oldOnSync).not.toHaveBeenCalled();
      expect(nextOnSync).not.toHaveBeenCalled();
      if (connection === "connected")
        expect(MockEventSource.instances[0]?.close).toHaveBeenCalledTimes(1);
    },
  );

  it("discards an in-flight sync when realtime is disabled", async () => {
    const staleResult = await mockApi.syncAccount("acct-1");
    let finish: ((value: MailSyncResult) => void) | undefined;
    mockApi.syncAccount.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const onSync = jest.fn<(result: unknown) => void>();
    await act(async () =>
      root.render(<HookHarness accountId="acct-1" onSync={onSync} />),
    );
    await act(async () =>
      root.render(
        <HookHarness accountId="acct-1" enabled={false} onSync={onSync} />,
      ),
    );
    await act(async () => finish?.(staleResult));
    expect(onSync).not.toHaveBeenCalled();
  });
});
