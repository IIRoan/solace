import { isConnectionFailure } from "./calendar-helpers";
import { MailServerError } from "./mail-jmap-validation";
import { isUnreachableError, onServiceRecovered } from "./service-reachability";

type Listen = (wake: () => void) => () => void;
const delays = [1000, 2000, 4000, 8000, 8000, 6000];

function waitForConnection(ms: number, listen: Listen): Promise<void> {
  return new Promise<void>((resolve) => {
    let done = false;
    const timer = setTimeout(finish, ms);
    const wake = async () => finish();
    const offMail = onServiceRecovered("mail", wake);
    const offApi = onServiceRecovered("api", wake);
    const offDevice = listen(() => queueMicrotask(finish));
    function finish() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      offMail();
      offApi();
      offDevice();
      resolve();
    }
  });
}

/** One deadline across preparation, parallel uploads and receipt reads. Never wrap the submission POST. */
export function createMailSendRecovery(isCurrent: () => boolean, announce: (message: string) => void, listen: Listen) {
  let deadline: number | undefined;
  let lastNotice = "";
  async function retry(index: number, checking: boolean) {
    const delay = delays[index];
    deadline ??= Date.now() + 30_000;
    const remaining = deadline - Date.now();
    if (delay === undefined || remaining <= 0 || !isCurrent()) return false;
    const notice = checking ? "Checking send status…" : "Waiting for connection…";
    if (notice !== lastNotice) announce(notice);
    lastNotice = notice;
    await waitForConnection(Math.min(delay, remaining), listen);
    return isCurrent() && Date.now() <= deadline;
  }

  async function run<T>(task: () => Promise<T>, checking = false): Promise<T> {
    for (let index = 0; ; index++) {
      try {
        const result = await task();
        if (!checking || result !== null || !(await retry(index, true))) return result;
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") throw error;
        const transient = isConnectionFailure(error) ||
          (error instanceof MailServerError && error.type === "serverUnavailable") ||
          (!(error instanceof TypeError) && isUnreachableError(error));
        if (!transient || !(await retry(index, checking))) throw error;
      }
    }
  }
  return { run };
}

export type MailSendRecovery = ReturnType<typeof createMailSendRecovery>;
