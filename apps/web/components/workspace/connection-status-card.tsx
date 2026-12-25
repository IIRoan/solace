"use client";

import { apiReachabilityProbe, useConnectionStatus } from "@workspace/calendar-client/use-connection-status";
import { ConnectionCard } from "@workspace/ui/components/layout";

import { httpClient } from "@/lib/api-clients";
import type { StalwartJmapClient } from "@/lib/mail/jmap-client";

const probeApi = apiReachabilityProbe(httpClient);

/** The connection card for a column; Mail passes its open JMAP client so the mail server is checked too. */
export function ConnectionStatusCard({ mailClient, className }: { mailClient?: Pick<StalwartJmapClient, "probeReachability"> | null; className?: string }) {
  const status = useConnectionStatus({
    api: probeApi,
    mail: mailClient ? () => mailClient.probeReachability() : undefined,
  });
  return <ConnectionCard status={status} className={className} />;
}
