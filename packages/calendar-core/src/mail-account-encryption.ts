import * as z from "./zod";

const enabledEncryptionSchema = z.strictObject({
  "@type": z.literal("Enabled"),
  publicKey: z.string().min(1).max(128),
  headerProtection: z.literal("none"),
  encryptOnAppend: z.boolean(),
  allowSpamTraining: z.literal(false),
});

const encryptionSchema = z.discriminatedUnion("@type", [
  enabledEncryptionSchema,
  z.strictObject({ "@type": z.literal("Disabled") }),
]);

const settingsSchema = z.object({ encryptionAtRest: encryptionSchema });

export type MailAccountEncryption = z.infer<typeof encryptionSchema>;

export function parseMailAccountEncryption(settings: unknown): MailAccountEncryption {
  const envelope = settingsSchema.safeParse(settings);
  if (!envelope.success) {
    throw new Error("Mail server encryption settings require an update.");
  }
  return envelope.data.encryptionAtRest;
}

export function isMailAccountEncryptedAtRest(settings: unknown): boolean {
  const encryption = parseMailAccountEncryption(settings);
  return encryption["@type"] === "Enabled";
}

/** Whether Stalwart still encrypts submissions on append; the API turns it off under the key-rotation lock. */
export function encryptsOnAppend(settings: unknown): boolean {
  const encryption = parseMailAccountEncryption(settings);
  return encryption["@type"] === "Enabled" && encryption.encryptOnAppend;
}
