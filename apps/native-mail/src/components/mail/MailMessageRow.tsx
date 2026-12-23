import { useEffect, useState } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import * as Haptics from "expo-haptics";
import { Feather, FontAwesome } from "@expo/vector-icons";
import { resolveLabelDisplayColor, type ListDensity, type TimeFormat, senderLogoDomainFor } from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import {
  formatAddress,
  formatMessageDate,
  formatThreadSenders,
  isMessageFlagged,
  isMessageRead,
} from "@/lib/mail/mail-helpers";
import {
  ENCRYPTED_MAIL_PREVIEW_PLACEHOLDER,
  listPreviewSnippet,
  messageNeedsDecryptedPreview,
} from "@/lib/mail/mail-preview";
import { getAllMessageLabels } from "@/lib/mail/use-labels";
import { mailRowAccessibilityLabel } from "@/lib/mail/mail-row-label";
import type { MailSwipeSpec } from "@/lib/mail/mail-swipe-actions";
import { memoizeStyles } from "@/lib/memoize-styles";
import type {
  JmapEmailMessage,
  JmapIdentity,
  LabelDef,
} from "@/lib/mail/types";
import {
  MAIL_ICON,
  MAIL_LAYOUT,
  mailSpacing,
  useMailSkin,
  type MailSkin,
} from "@workspace/native-core/components/mail/mail-ui";
import { MAIL_SELECT_CHECK_SPRING } from "./mail-selection-anim-utils";
import { MailIdentityBadge } from "./MailIdentityBadge";
import { IdentityAvatar } from "@workspace/native-core/components/IdentityAvatar";

const EMPTY_LABELS: LabelDef[] = [];
const EMPTY_IDENTITIES: JmapIdentity[] = [];
const NO_SWIPE_ACTIONS: MailSwipeSpec[] = [];
const MAX_VISIBLE_LABELS = 3;
const PREVIEW_LINE_HEIGHT = 20;
const THREAD_TOGGLE_HEIGHT = 22;
const ROW_PADDING_LEFT = 10;
const ROW_PADDING_RIGHT = 12;
const AVATAR_GAP = 14;

type MailRowStyles = ReturnType<typeof createStyles>;

function pulseSelect(entering: boolean) {
  // Haptics are unavailable on some devices; a dropped pulse is harmless.
  void Haptics.impactAsync(
    entering
      ? Haptics.ImpactFeedbackStyle.Medium
      : Haptics.ImpactFeedbackStyle.Light,
  ).catch(() => undefined);
}

interface MailMessageRowProps {
  message: JmapEmailMessage;
  threadMessages?: JmapEmailMessage[];
  threadCount?: number;
  threadUnreadCount?: number;
  hasAttachments?: boolean;
  showRecipient?: boolean;
  labels?: LabelDef[];
  identities?: JmapIdentity[];
  preview?: string;
  selectionActive?: boolean;
  selected?: boolean;
  timeFormat: TimeFormat;
  timezone?: string;
  /** Release time of a pending scheduled send whose sealed copy this row is. */
  scheduledSendAt?: string;
  density?: ListDensity;
  showLabelChips?: boolean;
  threadExpandable?: boolean;
  onPress: (message: JmapEmailMessage) => void;
  onLongPress?: (message: JmapEmailMessage) => void;
  onToggleSelect?: (message: JmapEmailMessage) => void;
  /** What a swipe does, offered to screen readers on the element they focus. */
  swipeActions?: MailSwipeSpec[];
}

function getRowIdentity({
  message,
  threadCount,
  threadUnreadCount,
  threadMessages,
  showRecipient,
}: {
  message: JmapEmailMessage;
  threadCount: number;
  threadUnreadCount: number;
  threadMessages?: JmapEmailMessage[];
  showRecipient: boolean;
}) {
  const read =
    threadCount > 1 ? threadUnreadCount === 0 : isMessageRead(message);
  const threadSenders =
    threadCount > 1 && threadMessages?.length
      ? formatThreadSenders(threadMessages)
      : null;
  const addresses = showRecipient ? message.to : message.from;
  return { read, addresses, name: threadSenders ?? formatAddress(addresses) };
}

function useThreadExpansion({
  threadExpandable,
  threadCount,
  threadMessages,
  message,
}: {
  threadExpandable: boolean;
  threadCount: number;
  threadMessages?: JmapEmailMessage[];
  message: JmapEmailMessage;
}) {
  const [threadExpanded, setThreadExpanded] = useState(false);
  const canExpandThread =
    threadExpandable && threadCount > 1 && (threadMessages?.length ?? 0) > 1;
  const earlierMessages =
    canExpandThread && threadExpanded && threadMessages
      ? threadMessages.filter((entry) => entry.id !== message.id)
      : null;
  const toggleThreadExpanded = () => {
    setThreadExpanded((prev) => !prev);
  };
  return {
    threadExpanded,
    threadToggleLabel: threadExpanded ? "Collapse conversation" : `Show ${threadCount} messages`,
    canExpandThread,
    earlierMessages,
    toggleThreadExpanded,
  };
}

function useMailRowSelection({
  message,
  selected,
  selectionActive,
  onPress,
  onLongPress,
  onToggleSelect,
}: {
  message: JmapEmailMessage;
  selected: boolean;
  selectionActive: boolean;
  onPress: (message: JmapEmailMessage) => void;
  onLongPress?: (message: JmapEmailMessage) => void;
  onToggleSelect?: (message: JmapEmailMessage) => void;
}) {
  const selectedProgress = useSharedValue(selected ? 1 : 0);

  useEffect(() => {
    selectedProgress.value = withSpring(
      selected ? 1 : 0,
      MAIL_SELECT_CHECK_SPRING,
    );
  }, [selected, selectedProgress]);

  const checkFillStyle = useAnimatedStyle(() => ({
    opacity: selectedProgress.value,
  }));

  const applyToggle = () => {
    pulseSelect(!selectionActive || !selected);
    onToggleSelect?.(message);
  };

  const handleRowPress = () => {
    if (selectionActive) {
      applyToggle();
      return;
    }
    onPress(message);
  };

  const handleLongPress =
    onLongPress || onToggleSelect ? applyToggle : undefined;

  return { checkFillStyle, applyToggle, handleRowPress, handleLongPress };
}

export function MailMessageRow({
  message,
  threadMessages,
  threadCount = 1,
  threadUnreadCount = 0,
  hasAttachments = false,
  showRecipient = false,
  labels = EMPTY_LABELS,
  identities = EMPTY_IDENTITIES,
  preview: previewOverride,
  selectionActive = false,
  selected = false,
  timeFormat,
  timezone,
  scheduledSendAt,
  density = "compact",
  showLabelChips = true,
  threadExpandable = false,
  onPress,
  onLongPress,
  onToggleSelect,
  swipeActions = NO_SWIPE_ACTIONS,
}: MailMessageRowProps) {
  const { theme } = useTheme();
  const skin = useMailSkin();
  const styles = getStyles(theme, skin);
  const comfortable = density === "comfortable";

  const { read, addresses, name } = getRowIdentity({
    message,
    threadCount,
    threadUnreadCount,
    threadMessages,
    showRecipient,
  });
  const flagged = isMessageFlagged(message);
  const messageLabels = getAllMessageLabels(message, labels);
  const subject = message.subject?.trim() || "(no subject)";
  const {
    threadExpanded,
    threadToggleLabel,
    canExpandThread,
    earlierMessages,
    toggleThreadExpanded,
  } = useThreadExpansion({
    threadExpandable,
    threadCount,
    threadMessages,
    message,
  });
  const { checkFillStyle, applyToggle, handleRowPress, handleLongPress } =
    useMailRowSelection({
      message,
      selected,
      selectionActive,
      onPress,
      onLongPress,
      onToggleSelect,
    });

  const shownLabels = showLabelChips ? messageLabels : EMPTY_LABELS;
  const dateLabel = scheduledSendAt
    ? `Scheduled · ${formatMessageDate(scheduledSendAt, { timeFormat, timezone })}`
    : formatMessageDate(message.receivedAt, { timeFormat, timezone });
  // The row hides its avatar checkbox and message count from screen readers on iOS, so both are actions too.
  const rowActions = [
    ...swipeActions,
    ...(canExpandThread
      ? [{ name: "conversation", label: threadToggleLabel, run: toggleThreadExpanded }]
      : []),
    ...(onToggleSelect
      ? [{ name: "select", label: selected ? "Deselect" : "Select", run: applyToggle }]
      : []),
  ];

  return (
    <View style={styles.canvas}>
      <View style={[styles.conversation, selected && styles.rowActive]}>
        <Pressable
          onPress={handleRowPress}
          onLongPress={handleLongPress}
          delayLongPress={350}
          style={({ pressed }) => [
            styles.row,
            comfortable && styles.rowComfortable,
            pressed && styles.rowActive,
          ]}
          accessibilityRole={selectionActive ? "checkbox" : "button"}
          accessibilityLabel={mailRowAccessibilityLabel({
            read,
            flagged,
            name,
            subject,
            messageCount: threadCount,
            hasAttachments,
            dateLabel,
            labelNames: shownLabels.map((label) => label.name),
          })}
          accessibilityState={{
            checked: selectionActive ? selected : undefined,
            expanded: canExpandThread ? threadExpanded : undefined,
          }}
          accessibilityActions={rowActions.map(({ name: action, label }) => ({ name: action, label }))}
          onAccessibilityAction={(event) => {
            const action = rowActions.find((entry) => entry.name === event.nativeEvent.actionName);
            // Each action toasts its own failures; the row only needs it started.
            if (action) void Promise.resolve(action.run()).catch(() => undefined);
          }}
        >
          <Pressable
            onPress={applyToggle}
            hitSlop={6}
            style={styles.avatar}
            accessibilityRole="checkbox"
            accessibilityLabel={
              selected ? "Deselect conversation" : "Select conversation"
            }
            accessibilityState={{ checked: selected }}
          >
            <IdentityAvatar
              email={addresses?.[0]?.email}
              name={addresses?.[0]?.name}
              logoDomain={senderLogoDomainFor(addresses?.[0]?.email, message)}
              size={MAIL_LAYOUT.rowAvatarSize}
            />
            <Animated.View
              style={[styles.checkFill, checkFillStyle]}
              pointerEvents="none"
            >
              <Feather name="check" size={18} color={skin.ctaForeground} />
            </Animated.View>
          </Pressable>

          <View style={styles.content}>
            <MailRowTopLine
              name={name}
              read={read}
              message={message}
              identities={identities}
              threadCount={threadCount}
              threadExpanded={threadExpanded}
              threadToggleLabel={threadToggleLabel}
              canExpandThread={canExpandThread}
              onToggleThreadExpanded={toggleThreadExpanded}
              dateLabel={dateLabel}
              styles={styles}
            />

            <View style={styles.subjectLine}>
              <Text
                style={[styles.subject, !read && styles.subjectUnread]}
                numberOfLines={1}
              >
                {subject}
              </Text>
              <MailRowMeta
                flagged={flagged}
                hasAttachments={hasAttachments}
                labels={shownLabels}
                styles={styles}
              />
            </View>

            {comfortable ? (
              <MailRowPreview
                message={message}
                override={previewOverride}
                styles={styles}
              />
            ) : null}
          </View>
        </Pressable>
        {/* Beside the row, not inside it: iOS hides everything within a focusable row from VoiceOver. */}
        {earlierMessages ? (
          <MailRowThreadList
            messages={earlierMessages}
            showRecipient={showRecipient}
            selectionActive={selectionActive}
            timeFormat={timeFormat}
            timezone={timezone}
            onPress={onPress}
            styles={styles}
          />
        ) : null}
      </View>
    </View>
  );
}

function MailRowTopLine({
  name,
  read,
  message,
  identities,
  threadCount,
  threadExpanded,
  threadToggleLabel,
  canExpandThread,
  onToggleThreadExpanded,
  dateLabel,
  styles,
}: {
  name: string;
  read: boolean;
  message: JmapEmailMessage;
  identities: JmapIdentity[];
  threadCount: number;
  threadExpanded: boolean;
  threadToggleLabel: string;
  canExpandThread: boolean;
  onToggleThreadExpanded: () => void;
  dateLabel: string;
  styles: MailRowStyles;
}) {
  const skin = useMailSkin();
  return (
    <View style={styles.topLine}>
      <View style={styles.senderLine}>
        <Text
          style={[styles.sender, !read && styles.senderUnread]}
          numberOfLines={1}
        >
          {name}
        </Text>
        {canExpandThread ? (
          <Pressable
            onPress={onToggleThreadExpanded}
            hitSlop={(MAIL_LAYOUT.hitSize - THREAD_TOGGLE_HEIGHT) / 2}
            style={({ pressed }) => [
              styles.threadToggle,
              pressed && styles.threadTogglePressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel={threadToggleLabel}
            accessibilityState={{ expanded: threadExpanded }}
          >
            <Text style={styles.threadCount}>{threadCount}</Text>
            <Feather
              name={threadExpanded ? "chevron-up" : "chevron-down"}
              size={MAIL_ICON.rowMeta}
              color={skin.textTertiary}
            />
          </Pressable>
        ) : threadCount > 1 ? (
          <Text style={styles.threadCount}>{threadCount}</Text>
        ) : null}
        <MailIdentityBadge message={message} identities={identities} compact />
      </View>
      <Text style={[styles.date, !read && styles.dateUnread]}>{dateLabel}</Text>
    </View>
  );
}

function MailRowMeta({
  flagged,
  hasAttachments,
  labels,
  styles,
}: {
  flagged: boolean;
  hasAttachments: boolean;
  labels: LabelDef[];
  styles: MailRowStyles;
}) {
  const { theme } = useTheme();
  const skin = useMailSkin();
  const visibleLabels = labels.slice(0, MAX_VISIBLE_LABELS);
  const extraLabelCount = labels.length - visibleLabels.length;
  if (!flagged && !hasAttachments && visibleLabels.length === 0) return null;
  return (
    <View style={styles.meta}>
      {flagged ? (
        <FontAwesome
          name="star"
          size={MAIL_ICON.rowMeta}
          color={skin.accent}
          accessibilityLabel="Starred"
        />
      ) : null}
      {visibleLabels.map((label) => (
        <View
          key={label.id}
          style={[
            styles.labelDot,
            {
              backgroundColor: resolveLabelDisplayColor(
                label.color,
                theme.colors.mutedForeground,
              ),
            },
          ]}
        />
      ))}
      {extraLabelCount > 0 ? (
        <Text style={styles.labelOverflow}>+{extraLabelCount}</Text>
      ) : null}
      {hasAttachments ? (
        <Feather
          name="paperclip"
          size={MAIL_ICON.rowMeta + 1}
          color={skin.textTertiary}
          accessibilityLabel="Has attachments"
        />
      ) : null}
    </View>
  );
}

function MailRowPreview({
  message,
  override,
  styles,
}: {
  message: JmapEmailMessage;
  override?: string;
  styles: MailRowStyles;
}) {
  const raw = override?.trim() || listPreviewSnippet(message);
  const preview = raw === ENCRYPTED_MAIL_PREVIEW_PLACEHOLDER ? "" : raw;
  if (preview) {
    return (
      <Text style={styles.preview} numberOfLines={2}>
        {preview}
      </Text>
    );
  }
  // Hold the preview line while it decrypts so the row does not grow under the user's scroll.
  if (!messageNeedsDecryptedPreview(message)) return null;
  return (
    <View
      style={styles.previewPlaceholder}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    />
  );
}

function MailRowThreadList({
  messages,
  showRecipient,
  selectionActive,
  timeFormat,
  timezone,
  onPress,
  styles,
}: {
  messages: JmapEmailMessage[];
  showRecipient: boolean;
  selectionActive: boolean;
  timeFormat: TimeFormat;
  timezone?: string;
  onPress: (message: JmapEmailMessage) => void;
  styles: MailRowStyles;
}) {
  return (
    <View style={styles.threadList}>
      {messages.map((entry) => {
        const entryRead = isMessageRead(entry);
        const entryName = formatAddress(showRecipient ? entry.to : entry.from);
        const entryDate = formatMessageDate(entry.receivedAt, { timeFormat, timezone });
        return (
          <Pressable
            key={entry.id}
            onPress={() => onPress(entry)}
            disabled={selectionActive}
            style={({ pressed }) => [
              styles.threadItem,
              pressed && styles.threadItemPressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel={`${entryRead ? "" : "Unread, "}${entryName}, ${entryDate}`}
          >
            {!entryRead ? <View style={styles.unreadDot} /> : null}
            <Text
              style={[
                styles.threadItemSender,
                !entryRead && styles.threadItemSenderUnread,
              ]}
              numberOfLines={1}
            >
              {entryName}
            </Text>
            <Text style={styles.date}>{entryDate}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const getStyles = memoizeStyles(createStyles);

function createStyles(theme: ThemeTokens, skin: MailSkin) {
  const pad = mailSpacing(theme);

  const view = {
    canvas: {
      paddingHorizontal: MAIL_LAYOUT.rowInset,
      backgroundColor: theme.colors.background,
    },
    row: {
      flexDirection: "row" as const,
      alignItems: "flex-start" as const,
      minHeight: 68,
      paddingLeft: ROW_PADDING_LEFT,
      paddingRight: ROW_PADDING_RIGHT,
      paddingVertical: pad.rowV,
      borderRadius: MAIL_LAYOUT.rowRadius,
    },
    rowComfortable: {
      paddingVertical: pad.rowV + theme.spacing["1"],
    },
    conversation: {
      borderRadius: MAIL_LAYOUT.rowRadius,
    },
    rowActive: {
      backgroundColor: skin.selected,
    },
    threadToggle: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 2,
      minHeight: THREAD_TOGGLE_HEIGHT,
      paddingHorizontal: pad.tight,
      borderRadius: theme.borderRadius.sm,
    },
    threadTogglePressed: {
      backgroundColor: skin.pressed,
    },
    threadList: {
      marginBottom: pad.tight,
      marginLeft: ROW_PADDING_LEFT + MAIL_LAYOUT.rowAvatarSize + AVATAR_GAP - pad.rowGap,
      marginRight: ROW_PADDING_RIGHT,
    },
    threadItem: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: pad.tight + 2,
      minHeight: MAIL_LAYOUT.hitSize,
      paddingHorizontal: pad.rowGap,
      marginRight: -pad.rowGap,
      borderRadius: theme.borderRadius.xl,
    },
    threadItemPressed: {
      backgroundColor: skin.pressed,
    },
    avatar: {
      width: MAIL_LAYOUT.rowAvatarSize,
      height: MAIL_LAYOUT.rowAvatarSize,
      marginRight: AVATAR_GAP,
      borderRadius: theme.borderRadius.xl,
      overflow: "hidden" as const,
    },
    unreadDot: {
      width: MAIL_LAYOUT.unreadDotSize,
      height: MAIL_LAYOUT.unreadDotSize,
      borderRadius: theme.borderRadius.full,
      backgroundColor: skin.unreadDot,
    },
    checkFill: {
      ...StyleSheet.absoluteFill,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      backgroundColor: skin.cta,
    },
    content: {
      flex: 1,
      minWidth: 0,
      gap: 1,
    },
    topLine: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      justifyContent: "space-between" as const,
      gap: pad.chipGap,
    },
    senderLine: {
      flex: 1,
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: pad.tight + 2,
      minWidth: 0,
    },
    subjectLine: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: pad.chipGap,
    },
    meta: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: pad.chipGap,
      flexShrink: 0,
    },
    labelDot: {
      width: 8,
      height: 8,
      borderRadius: theme.borderRadius.full,
    },
    previewPlaceholder: {
      height: PREVIEW_LINE_HEIGHT * 2,
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    sender: {
      flexShrink: 1,
      fontSize: 16,
      lineHeight: 22,
      fontWeight: "600" as TextStyle["fontWeight"],
      color: theme.colors.foreground,
    },
    senderUnread: {
      fontWeight: "700" as TextStyle["fontWeight"],
    },
    threadCount: {
      fontSize: 14,
      lineHeight: 20,
      color: skin.textTertiary,
      fontVariant: ["tabular-nums"] as TextStyle["fontVariant"],
    },
    date: {
      fontSize: 14,
      lineHeight: 20,
      color: skin.textTertiary,
      fontVariant: ["tabular-nums"] as TextStyle["fontVariant"],
    },
    dateUnread: {
      fontWeight: "600" as TextStyle["fontWeight"],
      color: skin.accent,
    },
    subject: {
      flex: 1,
      fontSize: 15,
      lineHeight: 21,
      color: skin.textSecondary,
    },
    subjectUnread: {
      fontWeight: "600" as TextStyle["fontWeight"],
      color: theme.colors.foreground,
    },
    threadItemSender: {
      flex: 1,
      fontSize: 14,
      lineHeight: 20,
      color: skin.textSecondary,
    },
    threadItemSenderUnread: {
      fontWeight: "600" as TextStyle["fontWeight"],
      color: theme.colors.foreground,
    },
    preview: {
      fontSize: 14,
      lineHeight: PREVIEW_LINE_HEIGHT,
      color: skin.textTertiary,
    },
    labelOverflow: {
      ...skin.meta,
      fontSize: 12,
      fontVariant: ["tabular-nums"] as TextStyle["fontVariant"],
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
