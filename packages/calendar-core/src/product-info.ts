import * as z from "./zod";
import product from "./product-info.json";

import { PRODUCT_ROUTES } from "./product-routes";

export { PRODUCT_ROUTES };

export const PRODUCT_ISSUES_URL = product.issuesUrl;

export const PRODUCT_SOURCE_URL = product.sourceUrl;

/** AGPL-3.0 asks that users of the running service can find its source. */
export const PRODUCT_LICENSE_NOTICE =
  "Solace is free software: you can use, study, share and change it under the GNU Affero General Public License, version 3. Its source code is public.";

export const MAP_ICON_NOTICE =
  "The Apple Maps and Google Maps icons in Lists come from Wikimedia Commons. The trademarks belong to Apple and Google respectively.";

/** The Lottie Simple License asks that a changed copy stays under it. */
export const LIST_CAT_NOTICE =
  "The cat in Lists is “Bad cat” by Mari-Marina (lottiefiles.com/free-animation/bad-cat-C7sQpEcPxJ), taken apart to move in pieces and given a new arm and paw. The animation and this copy are under the Lottie Simple License (lottiefiles.com/page/license), not Solace's own.";

/** Without a recovery kit, support is the only way back into an account. */
export const FORGOT_PASSWORD_NOTICE = `No recovery kit? Email ${product.supportEmail} from a different email address and include your Solace address.`;

/** Shown while a new recovery key is on screen, because it cannot be shown again. */
export const RECOVERY_KEY_ONCE_NOTICE =
  "This is the only time the key is shown, so save it before you continue.";

/** Shown beside a new recovery key, which the server cannot replace or read back. */
export const RECOVERY_KIT_NOTICE =
  "Keep this key somewhere safe. Anyone with it and your email can reset your password.";

export const RECOVERY_KIT_RENEWAL_NOTICE =
  "Your previous recovery kit no longer works. Create a new kit and save it somewhere safe.";

/** Where recovery kits are: native and web give that settings page different names. */
const KIT_PAGE = "Settings, under Security.";
const KIT_PAGE_WEB = "Settings, under Privacy and security.";

const FIRST_RUN =
  "Solace can't unlock your encrypted data if you forget your password. A recovery kit can. You can also create one later in";
/** Shown once after sign-up, before the kit can be created. */
export const RECOVERY_KIT_FIRST_RUN_NOTICE = `${FIRST_RUN} ${KIT_PAGE}`;
export const RECOVERY_KIT_FIRST_RUN_NOTICE_WEB = `${FIRST_RUN} ${KIT_PAGE_WEB}`;

const KIT_USED = "Your recovery kit was used up. Create a new one in";
/** After a recovery the used kit is gone, so the next sign-in asks for a new one. */
export const RECOVERY_KIT_USED_NOTICE = `${KIT_USED} ${KIT_PAGE}`;
export const RECOVERY_KIT_USED_NOTICE_WEB = `${KIT_USED} ${KIT_PAGE_WEB}`;

export const SIGN_OUT_ELSEWHERE_LABEL = "Sign out everywhere else";

/** Names the second app, whose own session ends too, and what a device keeps until it hears of it. */
export const SIGN_OUT_ELSEWHERE_NOTICE =
  "Every other browser and Solace app has to sign in again, including the other Solace app on your phone. A device that is offline keeps its copy of your data until it opens Solace online. If someone may know your password, change it instead, which also signs out everywhere else.";

export const SIGNED_OUT_ELSEWHERE_NOTICE = "You're signed out everywhere else.";

/** What deleting an account removes, beside the password both apps ask for first. */
export const DELETE_ACCOUNT_NOTICE =
  "This permanently deletes your account, your mailbox and all its mail, your calendars, events, passkeys and settings. It can't be undone. Enter your password to confirm.";

/** Shown once the account is gone, where the person lands signed out. */
export const ACCOUNT_DELETED_NOTICE = "Your account is deleted.";

/** Names no way to do it alone, because keychain items outlive the app. */
export const ACCOUNT_DELETED_LEFTOVERS_NOTICE = `${ACCOUNT_DELETED_NOTICE} Some data may still be on this device. Email ${product.supportEmail} for help removing it.`;

/** A deletion also ends the session, so its lost answer and an expired session look the same to the app. */
export const DELETION_UNCONFIRMED_NOTICE =
  "Your session ended before Solace could confirm the deletion. Sign in to check.";

/** A session that cannot open the account key ends; signing in with the password opens it again. */
export const SIGN_IN_TO_UNLOCK_NOTICE =
  "Sign in again to open your encrypted data on this device.";

/** A device still signed in elsewhere repairs the envelope by changing the password, which rewraps it in the same step. */
export const UNLOCK_FAILED_NOTICE = `This device could not open your encrypted data with your password. If Solace is still open on another device, change your password there, then sign in here with the new one. Otherwise email ${product.supportEmail} from a different email address.`;

/** Shown when this device's keys are missing from the account backup, or the only backup is a recovery kit; nothing was replaced. */
export const KEY_RECOVERY_NOTICE = `Your encryption keys could not be restored on this device, so nothing was replaced. If you saved a recovery kit, use it to reset your password. Keep any device that still holds your keys, and contact ${product.supportEmail} before clearing app data or reinstalling.`;

const supportEmailSchema = z.string().trim().pipe(z.email());

export function supportContactUrl(
  value: unknown = product.supportEmail,
): string | null {
  const email = supportEmailSchema.safeParse(value);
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
