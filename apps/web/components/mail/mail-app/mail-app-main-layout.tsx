"use client";

import { SolaceTheme } from "@workspace/ui/solace";
import { MailAppListColumn } from "./mail-app-list-column";
import { MailAppDetailPane } from "./mail-app-detail-pane";
import type { MailAppContentController } from "@/components/mail/use-mail-app-content-controller";

/** The list lies on the bare canvas; what you open is a raised sheet beside it, or over it on phones. */
export function MailAppMainLayout({
  controller,
}: {
  controller: MailAppContentController;
}) {
  return (
    <SolaceTheme className="h-dvh overflow-hidden">
      {controller.activeMailbox ? (
        <main className="relative flex h-full min-h-0 gap-4 overflow-hidden md:p-3.5">
          <MailAppListColumn controller={controller} />
          <MailAppDetailPane controller={controller} />
        </main>
      ) : null}
    </SolaceTheme>
  );
}
