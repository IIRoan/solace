/// <reference path="./openpgp-dist.d.ts" />
import * as openpgp from "openpgp/dist/openpgp.mjs";
import { applyHermesPacketListPatch } from "./openpgp-hermes-patch";

// TODO(crypto-maintainers): remove when OpenPGP's AES-GCM handles React Native's missing userAgent.
if (globalThis.navigator && typeof globalThis.navigator.userAgent !== "string") {
  try {
    Object.defineProperty(globalThis.navigator, "userAgent", {
      value: "ReactNative",
      configurable: true,
    });
  } catch {
    // Some hosts expose a read-only navigator; retain their environment detection.
  }
}

applyHermesPacketListPatch(openpgp.PacketList);

export * from "openpgp/dist/openpgp.mjs";
