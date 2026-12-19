import { describe, expect, it } from "@jest/globals";
import {
  getInviteCreateFeedback,
  getOperationWarningMessages,
  getOperationWarnings,
} from "../operation-warnings";

describe("operation-warnings", () => {
  it("returns no warnings for payloads without them", () => {
    expect(getOperationWarnings({ id: "event-1" })).toEqual([]);
    expect(getOperationWarningMessages(null)).toEqual([]);
  });

  it("extracts warning messages from mutation payloads", () => {
    const payload = {
      id: "event-1",
      warnings: [
        {
          code: "email_delivery_failed",
          message: "Could not deliver the invite email to guest@example.com. Try again later or contact support.",
          target: "guest@example.com",
        },
      ],
    };

    expect(getOperationWarnings(payload)).toHaveLength(1);
    expect(getOperationWarningMessages(payload)).toEqual([
      "Could not deliver the invite email to guest@example.com. Try again later or contact support.",
    ]);
  });

  it("builds invite feedback that reflects delivery failures", () => {
    expect(getInviteCreateFeedback("friend@example.com", {})).toEqual({
      tone: "success",
      text: "Invite email sent to friend@example.com.",
    });

    expect(
      getInviteCreateFeedback("friend@example.com", {
        warnings: [
          {
            code: "email_delivery_failed",
            message: "Could not deliver the invite email to friend@example.com. Try again later or contact support.",
            target: "friend@example.com",
          },
        ],
      }),
    ).toEqual({
      tone: "warning",
      text: `Invite created for friend@example.com. Could not deliver the invite email to friend@example.com. Try again later or contact support.`,
    });
  });
});
