"use client";

import { checkOlderKeyUse } from "@workspace/calendar-client";
import {
  OLDER_KEYS_LABEL,
  useOlderKeyCheck,
} from "@workspace/calendar-client/use-older-key-check";
import { toast } from "@workspace/ui/lib/toast";
import {
  PaletteButton,
  PaletteSettingRow,
} from "@/components/command-palette/palette-ui";
import type { MailConnection } from "@/hooks/use-mail-vacation-response";
import { calendarApiService } from "@/lib/calendar-api-service";
import { mailDemoApiService } from "@/lib/mail/api-service";
import { mailCryptoWorkerClient } from "@/lib/mail/worker-client";

export function OlderKeysRow({ connection }: { connection: MailConnection }) {
  const { client, session } = connection;
  const { detail, isChecking, start } = useOlderKeyCheck(
    (options) =>
      checkOlderKeyUse({
        ...options,
        client,
        session,
        api: calendarApiService,
        mail: mailDemoApiService,
        unlockedKey: () =>
          mailCryptoWorkerClient.getVerificationContext()?.fingerprint,
        readUse: (starts) => mailCryptoWorkerClient.readKeyUse(starts),
      }),
    () => toast.error("The check could not finish. Try again."),
  );
  return (
    <PaletteSettingRow
      label={OLDER_KEYS_LABEL}
      description={
        <span role="status" aria-busy={isChecking}>
          {detail}
        </span>
      }
    >
      <PaletteButton loading={isChecking} onClick={start}>
        Check
      </PaletteButton>
    </PaletteSettingRow>
  );
}
