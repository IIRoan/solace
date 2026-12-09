import { StyleSheet } from "react-native";
import { senderLogoDomainFor } from "@workspace/calendar-core";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { ThemeTokens } from "@workspace/design-tokens";
import {
  BottomSheet,
  BottomSheetHeader,
  BottomSheetScrollView,
  BottomSheetTitle,
} from "@workspace/native-core/components/BottomSheet";
import { IdentityAvatar } from "@workspace/native-core/components/IdentityAvatar";
import { SheetGroup, SheetItem } from "@workspace/native-core/components/sheet/SheetSections";
import { useUserTimeFormat } from "@workspace/native-core/hooks/use-user-time-format";
import { useUserTimezone } from "@workspace/native-core/hooks/use-user-timezone";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { formatAddress, formatMessageDate } from "../../lib/mail/mail-helpers";
import { listPreviewSnippet } from "../../lib/mail/mail-preview";
import type { JmapEmailMessage } from "../../lib/mail/types";

const SNAP_POINTS = [0.6, 0.92];
const AVATAR_SIZE = 32;

type MailConversationSheetProps = {
  visible: boolean;
  onDismiss: () => void;
  /** Oldest first, as the conversation happened. */
  messages: JmapEmailMessage[];
  activeMessageId: string;
  accountEmail?: string | null;
  previews?: Record<string, string>;
  onSelectMessage: (messageId: string) => void;
};

/** Every message of the open conversation; picking one opens it as its own page. */
export function MailConversationSheet({
  visible,
  onDismiss,
  messages,
  activeMessageId,
  accountEmail,
  previews,
  onSelectMessage,
}: MailConversationSheetProps) {
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();
  const styles = createStyles(theme);
  const timezone = useUserTimezone();
  const timeFormat = useUserTimeFormat();
  const account = accountEmail?.toLowerCase();

  return (
    <BottomSheet visible={visible} onDismiss={onDismiss} snapPoints={SNAP_POINTS}>
      <BottomSheetHeader>
        <BottomSheetTitle>{`${messages.length} messages`}</BottomSheetTitle>
      </BottomSheetHeader>
      <BottomSheetScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + theme.spacing["6"] }]}>
        <SheetGroup plain>
          {messages.map((message, index) => {
            const sender = message.from?.[0];
            const isSelf = Boolean(account && sender?.email?.toLowerCase() === account);
            const name = isSelf ? "You" : formatAddress(message.from);
            const isUnread = message.keywords?.["$seen"] !== true && !isSelf;
            const isOpen = message.id === activeMessageId;
            return (
              <SheetItem
                key={message.id}
                testID={`mail-thread-message-${index}`}
                label={name}
                detail={(previews?.[message.id] ?? listPreviewSnippet(message)) || "(No body)"}
                value={formatMessageDate(message.receivedAt, { timeFormat, timezone })}
                leading={
                  <IdentityAvatar
                    email={sender?.email}
                    name={sender?.name}
                    logoDomain={senderLogoDomainFor(sender?.email, message)}
                    size={AVATAR_SIZE}
                  />
                }
                checked={isOpen}
                accessibilityLabel={`Open message from ${name}${isUnread ? ", unread" : ""}`}
                accessibilityState={{ selected: isOpen }}
                onPress={() => {
                  onDismiss();
                  if (!isOpen) onSelectMessage(message.id);
                }}
              />
            );
          })}
        </SheetGroup>
      </BottomSheetScrollView>
    </BottomSheet>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    content: {
      paddingHorizontal: theme.spacing["4"],
      paddingTop: theme.spacing["2"],
    },
  });
}
