type QuickArgon2Params = {
  message: Uint8Array;
  nonce: Uint8Array;
  parallelism: number;
  tagLength: number;
  memory: number;
  passes: number;
};

export type QuickCryptoModule = {
  install?: () => void;
  subtle?: SubtleCrypto;
  argon2?: (
    algorithm: string,
    params: QuickArgon2Params,
    callback: (error: Error | null, derived: Uint8Array) => void,
  ) => void;
  argon2Sync?: (
    algorithm: string,
    params: QuickArgon2Params,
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
