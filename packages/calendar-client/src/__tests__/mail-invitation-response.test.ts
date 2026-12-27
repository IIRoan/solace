import { describe, expect, it, jest } from "@jest/globals";
import { invitationByExternalIdQueryKey, type CalendarEvent } from "@workspace/calendar-core";
import {
  loadMailInvitationEvent,
  respondToMailInvitation,
} from "../mail-invitation-response";

const imported = { id: "evt-1", title: "Lunch" } as CalendarEvent;
const synced = { ...imported, stalwartEventId: "jmap-1" } as CalendarEvent;

function fakeApi(overrides: Record<string, unknown> = {}) {
  return {
    declineInvitationIcs: jest.fn(async () => ({ declined: true })),
    deleteEvent: jest.fn(async () => ({ success: true })),
    importInvitationIcs: jest.fn(async () => ({ errors: [] as string[] })),
    getInvitationByExternalId: jest.fn(async () => imported),
    respondToInvitation: jest.fn(async () => synced),
    sealImportedInvitationIfNeeded: jest.fn(async (event: CalendarEvent) => ({ ...event, sealed: true })),
    ...overrides,
  };
}

const respond = (api: ReturnType<typeof fakeApi>, input: Partial<Parameters<typeof respondToMailInvitation>[1]>) =>
  respondToMailInvitation(api as never, {
    status: "accepted",
    inviteUid: "uid-1",
    icsContent: "BEGIN:VCALENDAR",
    event: null,
    ...input,
  });

describe("respondToMailInvitation", () => {
  it("imports, loads and seals an invitation accepted over ICS", async () => {
    const api = fakeApi();
    await expect(respond(api, {})).resolves.toEqual({
      event: { ...imported, sealed: true },
      declined: false,
      message: "Invitation accepted.",
    });
    expect(api.importInvitationIcs).toHaveBeenCalledWith("BEGIN:VCALENDAR", { status: "accepted" });
    expect(api.getInvitationByExternalId).toHaveBeenCalledWith("uid-1", { syncRemote: false });
  });

  it("declines over ICS once, leaving the hidden copy that keeps the mail from bringing it back", async () => {
    const api = fakeApi();
    await expect(respond(api, { status: "declined", event: imported })).resolves.toEqual({
      event: null,
      declined: true,
      message: "Invitation declined.",
    });
    expect(api.declineInvitationIcs).toHaveBeenCalledTimes(1);
    expect(api.deleteEvent).not.toHaveBeenCalled();
    expect(api.respondToInvitation).not.toHaveBeenCalled();
  });

  it("answers a synced copy through the API, which seals what it returns", async () => {
    const api = fakeApi();
    await expect(respond(api, { status: "tentative", event: synced, icsContent: null })).resolves.toEqual({
      event: synced,
      declined: false,
      message: "Marked as tentative.",
    });
    expect(api.respondToInvitation).toHaveBeenCalledWith("evt-1", "tentative");
    expect(api.importInvitationIcs).not.toHaveBeenCalled();
  });

  it("reports a synced decline that removed the event", async () => {
    const api = fakeApi({ respondToInvitation: jest.fn(async () => ({ deleted: true })) });
    await expect(respond(api, { status: "declined", event: synced })).resolves.toEqual({
      event: null,
      declined: true,
      message: "Invitation declined and removed from your calendar.",
    });
  });

  it.each([
    ["the ICS is missing", { icsContent: null }, fakeApi(), "Invitation details are unavailable."],
    ["the import reports an error", {}, fakeApi({ importInvitationIcs: jest.fn(async () => ({ errors: ["Calendar is read-only."] })) }), "Calendar is read-only."],
    ["the imported copy cannot be loaded", {}, fakeApi({ getInvitationByExternalId: jest.fn(async () => null) }), "Invitation was accepted but could not be loaded."],
  ])("rejects when %s", async (_label, input, api, message) => {
    await expect(respond(api, input)).rejects.toThrow(message);
  });
});

describe("loadMailInvitationEvent", () => {
  const declinedCopy = {
    ...imported,
    userId: "user-1",
    participants: [{ userId: "user-1", role: "attendee", status: "declined" }],
  } as CalendarEvent;

  function load(
    api: ReturnType<typeof fakeApi>,
    input: Partial<Parameters<typeof loadMailInvitationEvent>[2]> = {},
  ) {
    const queryClient = { setQueryData: jest.fn(), invalidateQueries: jest.fn(async () => undefined) };
    const result = loadMailInvitationEvent(api as never, queryClient as never, {
      inviteUid: "uid-1",
      method: "REQUEST",
      icsContent: "BEGIN:VCALENDAR",
      existing: null,
      declined: false,
      notLoadedError: "Not loaded.",
      isCancelled: () => false,
      ...input,
    });
    return { result, queryClient };
  }

  it("seals the copy the invitation query found", async () => {
    const api = fakeApi();
    const { result, queryClient } = load(api, { existing: imported });
    await expect(result).resolves.toEqual({
      event: { ...imported, sealed: true },
      error: null,
      declined: false,
    });
    expect(api.importInvitationIcs).not.toHaveBeenCalled();
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ["events"] });
  });

  it("keeps month queries fresh for an already sealed copy", async () => {
    const { result, queryClient } = load(fakeApi({ sealImportedInvitationIfNeeded: async () => imported }), { existing: imported });
    await expect(result).resolves.toMatchObject({ event: imported });
    expect(queryClient.invalidateQueries).not.toHaveBeenCalled();
  });

  it("leaves a declined invitation alone", async () => {
    const api = fakeApi();
    await expect(load(api, { existing: declinedCopy }).result).resolves.toEqual({
      event: null,
      error: null,
      declined: true,
    });
    await expect(load(api, { existing: imported, declined: true }).result).resolves.toEqual({
      event: null,
      error: null,
    });
    expect(api.sealImportedInvitationIfNeeded).not.toHaveBeenCalled();
    expect(api.importInvitationIcs).not.toHaveBeenCalled();
  });

  it("imports, reloads and seals an invitation without a copy", async () => {
    const api = fakeApi();
    const { result, queryClient } = load(api);
    await expect(result).resolves.toEqual({
      event: { ...imported, sealed: true },
      error: null,
      declined: false,
    });
    expect(api.importInvitationIcs).toHaveBeenCalledWith("BEGIN:VCALENDAR");
    expect(queryClient.setQueryData).toHaveBeenCalledWith(invitationByExternalIdQueryKey("uid-1"), { ...imported, sealed: true });
    expect(api.getInvitationByExternalId).toHaveBeenCalledWith("uid-1", { syncRemote: false });
  });

  it.each([
    ["the import fails", fakeApi({ importInvitationIcs: jest.fn(async () => ({ errors: ["Calendar is read-only."] })) }), "Calendar is read-only."],
    ["the imported copy cannot be read back", fakeApi({ getInvitationByExternalId: jest.fn(async () => null) }), "Not loaded."],
  ])("reports when %s", async (_label, api, error) => {
    await expect(load(api).result).resolves.toEqual(expect.objectContaining({ event: null, error }));
  });

  it("applies a cancellation and reports why a missing copy was not removed", async () => {
    const api = fakeApi({
      importInvitationIcs: jest.fn(async () => ({ errors: ["Unknown event."] })),
      getInvitationByExternalId: jest.fn(async () => null),
    });
    const { result, queryClient } = load(api, { method: "CANCEL", existing: imported });
    await expect(result).resolves.toEqual({ event: null, error: "Unknown event." });
    expect(queryClient.setQueryData).toHaveBeenCalledWith(invitationByExternalIdQueryKey("uid-1"), null);
    expect(api.sealImportedInvitationIfNeeded).not.toHaveBeenCalled();
  });

  it("stops before its next request once the message changed", async () => {
    const api = fakeApi();
    const { result, queryClient } = load(api, { isCancelled: () => true });
    await expect(result).resolves.toBeNull();
    expect(api.importInvitationIcs).toHaveBeenCalled();
    expect(queryClient.setQueryData).not.toHaveBeenCalled();
    expect(api.getInvitationByExternalId).not.toHaveBeenCalled();
  });
});
