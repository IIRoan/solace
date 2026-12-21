"use client";

import { useSettingsMailbox } from "@/hooks/use-settings-mailbox";
import { usePaletteBesideSheet } from "@/components/command-palette/palette-beside-context";
import { PaletteButton, PaletteEmptyState, PaletteView } from "@/components/command-palette/palette-ui";
import { MailSignaturesPanel } from "@/components/mail/mail-signatures-panel";
import { VacationReplySettingsPanel } from "@/components/mail/vacation-reply-settings-panel";
import { MailWritingSettings } from "./mail-writing-settings";

type MailView = "mail-writing" | "mail-signatures" | "mail-auto-reply";

const titles = {
  "mail-writing": "Writing",
  "mail-signatures": "Signatures",
  "mail-auto-reply": "Auto-reply",
};

/** Outside Mail, open an existing mailbox only when a page needs its identities or vacation response. */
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
  const autoReply = view === "mail-auto-reply";
  const beside = usePaletteBesideSheet();
  const { data, isLoading, isError, refetch, userId } = useSettingsMailbox(
    autoReply,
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
  if (autoReply && data?.connection) {
    return (
      <VacationReplySettingsPanel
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
