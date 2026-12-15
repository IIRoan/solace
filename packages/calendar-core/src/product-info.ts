import * as z from "./zod";
import product from "./product-info.json";

import { PRODUCT_ROUTES } from "./product-routes";

export { PRODUCT_ROUTES };

export const PRODUCT_ISSUES_URL = product.issuesUrl;

export const PRODUCT_SOURCE_URL = product.sourceUrl;

/** AGPL-3.0 asks that users of the running service can find its source. */
export const PRODUCT_LICENSE_NOTICE =
  "Solace is free software: you can use, study, share and change it under the GNU Affero General Public License, version 3. Its source code is public.";

/** Without a recovery kit, support is the only way back into an account. */
export const FORGOT_PASSWORD_NOTICE = `No recovery kit? Email ${product.supportEmail} from a different email address and include your Solace address.`;

/** Shown beside a new recovery key, which the server cannot replace or read back. */
export const RECOVERY_KIT_NOTICE =
  "Keep this key somewhere safe. Anyone with it and your email can reset your password.";

export const RECOVERY_KIT_RENEWAL_NOTICE =
  "Your encryption keys were upgraded. Create a new recovery kit; the previous kit no longer works.";

/** After a recovery the used kit is gone, so the next sign-in asks for a new one. */
export const RECOVERY_KIT_USED_NOTICE =
  "Your recovery kit was used up. Create a new one in Settings, under Security.";

/** A session that cannot open the account key ends; signing in with the password opens it again. */
export const SIGN_IN_TO_UNLOCK_NOTICE =
  "Sign in again to open your encrypted data on this device.";

/** Only the sign-in password can move an account onto its current encryption keys, so a session still on older keys signs in again. */
export const ENCRYPTION_UPGRADE_NOTICE =
  "Sign in again to finish upgrading your encryption.";

/** Shown while a fresh sign-in waits for the account and mail keys to reach their current versions. */
export const ENCRYPTION_UPGRADE_PHASE = "Upgrading your encryption…";

/** A device still signed in elsewhere repairs the envelope by changing the password, which rewraps it in the same step. */
export const UNLOCK_FAILED_NOTICE = `This device could not open your encrypted data with your password. If Solace is still open on another device, change your password there, then sign in here with the new one. Otherwise email ${product.supportEmail} from a different email address.`;

/** Shown when this device's keys are missing from the account backup, or the only backup is a recovery kit; nothing was replaced. */
export const KEY_RECOVERY_NOTICE = `Your encryption keys could not be restored on this device, so nothing was replaced. If you saved a recovery kit, use it to reset your password. Keep any device that still holds your keys, and contact ${product.supportEmail} before clearing app data or reinstalling.`;

export function supportContactUrl(
  value: unknown = product.supportEmail,
): string | null {
  const email = z.string().trim().pipe(z.email()).safeParse(value);
  return email.success ? `mailto:${email.data}` : null;
}

export function productLinks(appUrl: string | null) {
  let origin: string | null = null;
  if (appUrl) {
    try {
      const url = new URL(appUrl);
      if (
        (url.protocol === "https:" || url.protocol === "http:") &&
        !url.username &&
        !url.password
      ) {
        origin = url.origin;
      }
    } catch {
      origin = null;
    }
  }
  return {
    privacy: origin ? `${origin}${PRODUCT_ROUTES.privacy}` : null,
    support: origin ? `${origin}${PRODUCT_ROUTES.support}` : null,
    contact: supportContactUrl(),
  };
}
