import { describe, expect, it, jest } from "@jest/globals";
import { createMailboxNameMigration } from "../mail-mailbox-name-migration";
import type { MailboxNameCipher } from "../mail-mailbox-names";

function fixture() {
  let current = true;
  const cipher: MailboxNameCipher = {
    isCurrent: () => current,
    open: async (name) => name,
    seal: async (name) => `enc1.sealed.${name}`,
    inspect: async (name) =>
      name === "bad"
        ? { kind: "unreadable" }
        : { kind: name.startsWith("old-") ? "historical" : "current", name },
    withAad: () => cipher,
  };
  return {
    cipher,
    cancel: () => {
      current = false;
    },
  };
}

describe("historical folder name migration", () => {
  it("yields bounded pages, preserves IDs and roles, and chains state guards", async () => {
    const { cipher } = fixture();
    const writes: unknown[] = [];
    const yieldWork = jest.fn(async () => {});
    const migrate = createMailboxNameMigration(cipher, yieldWork);
    const folders = Array.from({ length: 70 }, (_, index) => ({
      id: `${index}`.padStart(3, "0"),
      name: `old-${index}`,
      role: null,
    }));
    const report = await migrate(
      [
        { id: "in", name: "old-Inbox", role: "inbox" },
        { id: "bad", name: "bad", role: null },
        ...folders,
      ],
      "s0",
      async (state, update) => {
        writes.push({ state, update });
        expect(Object.keys(update).length).toBeLessThanOrEqual(32);
        expect(
          Object.values(update).every(
            (patch) => Object.keys(patch).join() === "name",
          ),
        ).toBe(true);
        return `s${writes.length}`;
      },
    );
    expect(writes).toHaveLength(3);
    expect(writes[1]).toMatchObject({ state: "s1" });
    expect(yieldWork).toHaveBeenCalledTimes(2);
    expect(report).toMatchObject({ historical: 70, unreadable: 1, current: 0 });
  });

  it("does not write current, unreadable or role names and never writes an unreadable placeholder", async () => {
    const { cipher } = fixture();
    const write = jest.fn(async () => "s1");
    await createMailboxNameMigration(cipher)(
      [
        { id: "a", name: "current" },
        { id: "b", name: "bad" },
        { id: "c", name: "old-Inbox", role: "inbox" },
      ],
      "s0",
      write,
    );
    expect(write).not.toHaveBeenCalled();
  });

  it("stops on a competing rename and resumes beyond an unreadable leader", async () => {
    const { cipher } = fixture();
    const migrate = createMailboxNameMigration(cipher, async () => {});
    const folders = Array.from({ length: 40 }, (_, index) => ({
      id: `${index}`.padStart(3, "0"),
      name: `old-${index}`,
    }));
    const conflict = jest.fn(async () => null);
    await migrate(folders, "old-state", conflict);
    expect(conflict).toHaveBeenCalledTimes(1);
    const write = jest.fn(
      async (_state: string, _update: Record<string, { name: string }>) =>
        "new-state",
    );
    await migrate(folders, "fresh-state", write);
    expect(Object.keys(write.mock.calls[0]?.[1] ?? {})).toContain("032");
  });

  it("cancels after authentication and between yielded pages", async () => {
    const { cipher, cancel } = fixture();
    const write = jest.fn(async () => "s1");
    const migrate = createMailboxNameMigration(cipher, async () => {
      cancel();
    });
    const folders = Array.from({ length: 40 }, (_, index) => ({
      id: `${index}`,
      name: `old-${index}`,
    }));
    await migrate(folders, "s0", write);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("does not let malformed or oversized leaders starve a later historical folder", async () => {
    const { cipher } = fixture();
    const write = jest.fn(async (_state: string, _update: Record<string, { name: string }>) => "s1");
    const leaders = Array.from({ length: 40 }, (_, index) => ({
      id: `${index}`.padStart(3, "0"),
      name: index % 2 === 0 ? "bad" : "x".repeat(5000),
    }));
    const report = await createMailboxNameMigration(cipher, async () => {})([
      ...leaders, { id: "last", name: "old-last" },
    ], "s0", write);
    expect(report.unreadable).toBe(40);
    expect(write).toHaveBeenCalledTimes(1);
    expect(Object.keys(write.mock.calls[0]?.[1] ?? {})).toEqual(["last"]);
  });

  it("deduplicates competing runs in the same unlock", async () => {
    const { cipher } = fixture();
    const migrate = createMailboxNameMigration(cipher);
    const write = jest.fn(async () => "s1");
    const folders = [{ id: "a", name: "old-a" }];
    await Promise.all([
      migrate(folders, "s0", write),
      migrate(folders, "s0", write),
    ]);
    expect(write).toHaveBeenCalledTimes(1);
  });
});
