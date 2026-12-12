import { Directory, File, Paths } from "expo-file-system";
import type { SealedListStore } from "@workspace/calendar-client/use-lists";
import { createLogger } from "@workspace/logger";

const LISTS_DIRECTORY = "lists";
const IDEA_FILE = /^([0-9a-f]{1,64})\.json$/;
const ACCOUNT_FOLDER = /^[A-Za-z0-9_-]{1,64}$/;

const log = createLogger("native:lists-store");
let generation = 0;
let account: string | null = null;

export function openSealedLists(userId: string): void {
  generation++;
  account = userId;
}

function listsRoot(): Directory {
  return new Directory(Paths.cache, LISTS_DIRECTORY);
}

function ideaFiles(directory: Directory): { file: File; id: string }[] {
  return directory.list().flatMap((entry) => {
    if (!(entry instanceof File)) return [];
    const id = IDEA_FILE.exec(entry.name)?.[1];
    return id ? [{ file: entry, id }] : [];
  });
}

/** The board's ideas exactly as the server sealed them, one file each in this account's cache folder; undefined for an id unfit for a folder name. */
export function sealedListStore(userId: string): SealedListStore | undefined {
  if (!ACCOUNT_FOLDER.test(userId) || account !== userId) return undefined;
  const opened = generation;
  const directory = new Directory(listsRoot(), userId);
  return {
    async read() {
      if (!directory.exists) return [];
      return Promise.all(
        ideaFiles(directory).map(({ file }) =>
          file.text().then((text): unknown => JSON.parse(text)).catch(() => null),
        ),
      );
    },
    async keep(ids, changed) {
      if (opened !== generation || account !== userId) return;
      // Another account's copy is left only when its sign-out never ran here.
      for (const entry of listsRoot().exists ? listsRoot().list() : []) {
        if (entry instanceof Directory && entry.name !== userId) entry.delete();
      }
      directory.create({ intermediates: true, idempotent: true });
      await Promise.all(
        changed.flatMap((item) => {
          if (!IDEA_FILE.test(`${item.id}.json`)) return [];
          const file = new File(directory, `${item.id}.json`);
          file.create({ overwrite: true });
          return [file.write(JSON.stringify(item))];
        }),
      );
      if (opened !== generation || account !== userId) return;
      const live = new Set(ids);
      for (const { file, id } of ideaFiles(directory)) if (!live.has(id)) file.delete();
    },
  };
}

/** Deletes every account's kept ideas; logs instead of throwing so sign-out never stalls on it. */
export async function clearSealedLists(): Promise<void> {
  generation++;
  account = null;
  try {
    const root = listsRoot();
    if (root.exists) root.delete();
  } catch (error) {
    log.warn("Could not clear the kept Lists ideas", {
      errorName: error instanceof Error ? error.name : typeof error,
    });
  }
}
