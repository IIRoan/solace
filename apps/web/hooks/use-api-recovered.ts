"use client";

import { useEffect, useEffectEvent } from "react";
import { onlineManager, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { getReachability, onServiceRecovered } from "@workspace/calendar-core";

/** Resolves once no change is being saved any more. */
const changesSaved = (queryClient: QueryClient) =>
  new Promise<void>((resolve) => {
    const check = () => {
      if (queryClient.isMutating() > 0) return;
      stop();
      resolve();
    };
    const stop = queryClient.getMutationCache().subscribe(check);
    check();
  });

/** Runs `refresh` once each time the API answers again after an outage, but not while a change is still being saved. */
export function useApiRecovered(refresh: () => Promise<unknown>) {
  const queryClient = useQueryClient();
  const onRecovered = useEffectEvent(refresh);

  useEffect(() => {
    let isMounted = true;
    const run = async () => {
      await changesSaved(queryClient);
      if (isMounted) await onRecovered();
    };
    const stop = onServiceRecovered("api", run);
    // Queries pause while the browser is offline, so nothing may have found the API unreachable.
    const stopOnline = onlineManager.subscribe((isOnline) => {
      if (isOnline && !getReachability().unreachable.includes("api")) run().catch(() => undefined);
    });
    return () => {
      isMounted = false;
      stop();
      stopOnline();
    };
  }, [queryClient]);
}
