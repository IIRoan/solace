import { useMutation, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import {
  nextMaskedAddressExpiry,
  type JmapSession,
  type MaskedAddress,
  type MaskedAddressDraft,
  type MaskedAddressExpiry,
} from "@workspace/calendar-core";
import type { JmapMailClient } from "./jmap-mail-client";

const NO_ADDRESSES: MaskedAddress[] = [];

type Connection = {
  client: Pick<
    JmapMailClient,
    | "getMaskedAddresses"
    | "createMaskedAddress"
    | "setMaskedAddressEnabled"
    | "updateMaskedAddressDetails"
    | "deleteMaskedAddress"
  >;
  session: JmapSession;
};

/** The account's masked addresses with their labels opened; the list stays in memory only. */
export function useMaskedAddresses(connection: Connection | null, queryKey: QueryKey) {
  const queryClient = useQueryClient();
  const connected = () => {
    if (!connection) throw new Error("Mail is not ready yet.");
    return connection;
  };
  const refresh = () => queryClient.invalidateQueries({ queryKey, exact: true });
  const patch = (update: (addresses: MaskedAddress[]) => MaskedAddress[]) =>
    queryClient.setQueryData<MaskedAddress[]>(queryKey, (current) => current && update(current));
  const patchEnabled = (id: string, enabled: boolean) =>
    patch((addresses) => addresses.map((entry) => (entry.id === id ? { ...entry, enabled } : entry)));

  const query = useQuery({
    queryKey,
    queryFn: () => {
      const { client, session } = connected();
      return client.getMaskedAddresses(session);
    },
    enabled: connection !== null,
    // Read again when the next address expires, so an open list never shows it as working.
    refetchInterval: ({ state }) => nextMaskedAddressExpiry(state.data ?? NO_ADDRESSES, Date.now()),
  });
  const create = useMutation({
    mutationFn: async (input: MaskedAddressDraft & { expiry: MaskedAddressExpiry }) => {
      const { client, session } = connected();
      return client.createMaskedAddress(session, input);
    },
    // Waits for the list, because only the server knows the address it made.
    onSuccess: refresh,
  });
  const setEnabled = useMutation({
    mutationFn: async ({ id, enabled }: { id: string; enabled: boolean }) => {
      const { client, session } = connected();
      await client.setMaskedAddressEnabled(session, id, enabled);
    },
    onMutate: async ({ id, enabled }) => {
      await queryClient.cancelQueries({ queryKey, exact: true });
      patchEnabled(id, enabled);
    },
    onError: (_error, { id, enabled }) => patchEnabled(id, !enabled),
    onSettled: refresh,
  });
  const updateDetails = useMutation({
    mutationFn: async ({ address, draft }: { address: MaskedAddress; draft: MaskedAddressDraft }) => {
      const { client, session } = connected();
      await client.updateMaskedAddressDetails(session, address, draft);
    },
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: async (id: string) => {
      const { client, session } = connected();
      await client.deleteMaskedAddress(session, id);
    },
    onSuccess: async (_result, id) => {
      await queryClient.cancelQueries({ queryKey, exact: true });
      patch((addresses) => addresses.filter((entry) => entry.id !== id));
      return refresh();
    },
  });

  return {
    addresses: query.data ?? NO_ADDRESSES,
    /** When the list was read, which is what "expired" is measured against. */
    readAt: query.dataUpdatedAt,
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
