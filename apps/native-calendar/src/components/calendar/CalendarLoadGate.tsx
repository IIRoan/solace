import { useMemo, type ReactNode } from "react";
import { StyleSheet, View, type ViewStyle } from "react-native";
import type { ThemeTokens } from "@workspace/design-tokens";
import { CenteredLoader } from "@workspace/native-core/components/ui/loading";
import { LoadError } from "@workspace/native-core/components/ui/LoadError";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";

interface LoadedQuery {
  isLoadingError: boolean;
  refetch: () => Promise<unknown>;
}

function retry(queries: readonly LoadedQuery[]) {
  // repo-rules-allow async-promise-handling: a refetch reports its failure on the query and never rejects.
  for (const query of queries) void query.refetch();
}

/** Views wait for the account time zone so they never paint a day in the wrong zone first; dates that failed to load say so over the view, which can still be swiped to others. */
export function CalendarLoadGate({
  account,
  events,
  waiting,
  children,
}: {
  /** What every view needs before it can show anything. */
  account: readonly LoadedQuery[];
  events: LoadedQuery;
  waiting: boolean;
  children: ReactNode;
}) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const failed = account.filter((query) => query.isLoadingError);
  if (failed.length > 0) {
    const missing = events.isLoadingError ? [...failed, events] : failed;
    return <LoadError title="Couldn't load your calendar" onRetry={() => retry(missing)} />;
  }
  if (waiting) {
    return <CenteredLoader theme={theme} size="small" color={theme.colors.mutedForeground} />;
  }
  return (
    <>
      {children}
      {events.isLoadingError ? (
        <View pointerEvents="box-none" style={styles.overView}>
          <View style={styles.notice}>
            <LoadError title="Couldn't load these dates" onRetry={() => retry([events])} />
          </View>
        </View>
      ) : null}
    </>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    overView: {
      ...StyleSheet.absoluteFill,
      alignItems: "center",
      justifyContent: "center",
      padding: theme.spacing["4"],
    } satisfies ViewStyle,
    notice: {
      width: "100%",
      maxWidth: 320,
      borderRadius: theme.borderRadius["2xl"],
      backgroundColor: theme.colors.background,
    } satisfies ViewStyle,
  });
}
