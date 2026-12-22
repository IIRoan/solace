import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const LEGACY = "whenUnlocked";
const OWN = "whenUnlockedThisDeviceOnly";

type Item = { value: string; class: string };
const mockKeychain = new Map<string, Item>();
const mockFiles = new Set<string>();
let mockDocumentsReadable = true;
let mockWritesLeft = Infinity;

/** Like the iOS module: an update changes the class only when one is given. */
function mockSet(key: string, value: string, options?: { keychainAccessible?: string }) {
  if (mockWritesLeft <= 0) throw new Error("The app was killed.");
  mockWritesLeft -= 1;
  mockKeychain.set(key, {
    value,
    class: options?.keychainAccessible ?? mockKeychain.get(key)?.class ?? "whenUnlocked",
  });
}

jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED: "whenUnlocked",
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "whenUnlockedThisDeviceOnly",
  getItem: (key: string) => mockKeychain.get(key)?.value ?? null,
  setItem: mockSet,
  getItemAsync: async (key: string) => mockKeychain.get(key)?.value ?? null,
  setItemAsync: async (...args: Parameters<typeof mockSet>) => mockSet(...args),
  deleteItemAsync: async (key: string) => {
    if (mockWritesLeft <= 0) throw new Error("The app was killed.");
    mockWritesLeft -= 1;
    mockKeychain.delete(key);
  },
}));
jest.mock("react-native", () => ({ Platform: { OS: "ios" } }));
jest.mock("expo-file-system", () => ({
  Paths: {
    document: {
      get exists() {
        return mockDocumentsReadable;
      },
    },
  },
  File: class {
    path: string;
    constructor(_directory: unknown, path: string) {
      this.path = path;
    }
    get exists() {
      return mockDocumentsReadable && mockFiles.has(this.path);
    }
    create() {
      mockFiles.add(this.path);
    }
  },
}));
jest.mock("@workspace/native-core/lib/api", () => ({ getAuthHeaders: () => ({}) }));

type Install = typeof import("./keychain-install");
type Provider = typeof import("./native-e2ee-provider");

/** A new process: module state is gone, the keychain and the files are not. */
function startApp(): Install {
  jest.resetModules();
  const install = jest.requireActual<Install>("./keychain-install");
  install.prepareKeychain();
  return install;
}

function classOf(key: string) {
  return mockKeychain.get(key)?.class;
}

const DEVICE_KEYS = [
  "E2EE_DEVICE_ID",
  "E2EE_PRIVATE_KEY",
  "E2EE_DEVICE_KEYS",
  "E2EE_DEVICE_KEYS.0",
  "E2EE_DEVICE_KEYS.1",
];
const OTHER_SECRETS = {
  solace_cookie: "\u0001ba-chunks:2:1:1",
  "solace_cookie.1.0": "cookie-a",
  "solace_cookie.1.1": "cookie-b",
  "solace_cookie.0.0": "cookie-fallback",
  solace_session_data: "session",
  SEARCH_INDEX_KEY: "search-key",
  SEARCH_INDEX_ENABLED: "true",
  MAIL_VAULT_PGP_KEY_COUNT: "2",
  MAIL_VAULT_PGP_KEY_PART_0: "pgp-a",
  MAIL_VAULT_PGP_KEY_PART_1: "pgp-b",
  MAIL_DISPLAY_SETTINGS: "2",
  MAIL_DISPLAY_SETTINGS_0: "display-a",
  MAIL_DISPLAY_SETTINGS_1: "display-b",
};

/** What a phone holds before this version: every item in the default class, no marker and no install file. */
function installOlderVersion({ salt }: { salt: string | null }) {
  const items: Record<string, string> = {
    ...OTHER_SECRETS,
    E2EE_DEVICE_ID: "device-1",
    E2EE_PRIVATE_KEY: "wrapping-key",
    E2EE_DEVICE_KEYS: "\u0001ba-chunks:2",
    "E2EE_DEVICE_KEYS.0": "keys-a",
    "E2EE_DEVICE_KEYS.1": "keys-b",
    ...(salt ? { E2EE_ENVELOPE_SALT: salt } : {}),
  };
  for (const [key, value] of Object.entries(items))
    mockKeychain.set(key, { value, class: LEGACY });
  return items;
}

function valuesOf(items: Record<string, string>) {
  return Object.fromEntries(
    Object.keys(items).map((key) => [key, mockKeychain.get(key)?.value]),
  );
}

beforeEach(() => {
  mockKeychain.clear();
  mockFiles.clear();
  mockDocumentsReadable = true;
  mockWritesLeft = Infinity;
});

describe("keychain classes", () => {
  it("moves an existing install to this-device-only without changing a value", () => {
    const items = installOlderVersion({ salt: "salt" });

    startApp();

    expect(valuesOf(items)).toEqual(items);
    for (const key of Object.keys(items)) expect([key, classOf(key)]).toEqual([key, OWN]);
  });

  it("keeps every value whole wherever the app is killed, and finishes at the next start", () => {
    const items = installOlderVersion({ salt: "salt" });
    const writes = Object.keys(items).length + 1;
    for (let allowed = 0; allowed < writes; allowed += 1) {
      mockKeychain.clear();
      mockFiles.clear();
      installOlderVersion({ salt: "salt" });
      mockWritesLeft = allowed;
      startApp();
      expect(valuesOf(items)).toEqual(items);

      mockWritesLeft = Infinity;
      expect(startApp().isReinstalled()).toBe(false);
      expect(valuesOf(items)).toEqual(items);
      for (const key of Object.keys(items)) expect([key, classOf(key)]).toEqual([key, OWN]);
    }
  });

  it("keeps device keys no envelope is known to hold in phone backups until a salt is stored", async () => {
    const items = installOlderVersion({ salt: null });
    startApp();
    for (const key of DEVICE_KEYS) expect([key, classOf(key)]).toEqual([key, LEGACY]);
    for (const key of Object.keys(OTHER_SECRETS)) expect([key, classOf(key)]).toEqual([key, OWN]);

    const provider = jest.requireActual<Provider>("./native-e2ee-provider");
    await provider.rememberDeviceEnvelopeSalt("salt");
    for (const key of [...DEVICE_KEYS, "E2EE_ENVELOPE_SALT"])
      expect([key, classOf(key)]).toEqual([key, OWN]);

    await provider.rememberDeviceEnvelopeSalt(null);
    for (const key of DEVICE_KEYS) expect([key, classOf(key)]).toEqual([key, LEGACY]);
    expect(mockKeychain.has("E2EE_ENVELOPE_SALT")).toBe(false);
    expect(valuesOf(items)).toEqual(items);
  });

  it.each(["salt", null])("sorts again after dying while the envelope salt became %s", async (next) => {
    for (let allowed = 0; allowed < 12; allowed += 1) {
      mockKeychain.clear();
      mockFiles.clear();
      const items = installOlderVersion({ salt: next ? null : "salt" });
      startApp();
      const provider = jest.requireActual<Provider>("./native-e2ee-provider");
      mockWritesLeft = allowed;
      await provider.rememberDeviceEnvelopeSalt(next).catch(() => undefined);
      mockWritesLeft = Infinity;

      expect(startApp().isReinstalled()).toBe(false);
      const expected = mockKeychain.has("E2EE_ENVELOPE_SALT") ? OWN : LEGACY;
      for (const key of DEVICE_KEYS) expect([key, classOf(key)]).toEqual([key, expected]);
      expect(valuesOf(items)).toMatchObject(
        Object.fromEntries(DEVICE_KEYS.map((key) => [key, items[key]])),
      );
    }
  });
});

describe("reinstall detection", () => {
  it("never takes an update or a first start for a reinstall", () => {
    installOlderVersion({ salt: "salt" });
    expect(startApp().isReinstalled()).toBe(false);
    expect(startApp().isReinstalled()).toBe(false);

    mockKeychain.clear();
    mockFiles.clear();
    expect(startApp().isReinstalled()).toBe(false);
    expect(startApp().isReinstalled()).toBe(false);
  });

  it("notices a deleted app whose keychain survived, until the wipe has finished", async () => {
    installOlderVersion({ salt: "salt" });
    startApp();
    mockFiles.clear();

    expect(startApp().isReinstalled()).toBe(true);
    const install = startApp();
    expect(install.isReinstalled()).toBe(true);
    await install.finishReinstall();
    expect(install.isReinstalled()).toBe(false);
    expect(startApp().isReinstalled()).toBe(false);

    mockFiles.clear();
    expect(startApp().isReinstalled()).toBe(true);
  });

  it("keeps a device key that may be the only copy through the reinstall wipe", async () => {
    for (const salt of ["salt", null]) {
      mockKeychain.clear();
      mockFiles.clear();
      installOlderVersion({ salt });
      startApp();
      mockFiles.clear();
      const install = startApp();
      const provider = jest.requireActual<Provider>("./native-e2ee-provider");
      await provider.clearRecoverableStoredDevice();
      await install.finishReinstall();

      for (const key of DEVICE_KEYS) expect([key, classOf(key)]).toEqual([key, salt ? undefined : LEGACY]);
    }
  });

  it("runs the wipe again when the app dies during it", async () => {
    let finished = 0;
    for (let allowed = 0; allowed < 40; allowed += 1) {
      mockKeychain.clear();
      mockFiles.clear();
      installOlderVersion({ salt: "salt" });
      startApp();
      mockFiles.clear();
      const install = startApp();
      const provider = jest.requireActual<Provider>("./native-e2ee-provider");
      mockWritesLeft = allowed;
      await provider
        .clearRecoverableStoredDevice()
        .then(() => install.finishReinstall())
        .catch(() => undefined);
      mockWritesLeft = Infinity;

      if (startApp().isReinstalled()) continue;
      finished += 1;
      for (const key of DEVICE_KEYS) expect(mockKeychain.has(key)).toBe(false);
    }
    expect(finished).toBeGreaterThan(0);
    expect(finished).toBeLessThan(40);
  });

  it("does nothing while the app's own storage cannot be read", () => {
    installOlderVersion({ salt: "salt" });
    startApp();
    mockDocumentsReadable = false;
    expect(startApp().isReinstalled()).toBe(false);
  });

  it("does not arm the detection when the install file could not be written", () => {
    installOlderVersion({ salt: "salt" });
    mockDocumentsReadable = false;
    startApp();
    expect(mockKeychain.has("KEYCHAIN_SORTED")).toBe(false);
  });
});
