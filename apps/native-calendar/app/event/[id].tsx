import { useEffect, useMemo } from "react";
import { StyleSheet, type ViewStyle } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";
import type { ThemeTokens } from "@workspace/design-tokens";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import { useSheet } from "@/providers/SheetProvider";
import { CALENDAR_HOME_ROUTE } from "@/lib/calendar-routes";

/** Deep-link screen: opens the EventSheet in view mode on the calendar surface, not a bare route. */
export default function EventDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const router = useRouter();
  const { openEventSheet } = useSheet();

  useEffect(() => {
    if (id) {
      openEventSheet({ type: "view", eventId: id });
      router.replace(CALENDAR_HOME_ROUTE as never);
    }
  }, [id, openEventSheet, router]);

  return <SafeAreaView style={styles.container} />;
}

function createStyles(theme: ThemeTokens) {
  const view = {
    container: {
      flex: 1,
      backgroundColor: theme.colors.background,
    },
  } satisfies Record<string, ViewStyle>;

  return StyleSheet.create(view);
}
