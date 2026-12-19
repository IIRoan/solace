import { Platform } from "react-native";
import { setBase64Decoder } from "@workspace/e2ee";
import { createLogger } from "@workspace/logger";
import { loadQuickBase64, loadQuickCrypto } from "./load-quick-crypto";

const log = createLogger("native:crypto-install");

let installAttempted = false;
let nativeCryptoReady = false;

function shouldInstallNativeCrypto() {
  return Platform.OS === "ios" || Platform.OS === "android";
}

/** OpenPGP.js 6 runs this exact check while evaluating the module, so WebCrypto must be installed before any import "openpgp". */
export function hasUsableWebCrypto(
  cryptoRef: { subtle?: unknown } | null | undefined = globalThis.crypto,
): boolean {
  return Boolean(cryptoRef?.subtle);
}

export function isNativeCryptoReady(): boolean {
  return nativeCryptoReady && hasUsableWebCrypto();
}

function assignGlobalCrypto(cryptoImpl: object): boolean {
  const targets: object[] = [globalThis];
  const legacyGlobal: unknown = Reflect.get(globalThis, "global");
  if (
    legacyGlobal &&
    typeof legacyGlobal === "object" &&
    legacyGlobal !== globalThis
  ) {
    targets.push(legacyGlobal);
  }

  for (const target of targets) {
    try {
      Object.assign(target, { crypto: cryptoImpl });
    } catch {
      try {
        Object.defineProperty(target, "crypto", {
          value: cryptoImpl,
          configurable: true,
          writable: true,
        });
      } catch {
        // Some runtimes expose a non-configurable `crypto` binding.
      }
    }
  }

  return hasUsableWebCrypto();
}

export function installNativeCrypto(): boolean {
  if (installAttempted) {
    return isNativeCryptoReady();
  }

  installAttempted = true;

  if (!shouldInstallNativeCrypto()) {
    nativeCryptoReady = hasUsableWebCrypto();
    return nativeCryptoReady;
  }

  const quickCrypto = loadQuickCrypto();
  if (!quickCrypto) {
    log.warn("react-native-quick-crypto is not available in this binary.");
    return false;
  }

  try {
    quickCrypto.install?.();
  } catch (error) {
    log.warn("react-native-quick-crypto install() threw.", {
      errorName: error instanceof Error ? error.name : typeof error,
    });
  }

  if (!hasUsableWebCrypto() && quickCrypto.subtle) {
    assignGlobalCrypto(quickCrypto);
  }

  const base64 = loadQuickBase64();
  // toByteArray wraps the ArrayBuffer the native decoder returns, so `.buffer` is exactly the decoded bytes.
  if (base64) setBase64Decoder((value) => base64.toByteArray(value).buffer as ArrayBuffer);

  nativeCryptoReady = hasUsableWebCrypto();

  if (nativeCryptoReady) {
    log.info("Installed react-native-quick-crypto WebCrypto polyfill.");
  } else {
    log.warn(
      "react-native-quick-crypto installed, but crypto.subtle is still unavailable.",
    );
  }

  return nativeCryptoReady;
}

installNativeCrypto();
