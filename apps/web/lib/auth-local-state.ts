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
import { clearLocalMailSettings } from "@/lib/mail/mail-settings-storage";
import { clearMailLinkHandoff } from "@/lib/mail/mail-link-handoff";
import { clearMailTrustAnchors } from "@/lib/mail/mail-trust-anchor-storage";
import { cancelMailTrustReview } from "@/lib/mail/mail-trust-lifecycle";
import { MAIL_VAULT_DATABASE_NAME } from "@/lib/mail/vault-storage";
import { suspendPrivateSearch } from "@/lib/search/private-index-lifecycle";
import { clearLocalSearchIndexDatabase } from "@/lib/search/local-index-store";

const log = createLogger("auth-local-state");

export type AuthRecoveryReason = "session-mismatch" | "login-page-reconcile";

function deleteDatabase(name: string): Promise<void> {
  if (typeof indexedDB === "undefined") {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

/** Remove client artifacts that must never survive sign-out or an unauthenticated visit. */
export function clearSolaceClientAuthArtifacts(): void {
  cancelMailTrustReview();
  suspendPrivateSearch();
  clearMailSendAttempts();
  clearAuthPasswords();
  setNewAccount(null);
  resetE2eeBootstrap();
  clearLocalMailSettings();
  clearMailLinkHandoff();
  // The device key, the mail vault key and the search index would otherwise stay on disk after sign-out.
  void Promise.all([
    deleteRecoverableE2eeDevices(),
    deleteDatabase(MAIL_VAULT_DATABASE_NAME),
    clearLocalSearchIndexDatabase(),
    clearMailTrustAnchors(),
  ]).catch((error: unknown) => {
    log.warn("Local key stores could not be deleted", { error });
  });
}

/** Drop encryption artifacts left when the session is gone but a prior device's key material remains. */
export function clearOrphanedClientAuthArtifacts(): void {
  cancelMailTrustReview();
  void clearMailTrustAnchors().catch(() => log.warn("Local key history cleanup will retry"));
  clearMailSendAttempts();
  clearLegacyRememberedPassword();
  clearLocalMailSettings();
  clearMailLinkHandoff();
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

  clearSolaceClientAuthArtifacts();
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

/** Server-side session check; failures never sign out because a network error is not proof the session is invalid. */
export async function reconcileAuthSession(input: {
  hasClientSession: boolean;
  reason?: AuthRecoveryReason;
}): Promise<AuthSessionReconciliation> {
  if (!input.hasClientSession) {
    clearOrphanedClientAuthArtifacts();
    return { status: "unauthenticated" };
  }

  try {
    const result = await authClient.getSession({
      query: { disableCookieCache: true },
    });

    if (result?.data?.user) {
      return { status: "authenticated" };
    }

    if (result?.error) {
      log.warn("Session validation failed during reconciliation", {
        reason: input.reason ?? "session-mismatch",
      });
      return { status: "unavailable" };
    }

    log.info("Discarding stale client auth artifacts", {
      reason: input.reason ?? "session-mismatch",
    });
    clearSolaceClientAuthArtifacts();
    return { status: "recovered" };
  } catch {
    log.warn("Session validation was unavailable during reconciliation", {
      reason: input.reason ?? "session-mismatch",
    });
    return { status: "unavailable" };
  }
}
