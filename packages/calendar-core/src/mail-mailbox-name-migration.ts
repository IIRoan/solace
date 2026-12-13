import { isCustomMailbox, type MailboxNameCipher } from "./mail-mailbox-names";

type Folder = { id: string; name: string; role?: string | null };
type NameUpdate = Record<string, { name: string }>;
type WriteNames = (
  ifInState: string,
  update: NameUpdate,
) => Promise<string | null>;

export type MailboxNameInventory = {
  current: number;
  historical: number;
  plaintext: number;
  unreadable: number;
};

const PAGE_RECORDS = 32;
const PAGE_BYTES = 64 * 1024;
const yieldToDevice = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 0));

/** A device-local cursor is traversal state, never evidence that historical dependencies are gone. */
export function createMailboxNameMigration(
  cipher: MailboxNameCipher,
  yieldWork: () => Promise<void> = yieldToDevice,
) {
  let afterId: string | null = null;
  let inflight: Promise<MailboxNameInventory> | null = null;
  const isCurrent = () => cipher.isCurrent?.() ?? true;

  async function traverse(
    folders: readonly Folder[],
    initialState: string,
    write: WriteNames,
  ) {
    const inventory: MailboxNameInventory = {
      current: 0,
      historical: 0,
      plaintext: 0,
      unreadable: 0,
    };
    if (!cipher.inspect || !isCurrent() || !initialState) return inventory;
    const ordered = folders
      .filter(isCustomMailbox)
      .slice()
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    // Rotate rather than discard earlier IDs so every finite snapshot gets a complete authenticated pass.
    const cursor = afterId;
    const pivot =
      cursor === null ? 0 : ordered.findIndex((folder) => folder.id > cursor);
    const start = pivot < 0 ? 0 : pivot;
    const pending = [...ordered.slice(start), ...ordered.slice(0, start)];
    let state = initialState;
    let index = 0;
    while (index < pending.length && isCurrent()) {
      const update: NameUpdate = {};
      let records = 0;
      let bytes = 0;
      while (
        index < pending.length &&
        records < PAGE_RECORDS &&
        bytes < PAGE_BYTES
      ) {
        const folder = pending[index];
        if (!folder || !isCurrent()) return inventory;
        const nameBytes = Math.min(folder.name.length * 3, PAGE_BYTES);
        if (records > 0 && bytes + nameBytes > PAGE_BYTES) break;
        const result =
          folder.name.length > 4096
            ? { kind: "unreadable" as const }
            : await cipher.inspect(folder.name);
        if (!isCurrent()) return inventory;
        inventory[result.kind] += 1;
        if (result.kind === "historical" || result.kind === "plaintext") {
          const name = await cipher.seal(result.name);
          if (!isCurrent()) return inventory;
          // The existing JMAP name ceiling must not turn a migration into a truncating rename.
          if (name.length <= 255) update[folder.id] = { name };
        }
        bytes += nameBytes;
        afterId = folder.id;
        index += 1;
        records += 1;
      }
      if (!isCurrent()) return inventory;
      if (Object.keys(update).length) {
        const nextState = await write(state, update);
        if (!isCurrent() || !nextState) return inventory;
        state = nextState;
      }
      if (index < pending.length) {
        await yieldWork();
        if (!isCurrent()) return inventory;
      }
    }
    afterId = null;
    return inventory;
  }

  return function migrate(
    folders: readonly Folder[],
    state: string,
    write: WriteNames,
  ) {
    if (inflight) return inflight;
    const run = traverse(folders, state, write).finally(() => {
      if (inflight === run) inflight = null;
    });
    inflight = run;
    return run;
  };
}
