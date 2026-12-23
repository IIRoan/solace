"use client";

import { useSettingsMailbox } from "@/hooks/use-settings-mailbox";
import { usePaletteBesideSheet } from "@/components/command-palette/palette-beside-context";
import { PaletteButton, PaletteEmptyState, PaletteView } from "@/components/command-palette/palette-ui";
import { MailSignaturesPanel } from "@/components/mail/mail-signatures-panel";
import { MaskedAddressesPanel } from "@/components/mail/masked-addresses-panel";
import { VacationReplySettingsPanel } from "@/components/mail/vacation-reply-settings-panel";
import { MailWritingSettings } from "./mail-writing-settings";

type MailView = "mail-writing" | "mail-signatures" | "mail-auto-reply" | "mail-masked-addresses";

const titles = {
  "mail-writing": "Writing",
  "mail-signatures": "Signatures",
  "mail-auto-reply": "Auto-reply",
  "mail-masked-addresses": "Masked addresses",
};

/** Outside Mail, open an existing mailbox only when a page needs its identities, auto-reply or masked addresses. */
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
  const ServerPanel =
    view === "mail-auto-reply"
      ? VacationReplySettingsPanel
      : view === "mail-masked-addresses"
        ? MaskedAddressesPanel
        : null;
  const beside = usePaletteBesideSheet();
  const { data, isLoading, isError, refetch, userId } = useSettingsMailbox(
    ServerPanel !== null,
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
  if (ServerPanel && data?.connection) {
    return (
      <ServerPanel
        key={userId}
        goBack={goBack}
        connection={data.connection}
        userId={userId}
        timezone={timezone}
      />
    );
  }
  return (
    <PaletteView title={titles[view]} onBack={goBack}>
      <PaletteEmptyState>
        {isError && userId ? (
          <>
            Couldn’t connect to Mail.
            <PaletteButton onClick={() => refetch().catch(() => undefined)}>Retry</PaletteButton>
          </>
        ) : isLoading ? "Connecting to Mail…" : "Open Mail to connect your mailbox, then try again."}
      </PaletteEmptyState>
    </PaletteView>
  );
}
