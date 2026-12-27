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
import type { CalendarEvent } from "@workspace/calendar-core";
import { extractMailCalendarInvite } from "@/lib/mail/calendar-invite";
import { useMailCalendarInvitation } from "./use-mail-calendar-invitation";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { invitationByExternalIdQueryKey } from "@workspace/calendar-core";

const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
const mockInvalidate = jest.spyOn(client, "invalidateQueries");
const mockLookup = jest.fn(async () => null);
const mockImport = jest.fn(async () => ({ errors: [] }));
const mockDecline = jest.fn(async () => {});
let mockFirstResolution: Promise<CalendarEvent>;
const mockSeal = jest.fn((event: CalendarEvent) =>
  event.id === "a" ? mockFirstResolution : Promise.resolve(event),
);

jest.mock("@workspace/native-core/lib/api", () => ({
  calendarApiService: {
    sealImportedInvitationIfNeeded: (event: CalendarEvent) => mockSeal(event),
    getInvitationByExternalId: (uid: string) => uid === "a" ? Promise.resolve(mockEvent("a")) : mockLookup(),
    importInvitationIcs: () => mockImport(),
    declineInvitationIcs: () => mockDecline(),
  },
}));
jest.mock("@/lib/mail/calendar-invite", () => ({
  extractMailCalendarInvite: jest.fn(({
    message,
  }: {
    message?: { id: string } | null;
  }) => (message ? { uid: message.id, method: message.id, icsContent: message.id === "a" ? null : "ics" } : null)),
  hasCalendarInvitationMetadata: () => true,
  listCalendarAttachmentCandidates: () => [],
}));

function mockEvent(id: string): CalendarEvent {
  const date = new Date("2026-11-11T12:00:00Z");
  return {
    id,
    title: id,
    calendarId: "calendar",
    userId: "owner",
    start: date,
    end: date,
    createdAt: date,
    updatedAt: date,
  };
}

function Reader({ id, unwanted = false }: { id: string; unwanted?: boolean }) {
  return <QueryClientProvider client={client}><Message id={id} unwanted={unwanted} /></QueryClientProvider>;
}

function Message({ id, unwanted }: { id: string; unwanted: boolean }) {
  const { currentCalendarInviteEvent, inviteDeclined, inviteResponsePending, handleInvitationResponse } = useMailCalendarInvitation({
    message: { id },
    attachments: [],
    runtime: null,
    userId: "owner",
    unwanted,
  });
  return (
    <>
      <output>{currentCalendarInviteEvent?.event?.id ?? "loading"}</output>
      <button type="button" data-state={inviteResponsePending ?? (inviteDeclined ? "declined" : "open")} onClick={() => void handleInvitationResponse("declined")} />
    </>
  );
}

describe("mail invitation sealing lifetime", () => {
  let root: Root;
  let container: HTMLDivElement;
  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    jest.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    client.clear();
    container.remove();
  });
  it("does not rescan unchanged attachments on a reader rerender", async () => {
    const input = { message: { id: "b" }, attachments: [], runtime: null, userId: "owner", unwanted: false };
    client.setQueryData(invitationByExternalIdQueryKey("b"), mockEvent("b"));
    function StableReader() {
      useMailCalendarInvitation(input);
      return null;
    }
    await act(async () => root.render(<QueryClientProvider client={client}><StableReader /></QueryClientProvider>));
    await act(async () => root.render(<QueryClientProvider client={client}><StableReader /></QueryClientProvider>));
    expect(extractMailCalendarInvite).toHaveBeenCalledTimes(1);
  });

  it.each(["CANCEL", "REQUEST"])("imports %s once when no copy remains", async (id) => {
    await act(async () => root.render(<Reader id={id} />));
    for (let tick = 0; tick < 4; tick++) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    }
    expect(mockImport).toHaveBeenCalledTimes(1);
    expect(mockLookup).toHaveBeenCalledTimes(2);
  });
  it.each(["CANCEL", "REQUEST"])("changes no calendar when %s in Spam is opened, until it is moved out", async (id) => {
    const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
    await act(async () => root.render(<Reader id={id} unwanted />));
    await settle();
    expect(mockImport).not.toHaveBeenCalled();
    await act(async () => root.render(<Reader id={id} />));
    await settle();
    expect(mockImport).toHaveBeenCalledTimes(1);
  });
  it("leaves the next invitation open when the last one's decline is answered late", async () => {
    let answer: () => void = () => {};
    mockDecline.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const button = () => container.querySelector("button");
    client.setQueryData(invitationByExternalIdQueryKey("b"), mockEvent("b"));
    await act(async () => root.render(<Reader id="REQUEST" />));
    await act(async () => button()?.click());
    expect(button()?.dataset.state).toBe("declined");
    await act(async () => root.render(<Reader id="b" />));
    expect(button()?.dataset.state).toBe("open");
    await act(async () => { answer(); await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(button()?.dataset.state).toBe("open");
    expect(container.textContent).toBe("b");
  });
  it.each([false, true])(
    "keeps the new invitation when the old seal finishes late (imported=%s)",
    async (imported) => {
      let finishFirst: ((value: CalendarEvent) => void) | undefined;
      mockFirstResolution = new Promise((resolve) => {
        finishFirst = resolve;
      });
      client.setQueryData(invitationByExternalIdQueryKey("a"), imported ? null : mockEvent("a"));
      await act(async () => root.render(<Reader id="a" />));
      expect(mockSeal).toHaveBeenCalledWith(
        expect.objectContaining({ id: "a" }),
      );
      client.setQueryData(invitationByExternalIdQueryKey("b"), mockEvent("b"));
      await act(async () => root.render(<Reader id="b" />));
      expect(container.textContent).toBe("b");
      const invalidations = mockInvalidate.mock.calls.length;
      await act(async () => finishFirst?.(mockEvent("a")));
      expect(container.textContent).toBe("b");
      expect(mockInvalidate).toHaveBeenCalledTimes(invalidations + 1);
    },
  );
});
