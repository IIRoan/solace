import { expect, it } from "@jest/globals";
import * as fc from "fast-check";
import {
  activateSessionData,
  captureSessionDataScope,
  closeSessionData,
  isSessionDataScopeCurrent,
} from "@workspace/native-core/lib/session-data-lifecycle";

it("invalidates pending work immediately and keeps it invalid after signing back in", async () => {
  await fc.assert(
    fc.asyncProperty(fc.string({ minLength: 1 }), async (accountId) => {
      activateSessionData(accountId);
      const original = captureSessionDataScope(accountId);
      expect(isSessionDataScopeCurrent(original)).toBe(true);
      const closing = closeSessionData();
      expect(captureSessionDataScope()).toBeNull();
      expect(isSessionDataScopeCurrent(original)).toBe(false);
      await closing;
      activateSessionData(accountId);
      expect(isSessionDataScopeCurrent(original)).toBe(false);
      expect(isSessionDataScopeCurrent(captureSessionDataScope(accountId))).toBe(true);
      await closeSessionData();
    }),
  );
});
