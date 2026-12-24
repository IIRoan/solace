/** @jest-environment jsdom */

import React, { act, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { MailCalendarInvite } from "@workspace/calendar-core";
import { CalendarInviteSection } from "./CalendarInviteSection";

jest.mock("./MailPage", () => ({
  MailPageActions: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  MailPageButton: (props: { label: string; selected?: boolean; disabled?: boolean; onPress: () => void }) => (
    <button aria-pressed={props.selected} disabled={props.disabled} onClick={props.onPress}>
      {props.label}
    </button>
  ),
  MailPageLine: ({ children }: { children?: ReactNode }) => <p>{children}</p>,
  MailPageSection: (props: { title: string; lines?: ReactNode; children?: ReactNode }) => (
    <section>
      <h3>{props.title}</h3>
      {props.lines}
      {props.children}
    </section>
  ),
  MailPageTile: () => null,
}));

const INVITE: MailCalendarInvite = {
  uid: "review@example.com",
  method: "REQUEST",
  title: "Design review",
  location: "Studio 2",
  start: { wall: "2026-12-10T14:00:00", zone: "UTC" },
  end: { wall: "2026-12-10T15:15:00", zone: "UTC" },
  icsContent: "",
};

type SectionProps = ComponentProps<typeof CalendarInviteSection>;
type Invitation = SectionProps["invitation"];

// Only the fields the section reads; the hook's other members are network actions.
const invitation = (overrides: Partial<Invitation> = {}) =>
  ({
    currentCalendarInviteEvent: { eventId: "e1", event: { id: "e1", color: "violet" }, loading: false, error: null },
    invitationStatus: "accepted",
    inviteDeclined: false,
    inviteResponsePending: null,
    ...overrides,
  }) as Invitation;

describe("CalendarInviteSection", () => {
  let container: HTMLDivElement;
  let root: Root;
  const onRespond = jest.fn();
  const onRemove = jest.fn();
  const onOpenEvent = jest.fn();

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    jest.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const render = (invite: MailCalendarInvite, state: Invitation, senderNotice: string | null = null) =>
    act(() =>
      root.render(
        <CalendarInviteSection
          invite={invite}
          invitation={state}
          senderNotice={senderNotice}
          timezone="Europe/Amsterdam"
          timeFormat="24h"
          onRespond={onRespond}
          onRemove={onRemove}
          onOpenEvent={onOpenEvent}
        />,
      ),
    );
  const labels = () => [...container.querySelectorAll("button")].map((button) => button.textContent);
  const press = (label: string) =>
    act(() => [...container.querySelectorAll("button")].find((button) => button.textContent === label)?.click());

  it("shows when the event is, the current answer and a way to the event", () => {
    render(INVITE, invitation());

    expect(container.textContent).toContain("15:00 – 16:15");
    expect(labels()).toEqual(["Going", "Maybe", "No", "Open event"]);
    expect(container.querySelector("[aria-pressed=true]")?.textContent).toBe("Going");
    press("No");
    expect(onRespond).toHaveBeenCalledWith("declined");
    press("Open event");
    expect(onOpenEvent).toHaveBeenCalledWith("e1");
  });

  it("offers only removal once the event was cancelled", () => {
    render({ ...INVITE, method: "CANCEL" }, invitation());

    expect(labels()).toEqual(["Remove from calendar"]);
    press("Remove from calendar");
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it("asks nothing while the event loads or after it was declined", () => {
    render(INVITE, invitation({ currentCalendarInviteEvent: { eventId: "e1", event: null, loading: true, error: null } }));
    expect(labels()).toEqual([]);

    render(INVITE, invitation({ inviteDeclined: true }));
    expect(labels()).toEqual([]);
    expect(container.textContent).toContain("You declined");
  });

  it("names the address the organiser will see only while an answer can still be sent", () => {
    const notice = "If you answer No, the organiser will see alex@solace.test.";
    render(INVITE, invitation(), notice);
    expect(container.textContent).toContain(notice);

    render(INVITE, invitation({ inviteDeclined: true }), notice);
    expect(container.textContent).not.toContain(notice);
  });
});
