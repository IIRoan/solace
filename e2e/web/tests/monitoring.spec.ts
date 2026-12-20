import { execFileSync } from "node:child_process";
import path from "node:path";
import { test } from "@playwright/test";

test("the production journey can read the disposable event and encrypted mail", () => {
  test.setTimeout(180_000);
  execFileSync(
    process.execPath,
    ["--experimental-strip-types", "rehearsal.ts"],
    {
      cwd: path.resolve(__dirname, "../../monitoring"),
      stdio: "inherit",
      timeout: 150_000,
    },
  );
});
