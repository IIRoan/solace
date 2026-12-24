import { useMutation, useQueryClient } from "@tanstack/react-query";
import { getErrorMessage, PUSH_DEVICES_QUERY_KEY } from "@workspace/calendar-core";
import { SIGNED_OUT_ELSEWHERE_NOTICE } from "@workspace/calendar-core/product-info";

/** The part of a Better Auth client this needs; its own `revokeOtherSessions` takes no push token. */
type AuthFetch = {
  $fetch: (
    path: string,
    options: { method: "POST"; body: { pushToken?: string } },
  ) => Promise<{ error: { message?: string } | null }>;
};

/** Ends every other session and its pushes; `loadPushToken` names the device that keeps its own. */
export function useSignOutElsewhere({
  authClient,
  loadPushToken,
  notify,
}: {
  authClient: AuthFetch;
  loadPushToken?: () => Promise<string | null>;
  notify: (text: string, tone: "success" | "error") => void;
}) {
  const queryClient = useQueryClient();
  return useMutation({
    // Offline it fails at once instead of signing devices out whenever the connection returns.
    networkMode: "always",
    mutationFn: async () => {
      const pushToken = await loadPushToken?.();
      const { error } = await authClient.$fetch("/revoke-other-sessions", {
        method: "POST",
        body: pushToken ? { pushToken } : {},
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      notify(SIGNED_OUT_ELSEWHERE_NOTICE, "success");
      return queryClient.invalidateQueries({ queryKey: PUSH_DEVICES_QUERY_KEY });
    },
    onError: (error) =>
      notify(
        getErrorMessage(error, "Your other devices could not be signed out. Try again."),
        "error",
      ),
  });
}
