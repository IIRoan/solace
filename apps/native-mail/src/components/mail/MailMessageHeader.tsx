import {
  StyleSheet,
  Text,
  View,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import {
  enrichSelfMailRecipient,
  summarizeMailRecipients,
  type EmailTrackerSummary,
  type MailSecurityNoticeInput,
  type TimeFormat,
  senderLogoDomainFor,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { formatMessageDate } from "@/lib/mail/mail-helpers";
import type { JmapEmailMessage, JmapIdentity } from "@/lib/mail/types";
import { IdentityAvatar } from "@workspace/native-core/components/IdentityAvatar";
import { MailSignatureBadge } from "./MailSignatureBadge";
import { MailAuthResultsBadge } from "./MailAuthResultsBadge";
import { MailRecipientsButton } from "./MailRecipientsSheet";
import { MailTrackerRow } from "./MailTrackerRow";
import { MailUnsubscribeRow } from "./MailUnsubscribeRow";
import { READER_LINK_GAP } from "./mail-reader-links";
import { RecipientSheet } from "./RecipientSheet";
import {
  useMailSkin,
  type MailSkin,
} from "@workspace/native-core/components/mail/mail-ui";

export type MailMessageHeaderProps = Partial<Pick<MailSecurityNoticeInput, "readState" | "signatureVerificationState" | "senderKeyTrustState">> & {
  message: JmapEmailMessage;
  accountEmail?: string;
  accountName?: string | null;
  identities: JmapIdentity[];
  unsubscribePending: boolean;
  onUnsubscribe: (message: JmapEmailMessage) => void;
  timeFormat: TimeFormat;
  timezone?: string;
  trackers: EmailTrackerSummary;
};

const AVATAR_SIZE = 40;

export function MailMessageHeader({
  message,
  accountEmail,
  accountName,
  identities,
  unsubscribePending,
  onUnsubscribe,
  timeFormat,
  timezone,
  trackers,
  readState,
  signatureVerificationState,
  senderKeyTrustState,
}: MailMessageHeaderProps) {
  const { theme } = useTheme();
  const skin = useMailSkin();
  const styles = createStyles(theme, skin);

  const sender = message.from?.[0]
    ? enrichSelfMailRecipient(message.from[0], { email: accountEmail, name: accountName })
    : null;
  const senderName = sender?.name?.trim() || sender?.email || "Unknown sender";
  const senderAddress = sender?.email && sender.name?.trim() && sender.name.trim() !== sender.email ? sender.email : null;
  const recipients = summarizeMailRecipients(message, {
    email: accountEmail,
    name: accountName,
    identityEmails: identities.map((identity) => identity.email),
  });
  const dateOptions = { timeFormat, timezone };
  const compactDate = formatMessageDate(message.receivedAt, dateOptions);
  const fullDate = formatMessageDate(message.receivedAt, { ...dateOptions, style: "full" });

  return (
    <View style={styles.senderRow}>
      {sender ? (
        <RecipientSheet recipient={sender}>
          <IdentityAvatar
            email={sender.email}
            name={sender.name}
            logoDomain={senderLogoDomainFor(sender.email, message)}
            size={AVATAR_SIZE}
          />
        </RecipientSheet>
      ) : (
        <IdentityAvatar size={AVATAR_SIZE} />
      )}

      <View style={styles.senderColumn}>
        <View style={styles.nameRow}>
          {sender ? (
            <RecipientSheet recipient={sender} style={styles.nameSheet}>
              <Text style={styles.senderName} numberOfLines={1}>
                {senderName}
              </Text>
            </RecipientSheet>
          ) : (
            <Text style={styles.senderName}>Unknown sender</Text>
          )}
          <MailAuthResultsBadge
            message={message}
            security={{ readState, signatureVerificationState, senderKeyTrustState }}
          />
          {compactDate ? (
            <Text style={styles.date} numberOfLines={1} selectable>
              {compactDate}
            </Text>
          ) : null}
        </View>
        <View style={styles.metaLine}>
          {senderAddress ? (
            <Text style={[styles.meta, styles.address]} numberOfLines={1} selectable>
              {senderAddress}
            </Text>
          ) : null}
          <MailRecipientsButton summary={recipients} fullDate={fullDate} />
          <MailSignatureBadge
            readState={readState ?? "pending"}
            signatureVerificationState={signatureVerificationState}
            senderKeyTrustState={senderKeyTrustState}
            message={message}
          />
          <MailTrackerRow trackers={trackers} />
          <MailUnsubscribeRow
            message={message}
            identities={identities}
            pending={unsubscribePending}
            onUnsubscribe={onUnsubscribe}
          />
        </View>
        {recipients.selfTag ? (
          <View style={styles.tagLine} accessible accessibilityLabel={`Sent to your +${recipients.selfTag} address`}>
            <Feather name="tag" size={12} color={theme.colors.primaryBase} />
            <Text style={styles.meta}>to</Text>
            <Text style={styles.tag}>+{recipients.selfTag}</Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

function createStyles(theme: ThemeTokens, skin: MailSkin) {
  const view = {
    senderRow: {
      flexDirection: "row" as const,
      alignItems: "flex-start" as const,
      gap: theme.spacing["3"],
    },
    senderColumn: {
      flex: 1,
      minWidth: 0,
    },
    nameRow: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: theme.spacing["1"],
      minWidth: 0,
    },
    metaLine: {
      flexDirection: "row" as const,
      flexWrap: "wrap" as const,
      alignItems: "center" as const,
      columnGap: READER_LINK_GAP,
      minWidth: 0,
    },
    nameSheet: {
      flexShrink: 1,
      minWidth: 0,
    },
    tagLine: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: theme.spacing["1"],
      marginTop: theme.spacing["1"],
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    senderName: {
      flexShrink: 1,
      fontSize: 16,
      lineHeight: 21,
      fontWeight: "600" as TextStyle["fontWeight"],
      color: theme.colors.foreground,
    },
    date: {
      ...skin.meta,
      flexShrink: 0,
      marginLeft: theme.spacing["1"],
      fontSize: 13.5,
      lineHeight: 19,
      fontVariant: ["tabular-nums"] as TextStyle["fontVariant"],
    },
    meta: {
      ...skin.meta,
      fontSize: 14,
      lineHeight: 19,
      fontVariant: ["tabular-nums"] as TextStyle["fontVariant"],
    },
    address: {
      flexShrink: 1,
    },
    tag: {
      ...skin.meta,
      fontSize: 14,
      lineHeight: 19,
      color: theme.colors.primaryBase,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
