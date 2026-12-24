import type { ReactNode } from "react";
import { MAIL_FILTERS_LOAD_FAILED, MAIL_FILTERS_OTHER_SCRIPT, type MailFilters } from "@workspace/calendar-core";
import { LoadError } from "@workspace/native-core/components/ui/LoadError";
import { SheetCenteredState } from "@workspace/native-core/components/sheet/SheetSections";
import type { MailFiltersController } from "@/hooks/use-mail-filters";

/** Loading, a failed load and another app's script stand in for the sender lists and rules. */
export function MailFiltersState({
  controller,
  children,
}: {
  controller: MailFiltersController;
  children: (filters: MailFilters) => ReactNode;
}) {
  const { filters, loadFailed, provisioned, retry } = controller;
  if (filters?.otherScript) return <SheetCenteredState message={MAIL_FILTERS_OTHER_SCRIPT} />;
  if (filters) return children(filters);
  if (loadFailed) return <LoadError title={MAIL_FILTERS_LOAD_FAILED} onRetry={retry} />;
  if (!provisioned) return <SheetCenteredState message="Your mailbox is still being set up." />;
  return <SheetCenteredState loading message="Loading…" />;
}
