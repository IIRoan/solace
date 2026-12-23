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
import { calendarApiService, mailApiService } from "@workspace/native-core/lib/api";
import { useToast } from "@workspace/native-core/providers/ToastProvider";
import { useMailComposeSettings } from "@/hooks/use-mail-settings";
import { useHoldsOlderKeys } from "@/hooks/use-holds-older-keys";
import { ensureVaultLoaded, readKeyUse } from "@/lib/mail/mail-crypto";
import type { MailRuntime } from "@/lib/mail/mail-runtime";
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
        mail: mailApiService,
        unlockedKey: async () => (await ensureVaultLoaded()).vault.publicKeyFingerprint,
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
  const hasOlderKeys = useHoldsOlderKeys();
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
