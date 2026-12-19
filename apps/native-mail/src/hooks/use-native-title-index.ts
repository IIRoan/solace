import { useNativeTitleIndex as useIndex } from "@workspace/native-core/hooks/use-native-title-index";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";
import {
  readNativeTitleIndexSnapshot,
  rebuildNativeTitleIndex,
} from "../lib/search/private-title-index";
import { useMailAccount, useMailRuntime } from "../lib/mail/use-mail";

export function useNativeTitleIndex() {
  const { user } = useAuth();
  const accountQuery = useMailAccount();
  const runtimeQuery = useMailRuntime(
    Boolean(user && accountQuery.data?.provisioned),
  );
  return useIndex(
    user?.id ?? null,
    runtimeQuery.data,
    readNativeTitleIndexSnapshot,
    rebuildNativeTitleIndex,
    JSON.stringify([runtimeQuery.data?.accountId, runtimeQuery.data?.mailboxes.map(({ id }) => id)]),
  );
}
