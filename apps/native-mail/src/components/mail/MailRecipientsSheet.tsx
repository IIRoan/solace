import { useState } from "react";
import {
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import type {
  MailRecipientSummary,
  SummarizedMailRecipient,
} from "@workspace/calendar-core";
import { Feather } from "@expo/vector-icons";
import type { ThemeTokens } from "@workspace/design-tokens";
import { IdentityAvatar } from "@workspace/native-core/components/IdentityAvatar";
import { BottomSheet } from "@workspace/native-core/components/BottomSheet";
import {
  SheetPageStack,
  SheetSubPage,
  useSheetPageStack,
} from "@workspace/native-core/components/sheet/SheetPageStack";
import {
  SheetGroup,
  SheetItem,
  SheetMessage,
  SheetScroll,
  SheetSection,
} from "@workspace/native-core/components/sheet/SheetSections";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useMailSkin, type MailSkin } from "@workspace/native-core/components/mail/mail-ui";
import { READER_LINK_HEIGHT, READER_LINK_HIT_SLOP } from "./mail-reader-links";
import { useRecipientActions } from "./RecipientSheet";

const ROOT_PAGE = "recipients";
const SNAP_POINTS = [0.6, 0.92];
const GROUP_TITLES = { to: "To", cc: "Cc", bcc: "Bcc" } as const;

type MailRecipientsButtonProps = {
  summary: MailRecipientSummary;
  /** The message's full date, shown under the list. */
  fullDate: string;
};

function displayName(recipient: SummarizedMailRecipient): string {
  return recipient.name?.trim() || recipient.email;
}

/** "to you ⌄" under the sender, opening a drawer listing To, Cc and Bcc. */
export function MailRecipientsButton({ summary, fullDate }: MailRecipientsButtonProps) {
  const { theme } = useTheme();
  const skin = useMailSkin();
  const styles = createStyles(theme, skin);
  const [open, setOpen] = useState(false);
  const pageStack = useSheetPageStack(ROOT_PAGE, open);
  const lead = summary.people[0];
  if (!lead) return null;

  const others = summary.people.length - 1;
  const leadName = lead.self ? "you" : displayName(lead);
  const label = others > 0 ? `${leadName} and ${others} ${others === 1 ? "other" : "others"}` : leadName;
  const recipientsById = new Map<string, SummarizedMailRecipient>(
    summary.groups.flatMap((group) => group.recipients.map((recipient, index) => [`${group.kind}:${index}`, recipient] as const)),
  );

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        hitSlop={READER_LINK_HIT_SLOP}
        style={({ pressed }) => [styles.toLine, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel={`Recipients: ${label}`}
      >
        <Text style={styles.toText} numberOfLines={1}>
          to {label}
        </Text>
        <Feather name="chevron-down" size={14} color={skin.textSecondary} />
      </Pressable>

      <Modal
        visible={open}
        transparent
        animationType="none"
        statusBarTranslucent
        presentationStyle="overFullScreen"
        onRequestClose={() => setOpen(false)}
      >
        <View style={styles.modalRoot} pointerEvents="box-none">
          <BottomSheet
            visible={open}
            onDismiss={() => setOpen(false)}
            onCloseComplete={pageStack.reset}
            snapPoints={SNAP_POINTS}
            initialSnapIndex={0}
          >
            <SheetPageStack
              state={pageStack}
              renderPage={(pageId) => {
                const person = recipientsById.get(pageId);
                return person ? (
                  <RecipientPage recipient={person} onDone={() => setOpen(false)} />
                ) : (
                  <SheetSubPage title="Recipients">
                    <SheetScroll>
                      {summary.groups.map((group) => (
                        <SheetSection key={group.kind} title={GROUP_TITLES[group.kind]}>
                          <SheetGroup>
                            {group.recipients.map((recipient, index) => (
                              <SheetItem
                                key={`${group.kind}:${index}`}
                                label={recipient.self ? `${displayName(recipient)} · you` : displayName(recipient)}
                                detail={recipient.name?.trim() ? recipient.email : undefined}
                                leading={<IdentityAvatar email={recipient.email} name={recipient.name} size={32} />}
                                chevron
                                onPress={() => pageStack.push(`${group.kind}:${index}`)}
                              />
                            ))}
                          </SheetGroup>
                        </SheetSection>
                      ))}
                      {summary.selfTag ? <SheetMessage text={`Sent to your +${summary.selfTag} address`} /> : null}
                      {fullDate ? <SheetMessage text={fullDate} /> : null}
                    </SheetScroll>
                  </SheetSubPage>
                );
              }}
            />
          </BottomSheet>
        </View>
      </Modal>
    </>
  );
}

/** One recipient, with the same actions as tapping a name elsewhere in Mail. */
function RecipientPage({ recipient, onDone }: { recipient: SummarizedMailRecipient; onDone: () => void }) {
  const actions = useRecipientActions(recipient, onDone);
  return (
    <SheetSubPage title={displayName(recipient)} backLabel="Back to recipients">
      <SheetScroll>
        <SheetSection>
          <SheetGroup>
            <SheetItem
              label={recipient.email}
              leading={<IdentityAvatar email={recipient.email} name={recipient.name} size={32} />}
            />
          </SheetGroup>
        </SheetSection>
        <SheetSection>
          <SheetGroup>
            <SheetItem label="Copy email" icon="copy" onPress={actions.copy} />
            <SheetItem label="New message" icon="send" onPress={actions.compose} />
          </SheetGroup>
        </SheetSection>
      </SheetScroll>
    </SheetSubPage>
  );
}

function createStyles(theme: ThemeTokens, skin: MailSkin) {
  const view = {
    toLine: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 3,
      height: READER_LINK_HEIGHT,
      flexShrink: 1,
      minWidth: 0,
    },
    pressed: {
      opacity: 0.6,
    },
    modalRoot: {
      flex: 1,
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    toText: {
      ...skin.meta,
      flexShrink: 1,
      fontSize: 14,
      lineHeight: 19,
      color: skin.textSecondary,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
