"use client";

import { useSettingsMailbox } from "@/hooks/use-settings-mailbox";
import { usePaletteBesideSheet } from "@/components/command-palette/palette-beside-context";
import { PaletteButton, PaletteEmptyState, PaletteView } from "@/components/command-palette/palette-ui";
import { MailRulesPanel } from "@/components/mail/mail-rules-panel";
import { MailSignaturesPanel } from "@/components/mail/mail-signatures-panel";
import { MaskedAddressesPanel } from "@/components/mail/masked-addresses-panel";
import { SenderListsPanel } from "@/components/mail/sender-lists-panel";
import { VacationReplySettingsPanel } from "@/components/mail/vacation-reply-settings-panel";
import { MailWritingSettings } from "./mail-writing-settings";

type MailView =
  | "mail-writing"
  | "mail-signatures"
  | "mail-senders"
  | "mail-rules"
  | "mail-auto-reply"
  | "mail-masked-addresses";

const titles = {
  "mail-writing": "Writing",
  "mail-signatures": "Signatures",
  "mail-senders": "Blocked and allowed",
  "mail-rules": "Rules",
  "mail-auto-reply": "Auto-reply",
  "mail-masked-addresses": "Masked addresses",
};

const needs = {
  "mail-writing": "identities",
  "mail-signatures": "identities",
  "mail-senders": "connection",
  "mail-rules": "connection",
  "mail-auto-reply": "connection",
  "mail-masked-addresses": "connection",
} as const;

/** Outside Mail, open an existing mailbox only when a page needs something from it. */
export function ConnectedMailSettings({
  view,
  goBack,
  goForward,
  timezone,
}: {
  view: MailView;
  goBack: () => void;
  goForward: (view: "mail-signatures" | "mail-templates") => void;
  timezone?: string;
}) {
  const beside = usePaletteBesideSheet();
  const { data, isLoading, isError, refetch, userId } = useSettingsMailbox(
    needs[view],
    Boolean(beside && !beside.nested),
  );

  if (view === "mail-writing") {
    return (
      <MailWritingSettings
        goBack={goBack}
        identities={data?.identities}
        onOpenSignatures={() => goForward("mail-signatures")}
        onOpenTemplates={() => goForward("mail-templates")}
      />
    );
  }
  if (view === "mail-signatures" && userId && !isError && data !== undefined) {
    return <MailSignaturesPanel key={userId} goBack={goBack} identities={data?.identities ?? []} />;
  }
  if (data?.connection && userId) {
    const mailbox = { goBack, connection: data.connection, userId };
    if (view === "mail-senders") return <SenderListsPanel key={userId} {...mailbox} />;
    if (view === "mail-rules") return <MailRulesPanel key={userId} {...mailbox} />;
    if (view === "mail-auto-reply") return <VacationReplySettingsPanel key={userId} {...mailbox} timezone={timezone} />;
    if (view === "mail-masked-addresses") return <MaskedAddressesPanel key={userId} {...mailbox} timezone={timezone} />;
  }
  return (
    <MailNotConnected
      title={titles[view]}
      goBack={goBack}
      loading={isLoading}
      onRetry={isError && userId ? () => refetch().catch(() => undefined) : undefined}
    />
  );
}

function MailNotConnected({
  title,
  goBack,
  loading,
  onRetry,
}: {
  title: string;
  goBack: () => void;
  loading: boolean;
  onRetry?: () => void;
}) {
  return (
    <PaletteView title={title} onBack={goBack}>
      <PaletteEmptyState>
        {onRetry ? (
          <>
            Couldn’t connect to Mail.
            <PaletteButton onClick={onRetry}>Retry</PaletteButton>
          </>
        ) : loading ? "Connecting to Mail…" : "Open Mail to connect your mailbox, then try again."}
      </PaletteEmptyState>
    </PaletteView>
  );
}
