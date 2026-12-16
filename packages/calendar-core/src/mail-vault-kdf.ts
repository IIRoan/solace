import * as z from "./zod";
import { CRYPTO_POLICY } from "./crypto-policy";

const limits = CRYPTO_POLICY.mailVault;

const base64Schema = z.base64();
const saltSchema = z.string().refine((salt) => {
  if (salt.length < 11 || salt.length > 512) return false;
  const padded = salt.padEnd(Math.ceil(salt.length / 4) * 4, "=");
  return (
    base64Schema.safeParse(padded).success &&
    Math.floor((salt.replace(/=+$/, "").length * 3) / 4) >=
      limits.legacyMinSaltBytes
  );
});

// Retain low-cost legacy readers while bounding work to the API's supported maximum.
export const mailVaultKdfParamsSchema = z
  .strictObject({
    saltB64: saltSchema,
    memoryKiB: z
      .number()
      .int()
      .min(limits.minMemoryKiB)
      .max(limits.maxMemoryKiB),
    iterations: z.number().int().min(limits.minPasses).max(limits.maxPasses),
    parallelism: z
      .number()
      .int()
      .min(limits.minParallelism)
      .max(limits.maxParallelism),
  })
  .refine((params) => params.memoryKiB >= 8 * params.parallelism);
