import { useEffect, useEffectEvent } from "react";
import {
  getSessionDataScope,
  type SessionDataScope,
} from "@workspace/native-core/lib/session-data-lifecycle";
import { useAppUpdate } from "@workspace/native-core/providers/AppUpdateProvider";
import { useAuth } from "@workspace/native-core/providers/AuthProvider";
import { useWorkspaceReady } from "@workspace/native-core/providers/NavigationGuard";
import { usePushNotifications } from "@workspace/native-core/providers/PushProvider";
import { useToast } from "@workspace/native-core/providers/ToastProvider";

/** Outlives the component, which unmounts within a session and would offer the same update again. */
let offeredIn: SessionDataScope | null = null;

/** The question about unsaved work closes the toast, so staying after all brings it back. */
function offerRestart(
  toast: ReturnType<typeof useToast>["toast"],
  restart: ReturnType<typeof useAppUpdate>["restart"],
) {
  toast("Update ready", "info", {
    action: {
      label: "Restart",
      onPress: () => restart(() => offerRestart(toast, restart)),
    },
    duration: null,
  });
}

/** Says once a session that an update is downloaded; left alone, it starts on the next launch. */
export function AppUpdateToast() {
  const { phase, restart } = useAppUpdate();
  const { toast } = useToast();
  const { isNewAccount } = useAuth();
  const { permissionStatus } = usePushNotifications();
  const isWorkspaceReady = useWorkspaceReady();
  // The first-run drawers ask first; a toast would lie over them.
  const isFirstRunOver =
    !isNewAccount && (permissionStatus === "granted" || permissionStatus === "denied");
  const isReady = isWorkspaceReady && isFirstRunOver && phase === "ready";

  const offerOnce = useEffectEvent(() => {
    const session = getSessionDataScope();
    if (!session || offeredIn === session) return;
    offeredIn = session;
    offerRestart(toast, restart);
  });

  useEffect(() => {
    if (isReady) offerOnce();
  }, [isReady]);

  return null;
}
