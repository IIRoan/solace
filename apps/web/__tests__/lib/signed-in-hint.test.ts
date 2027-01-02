/** @jest-environment jsdom */

import { expect, it } from "@jest/globals";
import { setSignedInHint } from "@/lib/signed-in-hint";

it("holds only a flag and goes when the session ends", () => {
  setSignedInHint(true);
  expect(document.cookie).toBe("solace-signed-in=1");
  setSignedInHint(false);
  expect(document.cookie).toBe("");
});
