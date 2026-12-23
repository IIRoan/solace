"use client";

import { useEffect } from "react";
import { PageLoadingOverlay } from "@workspace/ui/components/ui";
import { LoadError } from "@/components/load-error";
import { MailTrustReview } from "./mail-trust-review";
import { useMailApp } from "@/hooks/use-mail-app";
import { useComposeDraftAutosave } from "@/hooks/use-compose-draft-autosave";
import { useMailSyncedSettingsHydration } from "@/lib/mail/use-mail-synced-settings-hydration";
import { startMailLinkResponder } from "@/lib/mail/mail-link-handoff";
import {
  MailComposeProvider,
} from "./mail-compose-context";
import { useMailAppContentController } from "./use-mail-app-content-controller";
import { MailAppMainLayout } from "./mail-app/mail-app-main-layout";
import { MailAppOverlays } from "./mail-app/mail-app-overlays";
import type { StalwartJmapClient } from "@/lib/mail/jmap-client";
import type {
  JmapIdentity,
  JmapMailbox,
  JmapSession,
  UserKeyVault,
} from "@/lib/mail/types";
import type { MailServerPolicy } from "@workspace/calendar-core";

function MailComposeAutosave({
  activeMailbox,
  accountEmail,
  onDraftSaved,
}: {
  activeMailbox: {
    client: StalwartJmapClient;
    session: JmapSession;
    mailboxes: JmapMailbox[];
    identities: JmapIdentity[];
    email: string;
    mailServerPolicy: MailServerPolicy;
    unlockedVault: UserKeyVault;
  } | null;
  accountEmail: string;
  onDraftSaved: Parameters<typeof useComposeDraftAutosave>[0]["onDraftSaved"];
}) {
  useComposeDraftAutosave({
    client: activeMailbox?.client ?? null,
    session: activeMailbox?.session ?? null,
    unlockedVault: activeMailbox?.unlockedVault ?? null,
    mailboxes: activeMailbox?.mailboxes ?? [],
    identities: activeMailbox?.identities ?? [],
    fallbackFromEmail: activeMailbox?.email ?? accountEmail,
    mailServerPolicy: activeMailbox?.mailServerPolicy ?? null,
    enabled: Boolean(activeMailbox),
    onDraftSaved,
  });
  return null;
}

export function MailApp() {
  const mail = useMailApp();
  useMailSyncedSettingsHydration();
  useEffect(() => startMailLinkResponder(), []);
  const isOpeningMailbox =
    Boolean(mail.session?.user) &&
    !mail.activeMailbox &&
    !mail.mailboxOpenFailed &&
    (mail.isMailboxStatusLoading ||
      mail.isBusy ||
      !mail.hasAttemptedMailboxOpen);

  if (mail.isSessionPending || !mail.session?.user || isOpeningMailbox) {
    return (
      <PageLoadingOverlay
        isLoading={true}
        messageContext="PAGE_LOAD"
        enableCycling
        priority
      />
    );
  }

  if (mail.mailboxOpenFailed) {
    return (
      <main className="flex h-dvh bg-background">
        <LoadError
          title="Couldn't open your mailbox"
          detail={mail.mailboxOpenFailureDetail}
          onRetry={mail.retryOpenMailbox}
        />
      </main>
    );
  }

  return (
    <MailComposeProvider
      identities={mail.activeMailbox?.pickerIdentities ?? []}
      mailServerLimits={mail.composeMailPolicy.limits}
      quoteDateOptions={mail.quoteDateOptions}
    >
      <MailComposeAutosave
        activeMailbox={mail.activeMailbox}
        accountEmail={mail.accountEmail}
        onDraftSaved={mail.handleDraftSaved}
      />
      <MailTrustReview accountId={mail.session?.user?.id ?? null} />
      <MailAppContent mail={mail} />
    </MailComposeProvider>
  );
}

function MailAppContent({ mail }: { mail: ReturnType<typeof useMailApp> }) {
  const controller = useMailAppContentController(mail);

  return (
    <>
      <MailAppMainLayout controller={controller} />
      <MailAppOverlays controller={controller} />
    </>
  );
}
