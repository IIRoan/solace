import { MAIL_LAYOUT } from "@workspace/native-core/components/mail/mail-ui";

/** The links in the sender's lines (recipients, trackers, Unsubscribe): 44pt tall to the touch, never overlapping a neighbour. */
export const READER_LINK_HEIGHT = 24;
export const READER_LINK_GAP = 14;
export const READER_LINK_HIT_SLOP = {
  top: (MAIL_LAYOUT.hitSize - READER_LINK_HEIGHT) / 2,
  bottom: (MAIL_LAYOUT.hitSize - READER_LINK_HEIGHT) / 2,
  left: 6,
  right: 6,
};
