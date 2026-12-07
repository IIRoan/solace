import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import Animated, {
  useAnimatedProps,
  useAnimatedStyle,
} from "react-native-reanimated";
import { Feather } from "@expo/vector-icons";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import {
  MAIL_LAYOUT,
  useMailSkin,
  type MailSkin,
} from "@workspace/native-core/components/mail/mail-ui";
import { MailBulkToolbar, type MailBulkToolbarProps } from "./MailBulkToolbar";
import { mailBarBottomPadding } from "./mail-bottom-action-bar-layout";
import {
  idleChromeOpacity,
  selectionChromeOpacity,
} from "./mail-selection-anim-utils";
import { useSelectionProgress } from "./mail-selection-anim";

const AnimatedView = Animated.createAnimatedComponent(View);
const COMPOSE_SIZE = 48;

interface MailListBottomChromeProps {
  bottomInset: number;
  selectionActive: boolean;
  onSearch: () => void;
  onCompose: () => void;
  /** Null until a mailbox is open, when nothing can be selected. */
  bulk: MailBulkToolbarProps | null;
}

/** Raised bar under the list: search and compose, replaced by the bulk actions while selecting. */
export function MailListBottomChrome({
  bottomInset,
  selectionActive,
  onSearch,
  onCompose,
  bulk,
}: MailListBottomChromeProps) {
  const { theme } = useTheme();
  const skin = useMailSkin();
  const styles = createStyles(theme, skin);
  const progress = useSelectionProgress();

  const idleStyle = useAnimatedStyle(() => ({
    opacity: idleChromeOpacity(progress.value),
  }));
  const bulkStyle = useAnimatedStyle(() => ({
    opacity: selectionChromeOpacity(progress.value),
  }));
  const idlePointerProps = useAnimatedProps(() => ({
    pointerEvents:
      progress.value < 0.35 ? ("auto" as const) : ("none" as const),
  }));
  const bulkPointerProps = useAnimatedProps(() => ({
    pointerEvents:
      progress.value > 0.65 ? ("auto" as const) : ("none" as const),
  }));

  return (
    <View
      style={[
        styles.dock,
        { paddingBottom: mailBarBottomPadding(bottomInset) },
      ]}
    >
      <View style={styles.bar}>
        <AnimatedView
          style={[styles.idleLayer, idleStyle]}
          animatedProps={idlePointerProps}
          accessibilityElementsHidden={selectionActive}
          importantForAccessibility={
            selectionActive ? "no-hide-descendants" : "auto"
          }
        >
          <Pressable
            onPress={onSearch}
            style={({ pressed }) => [styles.search, pressed && styles.pressed]}
            accessibilityRole="search"
            accessibilityLabel="Search mail"
          >
            <Feather name="search" size={19} color={skin.textTertiary} />
            <Text style={styles.searchLabel} numberOfLines={1}>
              Search mail
            </Text>
          </Pressable>
          <Pressable
            onPress={onCompose}
            style={({ pressed }) => [
              styles.compose,
              pressed && styles.composePressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel="Compose message"
          >
            <Feather
              name="edit"
              size={20}
              color={theme.colors.primaryForeground}
            />
          </Pressable>
        </AnimatedView>

        {bulk ? (
          <AnimatedView
            style={[styles.bulkLayer, bulkStyle]}
            animatedProps={bulkPointerProps}
            accessibilityElementsHidden={!selectionActive}
            importantForAccessibility={
              selectionActive ? "auto" : "no-hide-descendants"
            }
          >
            <MailBulkToolbar {...bulk} />
          </AnimatedView>
        ) : null}
      </View>
    </View>
  );
}

function createStyles(theme: ThemeTokens, skin: MailSkin) {
  const view = {
    dock: {
      position: "absolute" as const,
      left: 0,
      right: 0,
      bottom: 0,
      zIndex: 20,
      paddingTop: MAIL_LAYOUT.bottomBarPaddingTop,
      paddingHorizontal: MAIL_LAYOUT.bottomBarMargin,
      backgroundColor: theme.colors.background,
    },
    bar: {
      height: MAIL_LAYOUT.bottomBarHeight,
      borderRadius: 24,
      overflow: "hidden" as const,
      backgroundColor: theme.colors.muted,
    },
    idleLayer: {
      ...StyleSheet.absoluteFill,
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: theme.spacing["2"],
      paddingRight: 8,
    },
    bulkLayer: {
      ...StyleSheet.absoluteFill,
      paddingHorizontal: theme.spacing["2"],
    },
    search: {
      flex: 1,
      alignSelf: "stretch" as const,
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: theme.spacing["3"],
      paddingLeft: theme.spacing["5"],
    },
    pressed: {
      opacity: 0.6,
    },
    compose: {
      width: COMPOSE_SIZE,
      height: COMPOSE_SIZE,
      borderRadius: 17,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      backgroundColor: theme.colors.primaryBase,
    },
    composePressed: {
      transform: [{ scale: 0.96 }],
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    searchLabel: {
      flexShrink: 1,
      fontSize: 16.5,
      lineHeight: 22,
      color: skin.textTertiary,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
