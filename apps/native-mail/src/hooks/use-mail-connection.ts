import { useMailAccount, useMailRuntime } from "@/lib/mail/use-mail";

/** Whether the mailbox can be read at all, so a view never calls itself empty before it could look. */
export function useMailConnection(enabled = true) {
  const accountQuery = useMailAccount();
  const provisioned = accountQuery.data?.provisioned ?? false;
  const runtimeQuery = useMailRuntime(enabled && provisioned);
  const runtime = runtimeQuery.data;
  const blocking = provisioned ? runtimeQuery : accountQuery;
  const waiting = provisioned ? !runtime : !accountQuery.data;

  return {
    runtime,
    provisioned,
    connecting: waiting && !blocking.isError,
    failed: waiting && blocking.isError,
    retry: () => blocking.refetch(),
  };
}
