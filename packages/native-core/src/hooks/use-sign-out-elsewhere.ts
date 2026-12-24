import { useSignOutElsewhere as useSharedSignOutElsewhere } from "@workspace/calendar-client/use-sign-out-elsewhere";
import { authClient } from "@workspace/native-core/lib/auth-client";
import { loadStoredPushToken } from "@workspace/native-core/lib/push-notifications";
import { useToast } from "@workspace/native-core/providers/ToastProvider";

export function useSignOutElsewhere() {
  const { toast } = useToast();
  return useSharedSignOutElsewhere({
    authClient,
    loadPushToken: loadStoredPushToken,
    notify: toast,
  });
}
