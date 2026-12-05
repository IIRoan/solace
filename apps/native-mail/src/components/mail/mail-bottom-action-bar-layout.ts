import { MAIL_LAYOUT } from "@workspace/native-core/components/mail/mail-ui";

/** Toast lift that clears the raised list bar, on top of the bottom safe area. */
export const MAIL_LIST_BAR_TOAST_OFFSET =
  MAIL_LAYOUT.bottomBarPaddingTop + MAIL_LAYOUT.bottomBarHeight;

export const MAIL_READER_BAR_PADDING = 12;
export const MAIL_READER_REPLY_HEIGHT = 50;

/** Toast lift that clears the reader bar, on top of the bottom safe area. */
export const MAIL_READER_BAR_TOAST_OFFSET =
  MAIL_READER_BAR_PADDING + MAIL_READER_REPLY_HEIGHT;

export function mailBarBottomPadding(bottomInset: number): number {
  return Math.max(bottomInset, MAIL_LAYOUT.bottomBarMargin);
}

/** Total height of the list dock: canvas gap, raised bar and bottom safe area. */
export function mailBottomBarTotalHeight(bottomInset: number): number {
  return MAIL_LIST_BAR_TOAST_OFFSET + mailBarBottomPadding(bottomInset);
}
