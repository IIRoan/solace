import { describe, expect, it } from "@jest/globals";
import { formatParticipantStatus } from "../event-participant-status";

describe("formatParticipantStatus", () => {
  it.each([
    ["accepted", "Going"],
    ["tentative", "Maybe"],
    ["declined", "Not going"],
    ["pending", "No reply"],
    [undefined, "No reply"],
  ] as const)("shows %s as %s", (status, copy) => {
    expect(formatParticipantStatus(status)).toBe(copy);
  });
});
