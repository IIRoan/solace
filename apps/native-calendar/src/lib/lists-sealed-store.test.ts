import { clearSealedLists, openSealedLists, sealedListStore } from "./lists-sealed-store";

jest.mock("@workspace/logger", () => ({ createLogger: () => ({ warn: jest.fn() }) }));
jest.mock("expo-file-system", () => {
  const files = new Map<string, string>();
  const directories = new Set<string>(["file:///cache"]);
  const nameOf = (uri: string) => uri.slice(uri.lastIndexOf("/") + 1);
  class File {
    uri: string;
    name: string;
    constructor(parent: { uri: string } | string, name?: string) {
      this.uri = typeof parent === "string" ? parent : `${parent.uri}/${name}`;
      this.name = nameOf(this.uri);
    }
    get exists() {
      return files.has(this.uri);
    }
    create() {
      files.set(this.uri, "");
    }
    async write(text: string) {
      files.set(this.uri, text);
    }
    async text() {
      return files.get(this.uri) ?? "";
    }
    delete() {
      files.delete(this.uri);
    }
  }
  class Directory {
    uri: string;
    name: string;
    constructor(parent: { uri: string } | string, name?: string) {
      this.uri = typeof parent === "string" ? parent : `${parent.uri}/${name}`;
      this.name = nameOf(this.uri);
    }
    get exists() {
      return directories.has(this.uri);
    }
    create() {
      for (let at = this.uri; at.length > "file://".length; at = at.slice(0, at.lastIndexOf("/"))) directories.add(at);
    }
    delete() {
      for (const uri of [...files.keys()]) if (uri.startsWith(`${this.uri}/`)) files.delete(uri);
      for (const uri of [...directories]) if (uri === this.uri || uri.startsWith(`${this.uri}/`)) directories.delete(uri);
    }
    list() {
      const child = (uri: string) => uri.startsWith(`${this.uri}/`) && !uri.slice(this.uri.length + 1).includes("/");
      return [
        ...[...directories].filter(child).map((uri) => new Directory(uri)),
        ...[...files.keys()].filter(child).map((uri) => new File(uri)),
      ];
    }
  }
  return { File, Directory, Paths: { cache: new Directory("file:///cache") }, files };
});

const { files } = jest.requireMock<{ files: Map<string, string> }>("expo-file-system");

const row = (id: string) => ({
  id,
  shareId: null,
  encryptedContent: `sealed:${id}`,
  encryptionKeyVersion: 1,
  createdAt: "2026-12-06T12:00:00.000Z",
  updatedAt: "2026-12-06T12:00:00.000Z",
});

describe("kept Lists ideas", () => {
  it("keeps changed ideas, forgets removed ones and other accounts' copies, and clears at sign-out", async () => {
    openSealedLists("other_user");
    const other = sealedListStore("other_user");
    await other?.keep(["a1"], [row("a1")]);
    openSealedLists("user_1");
    const store = sealedListStore("user_1");
    await store?.keep(["a1", "b2"], [row("a1"), row("b2")]);
    await store?.keep(["b2"], []);

    expect(await store?.read()).toEqual([row("b2")]);
    expect([...files.keys()]).toEqual(["file:///cache/lists/user_1/b2.json"]);
    expect(sealedListStore("../escape")).toBeUndefined();

    await clearSealedLists();
    expect(await store?.read()).toEqual([]);
    expect(files.size).toBe(0);
  });

  it("refuses a late response after sign-out and after another account starts", async () => {
    openSealedLists("user_1");
    const old = sealedListStore("user_1");
    await clearSealedLists();
    await old?.keep(["a1"], [row("a1")]);
    expect(files.size).toBe(0);
    expect(sealedListStore("user_1")).toBeUndefined();
    openSealedLists("other_user");
    const next = sealedListStore("other_user");
    await next?.keep(["b2"], [row("b2")]);
    await old?.keep(["a1"], [row("a1")]);
    expect(await next?.read()).toEqual([row("b2")]);
    expect([...files.keys()]).toEqual(["file:///cache/lists/other_user/b2.json"]);
    await clearSealedLists();
  });
});
