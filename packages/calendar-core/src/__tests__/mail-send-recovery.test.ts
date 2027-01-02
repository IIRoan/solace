import { createMailSendRecovery } from "../mail-send-recovery";
import { reportReachability } from "../service-reachability";

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  reportReachability("mail", true);
  jest.useRealTimers();
});

const offline = new TypeError("Network request failed");

it("backs off for a short outage and releases every listener when the retry budget expires", async () => {
  const remove = jest.fn();
  const notice = jest.fn();
  const recovery = createMailSendRecovery(() => true, notice, () => remove);
  const started = Date.now();
  const attempts: number[] = [];
  const failed = recovery.run(async () => {
    attempts.push(Date.now() - started);
    throw offline;
  });
  const result = expect(failed).rejects.toBe(offline);
  await jest.advanceTimersByTimeAsync(30_000);
  await result;
  expect(attempts).toEqual([0, 1000, 3000, 7000, 15000, 23000, 29000]);
  expect(remove).toHaveBeenCalledTimes(6);
  expect(notice).toHaveBeenCalledTimes(1);
});

it("resumes as soon as the mail server answers", async () => {
  reportReachability("mail", false);
  const recovery = createMailSendRecovery(() => true, jest.fn(), () => jest.fn());
  const task = jest.fn(async () => "ready").mockRejectedValueOnce(offline);
  const pending = recovery.run(task);
  await jest.advanceTimersByTimeAsync(10);
  reportReachability("mail", true);
  await expect(pending).resolves.toBe("ready");
  expect(task).toHaveBeenCalledTimes(2);
});

it("stops when the compose scope or owner has changed", async () => {
  let current = true;
  const recovery = createMailSendRecovery(() => current, jest.fn(), () => jest.fn());
  const task = jest.fn(async () => { throw offline; });
  const failed = expect(recovery.run(task)).rejects.toBe(offline);
  await jest.advanceTimersByTimeAsync(1);
  current = false;
  await jest.advanceTimersByTimeAsync(1000);
  await failed;
  expect(task).toHaveBeenCalledTimes(1);
});

it.each([new Error("Invalid recipient"), new TypeError("Invalid key"), { status: 401 }, Object.assign(new Error("Canceled"), { name: "AbortError" })])(
  "does not retry a permanent failure or cancellation %p",
  async (error) => {
    const notice = jest.fn();
    const recovery = createMailSendRecovery(() => true, notice, () => jest.fn());
    await expect(recovery.run(async () => { throw error; })).rejects.toBe(error);
    expect(notice).not.toHaveBeenCalled();
  },
);
