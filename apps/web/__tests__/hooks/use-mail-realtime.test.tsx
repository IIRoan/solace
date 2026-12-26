/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";
import { reportReachability } from "@workspace/calendar-core";
import { toast } from "@workspace/ui/lib/toast";

jest.mock("@workspace/logger", () => ({
  createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));
jest.mock("@workspace/ui/lib/toast", () => ({ toast: { success: jest.fn() } }));
jest.mock("@/lib/mail/api-service", () => ({ mailDemoApiService: { syncAccount: jest.fn() } }));

import { useMailRealtime } from "@/hooks/use-mail-realtime";
import { mailDemoApiService } from "@/lib/mail/api-service";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class MockEventSource extends EventTarget {
  static readonly CLOSED = 2;
  static instances: MockEventSource[] = [];
  readyState = 0;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {
    super();
    MockEventSource.instances.push(this);
  }

  close = jest.fn(() => {
    this.readyState = MockEventSource.CLOSED;
  });

  connect() {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }

  /** A browser retries a dropped connection itself, but gives up on an answer that is not a stream. */
  fail(readyState: 0 | 2) {
    this.readyState = readyState;
    this.onerror?.();
  }

  push(payload: unknown) {
    this.dispatchEvent(new MessageEvent("mail.changed", { data: JSON.stringify(payload) }));
  }
}

const calendarImport = { messagesScanned: 0, icsPartsFound: 0, eventsCreated: 0, eventsUpdated: 0, eventsDeleted: 0, errors: [] };
const untouched = { oldState: "a", newState: "a", created: [], updated: [], destroyed: [], records: [] };
const syncAccount = jest.mocked(mailDemoApiService.syncAccount);
const onChange = jest.fn(async () => undefined);
const latestSource = () => {
  const source = MockEventSource.instances.at(-1);
  if (!source) throw new Error("No event source was opened");
  return source;
};

function Harness({ accountId, enabled = true }: { accountId: string; enabled?: boolean }) {
  useMailRealtime({ accountId, enabled, onChange });
  return null;
}

describe("useMailRealtime", () => {
  let root: Root;

  beforeEach(async () => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    MockEventSource.instances = [];
    Object.defineProperty(globalThis, "EventSource", { writable: true, configurable: true, value: MockEventSource });
    syncAccount.mockResolvedValue({
      accountId: "acct-1", initialized: false, changedTypes: [], email: untouched, mailbox: untouched, thread: untouched, calendarImport,
    });
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(<Harness accountId="acct-1" />));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    jest.useRealTimers();
  });

  it("reads mail again on every connection and every change of this account", () => {
    expect(onChange).toHaveBeenCalledTimes(1);
    latestSource().connect();
    expect(onChange).toHaveBeenCalledTimes(2);
    latestSource().push({ accountId: "acct-other" });
    expect(onChange).toHaveBeenCalledTimes(2);
    latestSource().push({ accountId: "acct-1" });
    expect(onChange).toHaveBeenCalledTimes(3);
    latestSource().fail(0);
    latestSource().connect();
    expect(onChange).toHaveBeenCalledTimes(4);
    expect(MockEventSource.instances).toHaveLength(1);
  });

  it("files invitations from new mail each time it connects", () => {
    expect(syncAccount).not.toHaveBeenCalled();
    latestSource().connect();
    latestSource().fail(0);
    latestSource().connect();
    expect(syncAccount).toHaveBeenCalledTimes(2);
  });

  it("reads mail again each minute while the tab is visible, also after a read that failed", async () => {
    onChange.mockClear();
    onChange.mockRejectedValueOnce(new Error("offline"));
    await jest.advanceTimersByTimeAsync(120_000);
    expect(onChange).toHaveBeenCalledTimes(2);
    const visibility = jest.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await jest.advanceTimersByTimeAsync(120_000);
    visibility.mockRestore();
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it("opens a stream the server refused again, waiting longer each time until one connects", () => {
    const waitsFor = (ms: number) => {
      const opened = MockEventSource.instances.length;
      latestSource().fail(2);
      jest.advanceTimersByTime(ms - 1);
      expect(MockEventSource.instances).toHaveLength(opened);
      jest.advanceTimersByTime(1);
      expect(MockEventSource.instances).toHaveLength(opened + 1);
    };
    for (const seconds of [5, 10, 20, 40, 80, 160, 300, 300]) waitsFor(seconds * 1000);
    latestSource().connect();
    waitsFor(5_000);
  });

  it.each([
    ["the browser is online again", () => window.dispatchEvent(new Event("online"))],
    ["the tab is shown again", () => document.dispatchEvent(new Event("visibilitychange"))],
    ["the mail server answers again", () => {
      reportReachability("mail", false);
      reportReachability("mail", true);
    }],
  ])("reads mail and reopens a refused stream at once when %s", (_when, happen) => {
    latestSource().fail(2);
    onChange.mockClear();
    happen();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(MockEventSource.instances).toHaveLength(2);
    jest.advanceTimersByTime(600_000);
    expect(MockEventSource.instances).toHaveLength(2);
  });

  it("says when invitations in new mail changed the calendar", () => {
    latestSource().push({ accountId: "acct-1", sync: { calendarImport: { ...calendarImport, eventsCreated: 2 } } });
    expect(toast.success).toHaveBeenCalledWith("Calendar updated from 2 email invite changes.");
  });

  it("stops with the mailbox it belongs to", async () => {
    const source = latestSource();
    source.fail(2);
    await act(async () => root.render(<Harness accountId="acct-1" enabled={false} />));
    onChange.mockClear();
    window.dispatchEvent(new Event("online"));
    jest.advanceTimersByTime(600_000);
    expect(source.close).toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(MockEventSource.instances).toHaveLength(1);
  });
});
