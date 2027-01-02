import { clearMailSendAttempts } from "@workspace/calendar-core";
import { createLogger } from "@workspace/logger";
import { authClient, signOut } from "@/lib/auth-client";
import type { E2eeLock } from "@workspace/e2ee";
import {
  clearAuthPasswords,
  clearLegacyRememberedPassword,
} from "@/lib/e2ee-password-cache";
import { resetE2eeBootstrap } from "@/lib/e2ee-bootstrap";
import {
  beginAuthNavigation,
  buildE2eeLockLoginHref,
} from "@/lib/auth-navigation";
import { calendarApiService } from "@/lib/calendar-api-service";
import {
  deleteRecoverableE2eeDevices,
  listRecoverableE2eeDevices,
} from "@/lib/e2ee-storage";
import { setNewAccount } from "@/lib/new-account";
import { setSignedInHint } from "@/lib/signed-in-hint";
import { SEALED_LISTS_DATABASE_NAME } from "@/lib/lists-sealed-store";
import { clearLocalMailSettings } from "@/lib/mail/mail-settings-storage";
import { clearMailLinkHandoff } from "@/lib/mail/mail-link-handoff";
import { clearMailTrustAnchors } from "@/lib/mail/mail-trust-anchor-storage";
import { cancelMailTrustReview } from "@/lib/mail/mail-trust-lifecycle";
import { clearQuickReplyDrafts } from "@/lib/mail/quick-reply-drafts";
import { OUTGOING_DATABASE } from "@/lib/mail/web-outgoing-store";
import { MAIL_VAULT_DATABASE_NAME } from "@/lib/mail/vault-storage";
import { suspendPrivateSearch } from "@/lib/search/private-index-lifecycle";
import { clearLocalSearchIndexDatabase } from "@/lib/search/local-index-store";

const log = createLogger("auth-local-state");
const LOCAL_WIPE_LIMIT_MS = 3_000;

let sessionCheckEpoch = 0;
let localWipe: Promise<void> = Promise.resolve();

export type AuthRecoveryReason = "session-mismatch" | "login-page-reconcile";

function deleteDatabase(name: string): Promise<void> {
  if (typeof indexedDB === "undefined") {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    // Still pending, not failed: it succeeds once the other tab closes its connection.
    request.onblocked = () => log.warn("Another tab delays a local key store deletion");
  });
}

/** Never rejects and never waits longer than the limit, so another tab holding a store open cannot trap a sign-out. */
async function settleWithinLimit(deletions: Promise<void>[]): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.allSettled(deletions).then((results) => {
      for (const result of results) {
        if (result.status === "rejected")
          log.warn("A local key store could not be deleted", { error: result.reason });
      }
    }),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, LOCAL_WIPE_LIMIT_MS);
    }),
  ]);
  clearTimeout(timer);
}

/** Removes client artifacts that must never survive sign-out or an ended session; `deviceIds` limits which device keys go. */
export function clearSolaceClientAuthArtifacts(deviceIds?: string[]): Promise<void> {
  cancelMailTrustReview();
  suspendPrivateSearch();
  clearMailSendAttempts();
  clearAuthPasswords();
  setSignedInHint(false);
  setNewAccount(null);
  resetE2eeBootstrap();
  clearLocalMailSettings();
  clearMailLinkHandoff();
  clearQuickReplyDrafts();
  // The device key, the mail vault key, the outgoing copies, the sealed Lists ideas and the search index would otherwise stay on disk after sign-out.
  localWipe = settleWithinLimit([
    deleteRecoverableE2eeDevices(deviceIds),
    deleteDatabase(MAIL_VAULT_DATABASE_NAME),
    deleteDatabase(OUTGOING_DATABASE),
    deleteDatabase(SEALED_LISTS_DATABASE_NAME),
    clearLocalSearchIndexDatabase(),
    clearMailTrustAnchors(),
  ]);
  return localWipe;
}

/** A sign-in awaits this before it holds a password: an unanswered session check may no longer wipe, and a running wipe ends first. */
export function settleLocalWipe(): Promise<void> {
  sessionCheckEpoch += 1;
  return localWipe;
}

/** Drops what a previous account left before a sign-in; the keys stay, since only the server can say its session ended. */
export function clearOrphanedClientAuthArtifacts(): void {
  cancelMailTrustReview();
  void clearMailTrustAnchors().catch(() => log.warn("Local key history cleanup will retry"));
  clearMailSendAttempts();
  clearLegacyRememberedPassword();
  clearLocalMailSettings();
  clearMailLinkHandoff();
  clearQuickReplyDrafts();
}

/** Best-effort server sign-out plus a full local auth artifact wipe. */
export async function signOutAndClearLocalState(): Promise<void> {
  cancelMailTrustReview();
  suspendPrivateSearch();
  clearMailSendAttempts();
  // A device row is useless once its key is gone, and deleting it needs the session that sign-out ends.
  await listRecoverableE2eeDevices()
    .then((records) =>
      Promise.all(
        records.map((record) =>
          calendarApiService.deleteE2eeDevice(record.deviceId),
        ),
      ),
    )
    .catch((error: unknown) => {
      log.warn("Encryption device rows could not be deleted", { error });
    });

  try {
    await signOut();
  } catch (error) {
    log.warn("Server sign-out failed while clearing local auth state", {
      error,
    });
  }

  await clearSolaceClientAuthArtifacts();
}

/** Signed in means unlocked: a session that cannot open the account key ends, and the login page says why. */
export function endLockedSession(reason: E2eeLock): void {
  const finishNavigation = beginAuthNavigation(buildE2eeLockLoginHref(reason));
  if (!finishNavigation) return;
  void signOutAndClearLocalState()
    .then(finishNavigation)
    .catch(finishNavigation);
}

export type AuthSessionReconciliation =
  | { status: "authenticated" }
  | { status: "unauthenticated" }
  | { status: "recovered" }
  | { status: "unavailable" };

/** Only the server's answer that no session exists wipes: the client also reports none after a network failure. */
export async function reconcileAuthSession(input: {
  hasClientSession: boolean;
  reason?: AuthRecoveryReason;
}): Promise<AuthSessionReconciliation> {
  const epoch = sessionCheckEpoch;
  const reason = input.reason ?? "session-mismatch";
  try {
    // Listed before the check, so the device another tab signs in with meanwhile stays.
    const devices = await listRecoverableE2eeDevices().catch(() => []);
    const result = await authClient.getSession({
      query: { disableCookieCache: true },
    });

    if (result?.data?.user) {
      return { status: "authenticated" };
    }

    if (result?.error || result?.data !== null) {
      log.warn("Session validation failed during reconciliation", { reason });
      return { status: "unavailable" };
    }

    if (epoch !== sessionCheckEpoch) {
      return { status: "unavailable" };
    }

    log.info("Discarding stale client auth artifacts", { reason });
    await clearSolaceClientAuthArtifacts(
      devices.map((record) => record.deviceId),
    );
    return { status: input.hasClientSession ? "recovered" : "unauthenticated" };
  } catch {
    log.warn("Session validation was unavailable during reconciliation", {
      reason,
    });
    return { status: "unavailable" };
  }
}
