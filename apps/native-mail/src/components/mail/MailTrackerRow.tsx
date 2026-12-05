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
import { Feather } from "@expo/vector-icons";
import {
  getMailTrackerNotice,
  type EmailTrackerSummary,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import {
  BottomSheet,
  BottomSheetHeader,
  BottomSheetTitle,
} from "@workspace/native-core/components/BottomSheet";
import {
  SheetGroup,
  SheetItem,
  SheetScroll,
  SheetSection,
} from "@workspace/native-core/components/sheet/SheetSections";
import { MAIL_LAYOUT, useMailSkin, type MailSkin } from "@workspace/native-core/components/mail/mail-ui";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { READER_LINK_HEIGHT, READER_LINK_HIT_SLOP } from "./mail-reader-links";

const SHEET_SNAP_POINTS = [0.5];

/** A shield with the count of blocked trackers in the sender's line; it opens the hosts. */
export function MailTrackerRow({ trackers }: { trackers: EmailTrackerSummary }) {
  const { theme } = useTheme();
  const skin = useMailSkin();
  const styles = createStyles(theme, skin);
  const [open, setOpen] = useState(false);
  if (trackers.count === 0) return null;
  const notice = getMailTrackerNotice(trackers);
  const close = () => setOpen(false);

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        hitSlop={READER_LINK_HIT_SLOP}
        style={({ pressed }) => [styles.line, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel={`${notice.label}. Show details`}
      >
        <Feather name="shield" size={13} color={skin.textSecondary} />
        <Text style={styles.lineText}>{trackers.count}</Text>
      </Pressable>

      <Modal
        visible={open}
        transparent
        animationType="none"
        statusBarTranslucent
        presentationStyle="overFullScreen"
        onRequestClose={close}
      >
        <View style={styles.modalRoot} pointerEvents="box-none">
          <BottomSheet visible={open} onDismiss={close} snapPoints={SHEET_SNAP_POINTS}>
            <BottomSheetHeader>
              <BottomSheetTitle>{notice.label}</BottomSheetTitle>
            </BottomSheetHeader>
            <SheetScroll>
              <SheetSection footer={notice.detail}>
                <SheetGroup>
                  {trackers.hosts.map((host) => (
                    <SheetItem key={host} icon="shield" label={host} />
                  ))}
                </SheetGroup>
              </SheetSection>
            </SheetScroll>
          </BottomSheet>
        </View>
      </Modal>
    </>
  );
}

function createStyles(theme: ThemeTokens, skin: MailSkin) {
  const view = {
    line: {
      height: READER_LINK_HEIGHT,
      minWidth: MAIL_LAYOUT.hitSize - READER_LINK_HIT_SLOP.left - READER_LINK_HIT_SLOP.right,
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: theme.spacing["1"],
    },
    pressed: {
      opacity: 0.6,
    },
    modalRoot: {
      flex: 1,
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    lineText: {
      ...skin.meta,
      fontSize: 14,
      lineHeight: 19,
      fontVariant: ["tabular-nums"] as TextStyle["fontVariant"],
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
