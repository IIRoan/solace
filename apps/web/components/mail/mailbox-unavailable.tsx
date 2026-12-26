"use client";

import { useRouter } from "next/navigation";
import { WorkspaceHeader } from "@workspace/ui/components/layout";

import { LoadError } from "@/components/load-error";
import { ConnectionStatusCard } from "@/components/workspace/connection-status-card";
import { SignOutPrompt, useSignOutPrompt } from "@/components/workspace/sign-out-prompt";
import { useListsHref } from "@/hooks/use-lists";
import type { useMailApp } from "@/hooks/use-mail-app";
import { MAIL_HOME_PATH, SETTINGS_PATH } from "@/lib/app-routes";

/** Stands in for Mail when the mailbox didn't open, with the way to Calendar, settings and signing out still there. */
export function MailboxUnavailable({
  mail,
}: {
  mail: Pick<
    ReturnType<typeof useMailApp>,
    "user" | "handleSignOut" | "mailboxOpenFailureDetail" | "mailboxProbe" | "retryOpenMailbox"
  >;
}) {
  const router = useRouter();
  const listsHref = useListsHref();
  const { requestSignOut, signOutPrompt } = useSignOutPrompt(() => {
    mail.handleSignOut().catch(() => undefined);
  });
  return (
    <main className="flex h-dvh flex-col bg-background">
      <WorkspaceHeader
        activeApp="mail"
        user={mail.user ?? { name: "User", email: "" }}
        onLogout={requestSignOut}
        onOpenSettings={() => router.push(`${SETTINGS_PATH}?from=${encodeURIComponent(MAIL_HOME_PATH)}`)}
        listsHref={listsHref}
        className="h-[60px] px-4 md:h-[74px]"
      />
      <SignOutPrompt {...signOutPrompt} />
      <LoadError
        title="Couldn't open your mailbox"
        detail={mail.mailboxOpenFailureDetail}
        onRetry={mail.retryOpenMailbox}
      />
      <ConnectionStatusCard mailClient={mail.mailboxProbe} className="mx-4 mb-4 sm:mx-auto sm:w-full sm:max-w-sm" />
    </main>
  );
}
