import { appendFileSync } from "node:fs";
import { probe } from "./journey.ts";
import { publish, summary } from "./results.ts";

async function monitor() {
  const {
    MONITOR_EMAIL: email,
    MONITOR_PASSWORD: password,
    GATUS_TOKEN: token,
    GITHUB_STEP_SUMMARY,
  } = process.env;
  if (!email || !password || !token || !GITHUB_STEP_SUMMARY) throw new Error();
  delete process.env.MONITOR_EMAIL;
  delete process.env.MONITOR_PASSWORD;
  delete process.env.GATUS_TOKEN;

  const result = await probe(
    "https://solace.onl",
    { email, password },
    {
      query: "Sundial",
      event: "Sundial event",
      subject: "Sundial message",
      body: "Sundial body check",
    },
  );
  appendFileSync(GITHUB_STEP_SUMMARY, summary(result.samples, result.cleanup));
  await publish(result.samples, token);
  if (!result.passed) process.exitCode = 1;
}

await monitor().catch(() => {
  process.stderr.write(
    "Monitor setup, execution or reporting failed. Check the environment and Gatus.\n",
  );
  process.exitCode = 1;
});
