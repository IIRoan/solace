/** @jest-environment jsdom */

import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createRoot, type Root } from "react-dom/client";

jest.mock("lucide-react", () => new Proxy({}, { get: () => () => null }));
jest.mock("@workspace/ui/components/calendar", () => ({
  EncryptionStatusBadge: () => null,
  getColorSwatchValue: () => "transparent",
}));
jest.mock("@workspace/ui/components/ui/tooltip", () => ({
  SimpleTooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock("@workspace/ui/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuItem: ({ children }: { children: React.ReactNode }) => <div role="menuitem">{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { EventEditorReadHeader } from "../../components/event-editor/event-editor-read-header";
import { EventInvitationAnswer } from "../../components/event-editor/event-invitation-answer";
import type { EventEditorFormState } from "../../components/event-editor/types";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const setShowRecurringDeleteModal = jest.fn();
const onDelete = jest.fn();

function renderHeader(event: Record<string, unknown>, canEditEvent = true) {
  const eventForm = {
    canDuplicate: true,
    selectedEvent: { id: "event-1", userId: "user-1", isSynced: false, ...event },
    setEventViewMode: jest.fn(),
    setShowRecurringDeleteModal,
    // Only the fields the header reads.
  } as unknown as EventEditorFormState;
  act(() =>
    root.render(
      <EventEditorReadHeader
        badgeItem={null}
        calendar={{ name: "Work", color: "blue" }}
        canEditEvent={canEditEvent}
        eventForm={eventForm}
        onClose={() => {}}
        onDelete={onDelete}
        onDownloadIcs={() => {}}
      />,
    ),
  );
  return Array.from(container.querySelectorAll("button")).map((button) => button.getAttribute("aria-label"));
}

const invitation = (status: string) => ({
  externalId: "uid-123@example.com",
  participants: [{ userId: "user-1", email: "user@example.com", role: "attendee", status }],
});

describe("EventEditorReadHeader", () => {
  beforeEach(() => jest.clearAllMocks());

  it("offers edit, delete, duplicate and export for an own event", () => {
    expect(renderHeader({})).toEqual(["Edit", "Delete", "More actions", "Close"]);
    expect(container.textContent).toContain("Work");
    expect(container.textContent).toContain("Duplicate");
    expect(container.textContent).toContain("Export .ics");
  });

  it("deletes an accepted invitation but not one still waiting for an answer", () => {
    expect(renderHeader(invitation("pending"), false)).not.toContain("Delete");
    expect(renderHeader(invitation("accepted"), false)).toContain("Delete");
  });

  it("removes a cancelled invitation instead of editing it", () => {
    const labels = renderHeader({ ...invitation("accepted"), isCancelled: true }, false);
    expect(labels).toContain("Remove from calendar");
    expect(labels).not.toContain("Edit");
  });

  it("offers no edit for an event whose content did not open", () => {
    expect(renderHeader({ contentUnavailable: true })).not.toContain("Edit");
  });

  it("asks which occurrences to delete for a series", () => {
    renderHeader({ recurrence: { freq: "WEEKLY" } });
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Delete"]')?.click());
    expect(setShowRecurringDeleteModal).toHaveBeenCalledWith(true);
    expect(onDelete).not.toHaveBeenCalled();
  });
});

describe("EventInvitationAnswer", () => {
  it("marks the stored answer and sends the one pressed", () => {
    const onRespond = jest.fn();
    act(() =>
      root.render(<EventInvitationAnswer pending={null} status="accepted" onRespond={onRespond} />),
    );
    const buttons = Array.from(container.querySelectorAll("button"));
    expect(buttons.map((button) => [button.textContent, button.getAttribute("aria-pressed")])).toEqual([
      ["Going", "true"],
      ["Maybe", "false"],
      ["No", "false"],
    ]);
    act(() => buttons[2]?.click());
    expect(onRespond).toHaveBeenCalledWith("declined");
  });

  it("takes no second answer while one is being sent", () => {
    act(() =>
      root.render(<EventInvitationAnswer pending="tentative" status={null} onRespond={() => {}} />),
    );
    expect(Array.from(container.querySelectorAll("button")).every((button) => button.disabled)).toBe(true);
  });
});
