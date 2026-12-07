import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import { resolveAttachmentPreviewKind } from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { formatAttachmentSize } from "../../lib/mail/compose-attachments";
import {
  formatAttachmentCount,
  readerAttachmentIcon,
} from "../../lib/mail/reader-recipients";
import type { JmapAttachment, KeyedAttachment } from "../../lib/mail/types";
import { MAIL_LAYOUT, useMailSkin, type MailSkin } from "@workspace/native-core/components/mail/mail-ui";
import { readerSectionColor } from "./mail-reader-layout";

const PREVIEW_HEIGHT = 84;

type MailAttachmentCardsProps = {
  attachments: KeyedAttachment[];
  downloadingBlobId: string | null;
  onOpenAttachment: (attachment: JmapAttachment, cacheKey: string) => void;
};

/** Two columns of file cards under the mail, each with a large preview of its kind above its name. */
export function MailAttachmentCards({
  attachments,
  downloadingBlobId,
  onOpenAttachment,
}: MailAttachmentCardsProps) {
  const { theme } = useTheme();
  const skin = useMailSkin();
  const styles = createStyles(theme, skin);

  if (attachments.length === 0) return null;

  return (
    <View style={styles.root}>
      <Text style={styles.caption}>
        {formatAttachmentCount(attachments.length)}
      </Text>
      <View style={styles.grid}>
        {attachments.map(({ key, attachment }) => {
          const isDownloading = downloadingBlobId === key;
          const previewKind = resolveAttachmentPreviewKind({
            name: attachment.name,
            type: attachment.type,
          });
          const sizeLabel =
            typeof attachment.size === "number" && attachment.size > 0
              ? formatAttachmentSize(attachment.size)
              : attachment.type?.split("/")[1]?.toUpperCase();

          return (
            <Pressable
              key={key}
              onPress={() => onOpenAttachment(attachment, key)}
              disabled={isDownloading}
              style={({ pressed }) => [
                styles.card,
                pressed && styles.cardPressed,
              ]}
              accessibilityRole="button"
              accessibilityLabel={`${previewKind ? "Preview" : "Download"} ${attachment.name ?? "attachment"}`}
            >
              <View style={styles.preview}>
                {isDownloading ? (
                  <ActivityIndicator color={skin.textSecondary} />
                ) : (
                  <Feather name={readerAttachmentIcon(previewKind)} size={30} color={skin.textTertiary} />
                )}
              </View>
              <View style={styles.copy}>
                <Text style={styles.name} numberOfLines={1}>
                  {attachment.name ?? "attachment"}
                </Text>
                {sizeLabel ? (
                  <Text style={styles.meta} numberOfLines={1}>
                    {sizeLabel}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function createStyles(theme: ThemeTokens, skin: MailSkin) {
  return StyleSheet.create({
    root: {
      gap: theme.spacing["2"],
    },
    grid: {
      flexDirection: "row",
      flexWrap: "wrap",
      justifyContent: "space-between",
      rowGap: theme.spacing["2"],
    },
    card: {
      width: "48.5%",
      overflow: "hidden",
      borderRadius: MAIL_LAYOUT.rowRadius,
      backgroundColor: readerSectionColor(theme),
    },
    cardPressed: {
      opacity: 0.7,
    },
    preview: {
      height: PREVIEW_HEIGHT,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: readerSectionColor(theme),
    },
    copy: {
      minWidth: 0,
      paddingHorizontal: theme.spacing["3"],
      paddingVertical: theme.spacing["2"],
    },
    caption: skin.meta,
    name: {
      fontSize: 13.5,
      lineHeight: 18,
      fontWeight: "600",
      color: theme.colors.foreground,
    },
    meta: {
      ...skin.meta,
      fontSize: 12,
      lineHeight: 16,
    },
  });
}
