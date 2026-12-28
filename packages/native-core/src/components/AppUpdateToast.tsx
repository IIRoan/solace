import { useEffect, useEffectEvent } from "react";
import { useAppUpdate } from "@workspace/native-core/providers/AppUpdateProvider";
import { useWorkspaceReady } from "@workspace/native-core/providers/NavigationGuard";
import { useToast } from "@workspace/native-core/providers/ToastProvider";

/** Says once that an update is downloaded; left alone, it starts on the next launch. */
export function AppUpdateToast() {
  const { phase, restart } = useAppUpdate();
  const { toast } = useToast();
  const isReady = useWorkspaceReady() && phase === "ready";

  const offerRestart = useEffectEvent(() =>
    toast("Update ready", "info", {
      action: { label: "Restart", onPress: restart },
      duration: null,
    }),
  );

  useEffect(() => {
    if (isReady) offerRestart();
  }, [isReady]);

  return null;
}
