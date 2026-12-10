export type QuickCryptoModule = {
  install?: () => void;
  subtle?: SubtleCrypto;
  argon2Sync?: (
    algorithm: string,
    params: {
      message: Uint8Array;
      nonce: Uint8Array;
      parallelism: number;
      tagLength: number;
      memory: number;
      passes: number;
    },
  ) => Uint8Array | ArrayBuffer;
};

export type QuickBase64Module = {
  toByteArray: (base64: string, removeLinebreaks?: boolean) => Uint8Array;
};

export function loadQuickBase64(): QuickBase64Module | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require("react-native-quick-base64") as QuickBase64Module;
  } catch {
    return null;
  }
}

export function loadQuickCrypto(): QuickCryptoModule | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require("react-native-quick-crypto") as QuickCryptoModule;
  } catch {
    return null;
  }
}
