import { MAIL_LAYOUT } from "@workspace/native-core/components/mail/mail-ui";

/** Toast lift that clears the raised list or reader bar, on top of the bottom safe area. */
export const MAIL_BAR_TOAST_OFFSET =
  MAIL_LAYOUT.bottomBarPaddingTop + MAIL_LAYOUT.bottomBarHeight;

export function mailBarBottomPadding(bottomInset: number): number {
  return Math.max(bottomInset, MAIL_LAYOUT.bottomBarMargin);
}

/** Total height of the list dock: canvas gap, raised bar and bottom safe area. */
export function mailBottomBarTotalHeight(bottomInset: number): number {
  return MAIL_BAR_TOAST_OFFSET + mailBarBottomPadding(bottomInset);
}
