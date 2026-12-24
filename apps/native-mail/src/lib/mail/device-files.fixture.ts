type DeviceState = { locked: boolean; room: number; cutsShort: boolean };

/** An in-memory cache folder and keychain that outlive a module reset, so a test can end the app and start it again. */
const device = globalThis as { deviceFiles?: Map<string, string | Uint8Array>; deviceKeychain?: Map<string, string>; deviceState?: DeviceState };
export const deviceFiles = (device.deviceFiles ??= new Map());
export const deviceKeychain = (device.deviceKeychain ??= new Map());
/** While locked, files are there but cannot be read; `room` is the largest file that still fits, and `cutsShort` stores that much of a larger one without a word, as Android does. */
export const deviceState = (device.deviceState ??= { locked: false, room: Infinity, cutsShort: false });
function store(path: string, content: string | Uint8Array) {
  if (content.length > deviceState.room) throw new Error("No space left on device");
  deviceFiles.set(path, content);
}

export const legacyFileSystem = {
  cacheDirectory: "file:///cache/",
  getInfoAsync: async (path: string) => ({ exists: [...deviceFiles.keys()].some((name) => name === path || (path.endsWith("/") && name.startsWith(path))) }),
  makeDirectoryAsync: async () => undefined,
  readDirectoryAsync: async (folder: string) => [...deviceFiles.keys()].filter((name) => name.startsWith(folder)).map((name) => name.slice(folder.length)),
  readAsStringAsync: async (path: string) => {
    if (deviceState.locked) throw new Error("Device is locked");
    const content = deviceFiles.get(path);
    if (typeof content !== "string") throw new Error("No such file");
    return content;
  },
  writeAsStringAsync: async (path: string, content: string) => store(path, content),
  moveAsync: async ({ from, to }: { from: string; to: string }) => {
    const content = deviceFiles.get(from);
    if (content === undefined) throw new Error("No such file");
    deviceFiles.delete(from);
    deviceFiles.set(to, content);
  },
  deleteAsync: async (path: string) => {
    for (const name of [...deviceFiles.keys()]) if (name === path || (path.endsWith("/") && name.startsWith(path))) deviceFiles.delete(name);
  },
};

export const fileSystem = {
  File: class {
    readonly uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    async write(content: Uint8Array) {
      store(this.uri, Uint8Array.from(deviceState.cutsShort ? content.slice(0, deviceState.room) : content));
    }
    get size() {
      return deviceFiles.get(this.uri)?.length ?? 0;
    }
    async bytes() {
      const content = deviceFiles.get(this.uri);
      if (content === undefined || typeof content === "string") throw new Error("No such file");
      return content;
    }
  },
};

export const secureStore = {
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  setItemAsync: async (key: string, value: string) => { deviceKeychain.set(key, value); },
  getItemAsync: async (key: string) => deviceKeychain.get(key) ?? null,
  deleteItemAsync: async (key: string) => { deviceKeychain.delete(key); },
};
