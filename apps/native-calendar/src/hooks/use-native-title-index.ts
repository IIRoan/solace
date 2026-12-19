import { unknownPrivateSearchCoverage } from "@workspace/calendar-core";
import { useNativeTitleIndex as useIndex } from "@workspace/native-core/hooks/use-native-title-index";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";
import { rebuildNativeTitleIndex } from "../lib/search/private-title-index";
import { loadNativeTitleIndex } from "@workspace/native-core/lib/search/title-index-store";

async function readTitles(accountId: string) {
  return {
    documents: await loadNativeTitleIndex(accountId),
    coverage: unknownPrivateSearchCoverage(),
  };
}

export function useNativeTitleIndex() {
  const { user } = useAuth();
  return useIndex(
    user?.id ?? null,
    true,
    readTitles,
    async ({ accountId, isCurrent }) => ({
      documents: await rebuildNativeTitleIndex({ accountId, isCurrent }),
      coverage: unknownPrivateSearchCoverage(),
      pendingBodies: 0,
      loadedBodies: 0,
    }),
  );
}
