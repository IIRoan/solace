import { APP_URL, readFixture } from "../web/support/fixture.ts";
import { probe } from "./journey.ts";
import { summary } from "./results.ts";

const origin = new URL(APP_URL);
if (origin.hostname !== "localhost" || origin.protocol !== "http:")
  throw new Error("Expected loopback");
const result = await probe(origin.origin, readFixture(), {
  query: "Playwright",
  event: "Playwright kept event",
  subject: "Playwright message",
  body: "Playwright body text",
});
process.stdout.write(summary(result.samples, result.cleanup));
if (!result.passed) process.exitCode = 1;
