import type { Schema } from "@workspace/api-contracts";

/** Keep in sync with CALENDAR_BUNDLE_IDS and MAIL_BUNDLE_IDS in apps/backend/src/push_devices.rs. */
export const SOLACE_CALENDAR_IOS_BUNDLE_ID = "onl.solace.calendar" as const;
export const SOLACE_CALENDAR_IOS_DEV_BUNDLE_ID = "onl.solace.calendar.dev" as const;
export const SOLACE_MAIL_IOS_BUNDLE_ID = "onl.solace.mail" as const;
export const SOLACE_MAIL_IOS_DEV_BUNDLE_ID = "onl.solace.mail.dev" as const;

export const SOLACE_IOS_BUNDLE_IDS = [
  SOLACE_CALENDAR_IOS_BUNDLE_ID,
  SOLACE_CALENDAR_IOS_DEV_BUNDLE_ID,
  SOLACE_MAIL_IOS_BUNDLE_ID,
  SOLACE_MAIL_IOS_DEV_BUNDLE_ID,
] as const;

export type SolaceIosBundleId = (typeof SOLACE_IOS_BUNDLE_IDS)[number];

export type RegisterPushDeviceRequest = Schema<"RegisterPushDeviceRequest"> & {
  platform: "ios" | "android";
  environment: "sandbox" | "production";
  bundleId: SolaceIosBundleId;
};

export type UnregisterPushDeviceRequest = Schema<"UnregisterPushDeviceRequest">;
export type PushDeviceRegistrationResult = Schema<"PushDeviceRegistration">;
export type PushDeviceUnregisterResult = Schema<"PushDeviceUnregistration">;
export type PushTestNotificationResult = Schema<"PushTestResult">;

/** Shared React Query key for registered push devices. */
export const PUSH_DEVICES_QUERY_KEY = ["push-devices"] as const;

export function isSolaceIosBundleId(
  bundleId: string | null | undefined,
): bundleId is SolaceIosBundleId {
  return SOLACE_IOS_BUNDLE_IDS.some((id) => id === bundleId);
}
