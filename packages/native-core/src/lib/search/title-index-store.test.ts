import * as FileSystem from "expo-file-system/legacy";
import * as SecureStore from "expo-secure-store";
import {
  activateSessionData,
  closeSessionData,
} from "@workspace/native-core/lib/session-data-lifecycle";
import {
  captureNativeTitleIndexRequest,
  loadNativeTitleIndex,
  saveNativeTitleIndex,
  setNativeTitleIndexEnabled,
} from "./title-index-store";
import { mailToTitleIndexDocument } from "@workspace/calendar-core";

const mockFiles: Record<string, Uint8Array | string> = {};
const mockWrite = jest.fn(async (path: string, content: Uint8Array) => {
  mockFiles[path] = content;
});
const mockKeys: Record<string, string> = {};
jest.mock("expo-file-system", () => ({
  File: class {
    readonly uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    bytes = async () => mockFiles[this.uri];
    write = async (content: Uint8Array) => mockWrite(this.uri, content);
  },
}));
jest.mock("expo-file-system/legacy", () => ({
  documentDirectory: "file:///documents/",
  cacheDirectory: "file:///cache/",
  getInfoAsync: jest.fn(async (path: string) => ({
    exists: path in mockFiles,
  })),
  deleteAsync: jest.fn(async (path: string) => {
    delete mockFiles[path];
  }),
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (key: string) => mockKeys[key] ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockKeys[key] = value;
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    delete mockKeys[key];
  }),
}));

function deferred() {
  let resolve = () => undefined as void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const documents = [
  mailToTitleIndexDocument({ id: "m1", subject: "Private fixture" }),
];

describe("native title index storage lifecycle", () => {
  beforeEach(async () => {
    await closeSessionData();
    activateSessionData("u1");
    await setNativeTitleIndexEnabled(true);
    jest.clearAllMocks();
  });

  it("keeps the index out of phone backups and removes the copy older versions left there", async () => {
    mockFiles["file:///documents/solace-private-title-index.json"] = "old";
    expect(await loadNativeTitleIndex("u1")).toEqual([]);
    await saveNativeTitleIndex({ accountId: "u1", documents });
    expect(Object.keys(mockFiles)).toEqual([
      "file:///cache/solace-private-title-index.json",
    ]);
  });

  it("rebuilds an index an earlier version wrote as text", async () => {
    await saveNativeTitleIndex({ accountId: "u1", documents });
    mockFiles["file:///cache/solace-private-title-index.json"] = new TextEncoder().encode('{"version":1,"algorithm":"AES-GCM"}');
    expect(await loadNativeTitleIndex("u1")).toEqual([]);
    expect(Object.keys(mockFiles)).toHaveLength(0);
    expect(await saveNativeTitleIndex({ accountId: "u1", documents })).toBe(true);
    expect(await loadNativeTitleIndex("u1")).toEqual(documents);
  });

  it("does not create a key for an absent read", async () => {
    expect(await loadNativeTitleIndex("u1")).toEqual([]);
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
  });

  it("removes a key whose creation was already in flight at close", async () => {
    const entered = deferred();
    const finish = deferred();
    jest
      .mocked(SecureStore.setItemAsync)
      .mockImplementationOnce(async (key, value) => {
        entered.resolve();
        await finish.promise;
        mockKeys[key] = value;
      });
    const write = saveNativeTitleIndex({ accountId: "u1", documents });
    await entered.promise;
    const closing = closeSessionData();
    finish.resolve();
    await Promise.all([write, closing]);
    expect(Object.keys(mockFiles)).toHaveLength(0);
    expect(SecureStore.deleteItemAsync).toHaveBeenCalled();
    expect(await loadNativeTitleIndex("u1")).toEqual([]);
  });

  it("waits for a physical write before removing its file", async () => {
    const entered = deferred();
    const finish = deferred();
    mockWrite.mockImplementationOnce(async (path, value) => {
        entered.resolve();
        await finish.promise;
        mockFiles[path] = value;
      });
    const write = saveNativeTitleIndex({ accountId: "u1", documents });
    await entered.promise;
    const closing = closeSessionData();
    finish.resolve();
    await Promise.all([write, closing]);
    expect(Object.keys(mockFiles)).toHaveLength(0);
  });

  it("rejects old collection after same-account sign-in and permits a new collection", async () => {
    const request = captureNativeTitleIndexRequest("u1");
    await closeSessionData();
    activateSessionData("u1");
    expect(
      await saveNativeTitleIndex({ accountId: "u1", documents, request }),
    ).toBe(false);
    expect(await saveNativeTitleIndex({ accountId: "u1", documents })).toBe(
      true,
    );
    expect(await loadNativeTitleIndex("u1")).toEqual(documents);
  });

  it("invalidates before waiting for disable persistence, then allows re-enable", async () => {
    const request = captureNativeTitleIndexRequest("u1");
    const disabling = setNativeTitleIndexEnabled(false);
    expect(request.isCurrent()).toBe(false);
    await disabling;
    expect(await saveNativeTitleIndex({ accountId: "u1", documents })).toBe(
      false,
    );
    await setNativeTitleIndexEnabled(true);
    expect(await saveNativeTitleIndex({ accountId: "u1", documents })).toBe(
      true,
    );
  });

  it("attempts key deletion after file deletion fails and retries cleanup before saving", async () => {
    await saveNativeTitleIndex({ accountId: "u1", documents });
    jest
      .mocked(FileSystem.deleteAsync)
      .mockRejectedValueOnce(new Error("disk busy"));
    await expect(closeSessionData()).rejects.toThrow(
      "Some local session data could not be removed. Cleanup will retry.",
    );
    activateSessionData("u1");
    expect(SecureStore.deleteItemAsync).toHaveBeenCalled();
    expect(await saveNativeTitleIndex({ accountId: "u1", documents })).toBe(
      true,
    );
    expect(await loadNativeTitleIndex("u1")).toEqual(documents);
  });
});
