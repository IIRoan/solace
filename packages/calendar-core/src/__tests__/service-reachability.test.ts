import {
  REACHABILITY_RETRY_MS,
  getReachability,
  isJmapServerUnavailable,
  isOnConnectionCard,
  isUnreachableError,
  onServiceRecovered,
  reachabilityNotice,
  reachabilityRetryText,
  registerReachabilityProbe,
  reportReachability,
  retryReachabilityNow,
  subscribeReachability,
  trackUnreachable,
} from "../service-reachability";

const settle = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  reportReachability("api", true);
  reportReachability("mail", true);
  jest.runOnlyPendingTimers();
  jest.useRealTimers();
});

describe("service reachability", () => {
  it("treats network failures, timeouts and 502–504 as unreachable, and any other answer as up", () => {
    expect(isUnreachableError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isUnreachableError(Object.assign(new Error("timeout"), { name: "AbortError" }))).toBe(true);
    expect(isUnreachableError(Object.assign(new Error("cancelled"), { name: "AbortError" }), true)).toBe(false);
    expect(isUnreachableError({ statusCode: 503, message: "busy" })).toBe(true);
    expect(isUnreachableError({ status: 500 })).toBe(false);
    expect(isUnreachableError({ statusCode: 401 })).toBe(false);
    expect(isUnreachableError(new SyntaxError("bad json"))).toBe(false);
    expect(isUnreachableError("offline")).toBe(false);
  });

  it("notifies only when a service changes state, keeps the snapshot stable and says briefly that it recovered", () => {
    const listener = jest.fn();
    const unsubscribe = subscribeReachability(listener);
    reportReachability("mail", true);
    expect(listener).not.toHaveBeenCalled();
    reportReachability("mail", false);
    const snapshot = getReachability();
    reportReachability("mail", false);
    expect(getReachability()).toBe(snapshot);
    expect(snapshot.unreachable).toEqual(["mail"]);
    expect(isOnConnectionCard("mail")).toBe(true);
    reportReachability("mail", true);
    expect(getReachability()).toMatchObject({ unreachable: [], recovered: ["mail"], retryAt: null });
    expect([isOnConnectionCard("mail"), isOnConnectionCard("api")]).toEqual([true, false]);
    jest.advanceTimersByTime(3_000);
    expect(getReachability().recovered).toEqual([]);
    expect(isOnConnectionCard("mail")).toBe(false);
    unsubscribe();
  });

  it("checks an unreachable service again every 10 s through its registered probe, or at once on request", async () => {
    reportReachability("api", false);
    expect(getReachability().retryAt).toBeNull();
    const probe = jest.fn(async () => undefined);
    const unregister = registerReachabilityProbe("api", probe);
    const { retryAt } = getReachability();
    expect(retryAt).toBe(Math.ceil((Date.now() + REACHABILITY_RETRY_MS) / 1000) * 1000);
    jest.advanceTimersByTime((retryAt ?? 0) - Date.now());
    expect(probe).toHaveBeenCalledTimes(1);
    expect(getReachability().checking).toBe(true);
    await settle();
    expect(getReachability().checking).toBe(false);
    retryReachabilityNow();
    expect(probe).toHaveBeenCalledTimes(2);
    reportReachability("api", true);
    await settle();
    expect(getReachability().retryAt).toBeNull();
    unregister();
  });

  it("tells of a recovery once per outage, for its own service and only while subscribed", async () => {
    const recovered = jest.fn(async () => undefined);
    reportReachability("api", false);
    const stop = onServiceRecovered("api", recovered);
    reportReachability("mail", false);
    reportReachability("mail", true);
    reportReachability("api", false);
    expect(recovered).not.toHaveBeenCalled();
    reportReachability("api", true);
    reportReachability("api", true);
    await settle();
    jest.runOnlyPendingTimers();
    expect(recovered).toHaveBeenCalledTimes(1);
    reportReachability("api", false);
    reportReachability("api", true);
    expect(recovered).toHaveBeenCalledTimes(2);
    stop();
    reportReachability("api", false);
    reportReachability("api", true);
    expect(recovered).toHaveBeenCalledTimes(2);
  });

  it("waits longer each time the refresh itself takes the service down, and forgets that once it works", async () => {
    let calls = 0;
    let isBroken = true;
    const stop = onServiceRecovered("api", async () => {
      calls += 1;
      if (!isBroken) return;
      reportReachability("api", false);
      throw new Error("Service unavailable");
    });
    /** Lets the check of the connection succeed every five seconds, as a healthy session route would. */
    const callsWithin = async (ms: number) => {
      calls = 0;
      for (let passed = 0; passed < ms; passed += 5_000) {
        reportReachability("api", true);
        await jest.advanceTimersByTimeAsync(5_000);
      }
      return calls;
    };
    reportReachability("api", false);
    reportReachability("api", true);
    expect(calls).toBe(1);
    await settle();
    expect(await callsWithin(25_000)).toBe(0);
    expect(await callsWithin(60_000)).toBe(1);
    expect(await callsWithin(3_600_000)).toBeLessThanOrEqual(13);

    isBroken = false;
    expect(await callsWithin(600_000)).toBe(1);
    calls = 0;
    reportReachability("api", false);
    reportReachability("api", true);
    expect(calls).toBe(1);
    stop();
  });

  it("drops a refresh that is still waiting when it is unsubscribed or the service goes down again", async () => {
    const refresh = jest.fn(async () => reportReachability("api", false));
    const stop = onServiceRecovered("api", refresh);
    reportReachability("api", false);
    reportReachability("api", true);
    await settle();
    reportReachability("api", true);
    reportReachability("api", false);
    await jest.advanceTimersByTimeAsync(600_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    reportReachability("api", true);
    stop();
    await jest.advanceTimersByTimeAsync(600_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("reports only fetches that reached no server, ignoring the caller's own abort", async () => {
    await trackUnreachable("mail", Promise.resolve(new Response(null, { status: 200 })));
    expect(getReachability().unreachable).toEqual([]);
    await trackUnreachable("mail", Promise.resolve(new Response(null, { status: 503 })));
    expect(getReachability().unreachable).toEqual(["mail"]);
    await trackUnreachable("mail", Promise.resolve(new Response(null, { status: 200 })));
    expect(getReachability().unreachable).toEqual(["mail"]);
    reportReachability("mail", true);

    const controller = new AbortController();
    controller.abort();
    const aborted = Object.assign(new Error("aborted"), { name: "AbortError" });
    await expect(trackUnreachable("mail", Promise.reject(aborted), controller.signal)).rejects.toBe(aborted);
    expect(getReachability().unreachable).toEqual([]);
    await expect(trackUnreachable("mail", Promise.reject(new TypeError("offline")))).rejects.toThrow("offline");
    expect(getReachability().unreachable).toEqual(["mail"]);
  });

  it("recognises a JMAP store outage inside a 200 answer", () => {
    const unavailable = ["error", { type: "serverUnavailable", description: "temporarily unavailable" }, "m"];
    expect(isJmapServerUnavailable([["Mailbox/get", { list: [] }, "a"], unavailable])).toBe(true);
    expect(isJmapServerUnavailable([["error", { type: "invalidArguments" }, "m"]])).toBe(false);
    expect(isJmapServerUnavailable(undefined)).toBe(false);
  });

  it("describes what is affected, that it recovers on its own, and when it checks next", () => {
    expect(reachabilityNotice([])).toBeNull();
    const mail = reachabilityNotice(["mail"]);
    expect(mail?.label).toBe("Can't reach Solace");
    expect(mail?.description).toContain("Mail sent to you isn't lost");
    expect(mail?.description).not.toContain("Changes can't be saved");
    expect(reachabilityNotice(["api", "mail"])?.description).toMatch(/^Changes can't be saved.*New mail can't load/);
    expect(reachabilityRetryText(16_000, false, 10_000)).toBe("Retrying in 6s");
    expect(reachabilityRetryText(20_500, false, 10_000)).toBe("Retrying in 10s");
    expect(reachabilityRetryText(16_000, true, 10_000)).toBe("Checking…");
  });
});
