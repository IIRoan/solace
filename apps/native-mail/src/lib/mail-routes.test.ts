import { QueryClient } from "@tanstack/react-query";
import {
  MAIL_HOME_ROUTE,
  MAIL_PUSH_TAP_HANDLER,
  calendarEventDeepLink,
  mailMessageRoute,
} from "./mail-routes";

describe("mail routes", () => {
  it("encodes message ids in the message route", () => {
    expect(mailMessageRoute("em/1")).toBe("/mail/message/em%2F1");
  });

  it("deep links events into the matching calendar app build", () => {
    expect(calendarEventDeepLink("evt-1", "production")).toBe(
      "solace://event/evt-1",
    );
    expect(calendarEventDeepLink("evt-1", "preview")).toBe(
      "solace://event/evt-1",
    );
    expect(calendarEventDeepLink("evt 1", "development")).toBe(
      "solace-dev://event/evt%201",
    );
  });
});

describe("mail push tap handler", () => {
  const client = new QueryClient();
  client.setQueryData(["mail", "runtime"], { accountId: "n" });
  it("only opens a validated message in the current mailbox", () => {
    const tap = { t: "mail", accountId: "n" };
    for (const mid of ["d0aaaae2i", "d0aaaae2j"]) {
      expect(MAIL_PUSH_TAP_HANDLER.route({ ...tap, mid }, client)).toBe(
        mailMessageRoute(mid),
      );
    }
    for (const mid of [undefined, "", 123, " ", " b", "../wrong", "ab"]) {
      expect(MAIL_PUSH_TAP_HANDLER.route({ ...tap, mid }, client)).toBe(
        MAIL_HOME_ROUTE,
      );
    }
    expect(
      MAIL_PUSH_TAP_HANDLER.route(
        { t: "mail", mid: "b", accountId: "c" },
        client,
      ),
    ).toBe(MAIL_HOME_ROUTE);
    expect(MAIL_PUSH_TAP_HANDLER.route({ t: "mail", mid: "b" }, client)).toBe(
      MAIL_HOME_ROUTE,
    );
  });

  it("ignores event and unknown taps", () => {
    expect(
      MAIL_PUSH_TAP_HANDLER.route({ t: "event", eid: "evt-1" }),
    ).toBeNull();
    expect(MAIL_PUSH_TAP_HANDLER.route({})).toBeNull();
  });

  it("invalidates mail queries narrowly", () => {
    const invalidateQueries = jest.spyOn(client, "invalidateQueries");
    MAIL_PUSH_TAP_HANDLER.invalidate(client, {
      t: "mail",
      mid: "b",
      accountId: "n",
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ["mail", "message", "b"],
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ["mail", "messages"],
    });
    expect(invalidateQueries).not.toHaveBeenCalledWith({ queryKey: ["mail"] });

    invalidateQueries.mockClear();
    MAIL_PUSH_TAP_HANDLER.invalidate(client, {
      t: "event",
      eid: "evt-1",
    });
    expect(invalidateQueries).not.toHaveBeenCalled();
  });
});
