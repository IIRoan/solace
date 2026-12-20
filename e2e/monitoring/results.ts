export const checks = [
  "sign-in",
  "calendar",
  "search",
  "inbox",
  "reader",
] as const;
type Check = (typeof checks)[number];

export type Sample = {
  check: Check;
  status: "succeeded" | "failed" | "skipped";
  ms: number;
};

type Step = { name: string; status: string; duration: number };

// Elastic results can contain page text, URLs, source and errors. Only project these three fields.
export function samplesOf(steps: readonly Step[] | undefined): Sample[] {
  return checks.map((check, index) => {
    const point = steps?.[index];
    if (
      !point ||
      point.name !== check ||
      (point.status !== "succeeded" &&
        point.status !== "failed" &&
        point.status !== "skipped") ||
      !Number.isFinite(point.duration)
    ) {
      throw new Error("Incomplete journey");
    }
    return {
      check,
      status: point.status,
      ms: Math.round(point.duration * 1000),
    };
  });
}

export function summary(samples: Sample[], cleanup: boolean) {
  const lines = samples.map(
    ({ check, status, ms }) =>
      `- ${check} — ${status}${status === "skipped" ? "" : ` (${ms} ms)`}`,
  );
  if (!cleanup) lines.push("- Sign-out could not be confirmed");
  return ["## Solace web checks", "", ...lines, ""].join("\n");
}

export async function publish(samples: Sample[], token: string, send = fetch) {
  async function push(
    check: Check | "heartbeat",
    success: boolean,
    ms: number,
  ) {
    const response = await send(
      `https://status.solace.onl/api/v1/endpoints/web_${check}/external?success=${success}&duration=${ms}ms`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (response.status !== 200) throw new Error("Gatus rejected result");
  }

  for (const { check, status, ms } of samples) {
    if (status !== "skipped") await push(check, status === "succeeded", ms);
  }
  // An application failure is a valid observation. A partial upload must not renew the heartbeat.
  await push("heartbeat", true, 0);
}
