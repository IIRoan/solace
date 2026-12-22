import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@workspace/ui/lib/toast", () => ({
  toast: { error: jest.fn(), success: jest.fn() },
}));

import { toast } from "@workspace/ui/lib/toast";
import { handleCalendarCreate } from "@/components/command-palette/calendar-utils";

async function createRefusedWith(error: unknown) {
  const setCalendarValidationErrors = jest.fn();
  await handleCalendarCreate(
    "Work",
    "blue",
    false,
    [],
    { createCalendar: jest.fn(async () => Promise.reject(error)) },
    {
      setCalendarValidationErrors,
      setCalendarSaving: jest.fn(),
      setCalendarName: jest.fn(),
      setCalendarColor: jest.fn(),
      setCalendarIsDefault: jest.fn(),
    },
    jest.fn(),
  );
  return setCalendarValidationErrors.mock.lastCall?.[0];
}

describe("handleCalendarCreate", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("puts a colour the API refused beside the colour field", async () => {
    await expect(
      createRefusedWith({
        error: "Validation Error",
        code: "VALIDATION",
        message: "Reworded",
        statusCode: 400,
        details: { issues: [{ path: "color", message: "Reworded" }] },
      }),
    ).resolves.toEqual({ color: "Choose one of the preset colors" });
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("says any other failure in a toast", async () => {
    await expect(
      createRefusedWith({
        error: "x",
        code: "INTERNAL",
        message: "x",
        statusCode: 500,
      }),
    ).resolves.toEqual({});
    expect(toast.error).toHaveBeenCalledTimes(1);
  });
});
