import React from "react";
import { AppState } from "react-native";
import { QueryClient, QueryClientProvider, focusManager } from "@tanstack/react-query";

// Returning to the app counts as focus, so a query that opts into it is fresh on screen; iOS "inactive" is only a glance away.
focusManager.setEventListener((setFocused) => {
  const subscription = AppState.addEventListener("change", (state) => setFocused(state !== "background"));
  return () => subscription.remove();
});

/** Shared QueryClient: 60 s staleTime avoids refetch churn, 10 min gcTime keeps data for offline, retry 1 because HttpClient already retries. */
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      gcTime: 10 * 60_000,
      retry: 1,
      refetchOnWindowFocus: false, // Mail syncs itself; Calendar's queries opt in.
    },
    mutations: {
      retry: 0,
    },
  },
});

export function QueryProvider({
  children,
}: {
  children: React.ReactNode;
}): React.ReactNode {
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

/** Exposed for cache invalidation from outside React (e.g. push handlers). */
export { queryClient };
