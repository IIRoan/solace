import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import {
  nextMaskedAddressExpiry,
  type MaskedAddress,
  type MaskedAddressDraft,
} from "@workspace/calendar-core";
import type { MaskedAddressesClient, NewMaskedAddress } from "./masked-addresses-client";

const NO_ADDRESSES: MaskedAddress[] = [];

/** The time to measure expiry against, moved on when the next address expires, with or without a connection. */
function useExpiryClock(addresses: MaskedAddress[], readAt: number): number {
  const [passedAt, setPassedAt] = useState(() => Date.now());
  const now = Math.max(readAt, passedAt);
  useEffect(() => {
    const wait = nextMaskedAddressExpiry(addresses, Date.now());
    if (wait === false) return;
    const timer = setTimeout(() => setPassedAt(Date.now()), wait);
    return () => clearTimeout(timer);
  }, [addresses, now]);
  return now;
}

/** The account's masked addresses with their labels opened; the list stays in memory only. */
export function useMaskedAddresses(client: MaskedAddressesClient | null, queryKey: QueryKey) {
  const queryClient = useQueryClient();
  const connected = () => {
    if (!client) throw new Error("Mail is not ready yet.");
    return client;
  };
  const refresh = () => queryClient.invalidateQueries({ queryKey, exact: true });
  // The server may have made the change before the answer was lost; the error doesn't wait for the list.
  const refreshAfterFailure = () => {
    refresh().catch(() => undefined);
  };
  const patch = (update: (addresses: MaskedAddress[]) => MaskedAddress[]) =>
    queryClient.setQueryData<MaskedAddress[]>(queryKey, (current) => current && update(current));
  const patchEnabled = (id: string, enabled: boolean) =>
    patch((addresses) => addresses.map((entry) => (entry.id === id ? { ...entry, enabled } : entry)));

  const query = useQuery({
    queryKey,
    queryFn: () => connected().list(),
    enabled: client !== null,
  });
  const addresses = query.data ?? NO_ADDRESSES;
  const now = useExpiryClock(addresses, query.dataUpdatedAt);
  const create = useMutation({
    mutationFn: async (input: NewMaskedAddress) => connected().create(input),
    // Waits for the list, because only the server knows the address it made.
    onSuccess: refresh,
    onError: refreshAfterFailure,
  });
  const setEnabled = useMutation({
    // One after another and shown with its turn, so a failure puts back what was on screen before it.
    scope: { id: "masked-address-switch" },
    // Offline it fails at once instead of waiting while the switch already shows the change.
    networkMode: "always",
    mutationFn: async ({ id, enabled }: { id: string; enabled: boolean }) => {
      await queryClient.cancelQueries({ queryKey, exact: true });
      const shown = queryClient.getQueryData<MaskedAddress[]>(queryKey)?.find((entry) => entry.id === id);
      patchEnabled(id, enabled);
      await connected()
        .setEnabled(id, enabled)
        .catch((error: unknown) => {
          patchEnabled(id, shown?.enabled ?? !enabled);
          throw error;
        });
    },
    onSuccess: refresh,
    onError: refreshAfterFailure,
  });
  const updateDetails = useMutation({
    mutationFn: async ({ address, draft }: { address: MaskedAddress; draft: MaskedAddressDraft }) =>
      connected().updateDetails(address, draft),
    onSuccess: refresh,
    onError: refreshAfterFailure,
  });
  const remove = useMutation({
    // Offline it fails at once, so its confirmation never waits for the connection to return.
    networkMode: "always",
    mutationFn: async (id: string) => connected().remove(id),
    onSuccess: async (_result, id) => {
      await queryClient.cancelQueries({ queryKey, exact: true });
      patch((addresses) => addresses.filter((entry) => entry.id !== id));
      return refresh();
    },
    onError: refreshAfterFailure,
  });

  return {
    addresses,
    /** What "expired" is measured against. */
    now,
    loading: query.isPending,
    loadFailed: query.isLoadingError,
    /** The last read failed, so an address made since may be missing from the list. */
    outdated: query.isError,
    reload: query.refetch,
    create: create.mutateAsync,
    creating: create.isPending,
    setEnabled: setEnabled.mutateAsync,
    updateDetails: updateDetails.mutateAsync,
    saving: updateDetails.isPending,
    remove: remove.mutateAsync,
    removing: remove.isPending,
  };
}

export type MaskedAddressesState = ReturnType<typeof useMaskedAddresses>;
