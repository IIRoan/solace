import React from "react";
import { checkOlderKeyUse } from "@workspace/calendar-client";
import {
  OLDER_KEYS_LABEL,
  useOlderKeyCheck,
} from "@workspace/calendar-client/use-older-key-check";
import { SecuritySettingsContent } from "@workspace/native-core/components/settings/sections/SecuritySettingsContent";
import {
  SheetGroup,
  SheetItem,
  SheetSection,
  SheetSwitchItem,
} from "@workspace/native-core/components/sheet/SheetSections";
import { calendarApiService } from "@workspace/native-core/lib/api";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import { useMailComposeSettings } from "@/hooks/use-mail-settings";
import { holdsPreviousMailKeys, readKeyUse } from "@/lib/mail/mail-crypto";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
import { holdsRetiredAccountKey } from "@/lib/mail/mail-trust";
import { useMailRuntime } from "@/lib/mail/use-mail";

function OlderKeysSection({ client, session }: Pick<MailRuntime, "client" | "session">) {
  const { toast } = useToast();
  const { detail, isChecking, start } = useOlderKeyCheck(
    (options) =>
      checkOlderKeyUse({
        ...options,
        client,
        session,
        api: calendarApiService,
        readUse: readKeyUse,
      }),
    () => toast("The check could not finish. Try again.", "error"),
  );
  return (
    <SheetSection title={OLDER_KEYS_LABEL} footer={detail}>
      <SheetGroup>
        <SheetItem
          icon="key"
          label="Check what needs them"
          pending={isChecking}
          onPress={start}
        />
      </SheetGroup>
    </SheetSection>
  );
}

export function MailSecuritySettingsContent() {
  const { settings, isLoaded, updateSettings } = useMailComposeSettings();
  const { data: runtime } = useMailRuntime(true);
  const hasOlderKeys = holdsPreviousMailKeys() || holdsRetiredAccountKey();
  return (
    <SecuritySettingsContent>
      <SheetSection title="Signing">
        <SheetGroup>
          <SheetSwitchItem
            icon="pen-tool"
            label="Sign messages with my key"
            detail="Recipients can confirm a message came from you and was not changed. Messages to people outside Solace include your public key, so they can see its fingerprint."
            value={settings.signOutgoingMail}
            disabled={!isLoaded}
            onValueChange={(value) => updateSettings({ signOutgoingMail: value })}
          />
        </SheetGroup>
      </SheetSection>
      {runtime && hasOlderKeys ? (
        <OlderKeysSection client={runtime.client} session={runtime.session} />
      ) : null}
    </SecuritySettingsContent>
  );
}
