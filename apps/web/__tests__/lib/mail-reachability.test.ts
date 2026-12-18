import { afterEach, expect, it, jest } from "@jest/globals";
import { getReachability, reportReachability } from "@workspace/calendar-core";
import { StalwartJmapClient } from "../../lib/mail/jmap-client";
import type { JmapSession } from "../../lib/mail/types";

const session: JmapSession = {
  apiUrl: "http://localhost:4001/api/mail/jmap/",
  accounts: { acc1: { name: "Primary" } },
  primaryAccounts: { "urn:ietf:params:jmap:mail": "acc1" },
};

afterEach(() => reportReachability("mail", true));

function clientAnswering(store: "down" | "up") {
  const fetcher = jest.fn(async (_url: string, init?: RequestInit) => {
    const { methodCalls } = JSON.parse(String(init?.body)) as { methodCalls: [string, unknown, string][] };
    const methodResponses = methodCalls.map(([method, , id]) =>
      store === "down" ? ["error", { type: "serverUnavailable" }, id] : [method, { list: [] }, id],
    );
    return Response.json({ methodResponses });
  });
  const client = new StalwartJmapClient({ baseUrl: "http://localhost:4001/api/mail/jmap", accessToken: "token", fetcher });
  jest.spyOn(client, "discoverSession").mockResolvedValue(session);
  return client;
}

it("reports the mail store down while JMAP answers serverUnavailable and up once it reads again", async () => {
  await clientAnswering("down").probeReachability().catch(() => undefined);
  expect(getReachability().unreachable).toEqual(["mail"]);
  await clientAnswering("up").probeReachability();
  expect(getReachability().unreachable).toEqual([]);
});
