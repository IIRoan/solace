import { useSyncExternalStore } from "react";

const subscribers = new Map<string, (onChange: () => void) => () => void>();

function subscriberFor(query: string) {
  const known = subscribers.get(query);
  if (known) return known;
  const subscribe = (onChange: () => void) => {
    const list = window.matchMedia?.(query);
    list?.addEventListener("change", onChange);
    return () => list?.removeEventListener("change", onChange);
  };
  subscribers.set(query, subscribe);
  return subscribe;
}

/** Whether a media query matches; false on the server and where matchMedia is missing. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    subscriberFor(query),
    () => window.matchMedia?.(query).matches ?? false,
    () => false,
  );
}
