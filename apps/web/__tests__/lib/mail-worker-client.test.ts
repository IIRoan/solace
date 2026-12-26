/** @jest-environment jsdom */

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";

import { MailServerError } from "@workspace/calendar-core";
import { MailCryptoWorkerClient } from "@/lib/mail/worker-client-core";

type WorkerHandler<T = unknown> = ((event: T) => void) | null;

class MockWorker {
  static instances: MockWorker[] = [];

  public onmessage: WorkerHandler<
    MessageEvent<{ requestId: number; payload?: unknown; error?: string }>
  > = null;
  public onerror: WorkerHandler<ErrorEvent> = null;
  public onmessageerror: WorkerHandler<Event> = null;
  public readonly postMessage = jest.fn();
  public readonly terminate = jest.fn();

  constructor(
    public readonly url: URL,
    public readonly options: WorkerOptions,
  ) {
    MockWorker.instances.push(this);
  }

  emitMessage(data: { requestId: number; payload?: unknown; error?: string }) {
    this.onmessage?.({ data } as MessageEvent<typeof data>);
  }

  emitError(message = "Worker failed") {
    this.onerror?.({
      message,
      preventDefault: jest.fn(),
    } as unknown as ErrorEvent);
  }
}

function spawnedWorker(index: number): MockWorker {
  const worker = MockWorker.instances[index];
  if (!worker) throw new Error(`Worker ${index} was not spawned`);
  return worker;
}

describe("MailCryptoWorkerClient", () => {
  it("ends in-flight crypto and terminates its worker synchronously on session disposal", async () => {
    const worker: Worker = {
      onmessage: null, onmessageerror: null, onerror: null,
      postMessage: jest.fn(), terminate: jest.fn(),
      addEventListener: jest.fn(), removeEventListener: jest.fn(), dispatchEvent: () => true,
    };
    const client = new MailCryptoWorkerClient(() => worker);
    const pending = client.decryptMessage({ armoredMessage: "synthetic ciphertext" });
    const rejected = expect(pending).rejects.toThrow("session ended");
    client.dispose();
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(client.getVerificationContext()).toBeNull();
    await rejected;
  });

  beforeEach(() => {
    MockWorker.instances = [];
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("starts one worker early, which the first request then uses", () => {
    const client = new MailCryptoWorkerClient(
      () =>
        new MockWorker(new URL("https://example.com/mail-crypto.worker.ts"), {
          type: "module",
        }) as unknown as Worker,
    );
    client.warm();
    client.warm();
    expect(MockWorker.instances).toHaveLength(1);
    client.decryptMessage({ armoredMessage: "synthetic ciphertext" }).catch(() => undefined);
    expect(MockWorker.instances).toHaveLength(1);
    expect(spawnedWorker(0).postMessage).toHaveBeenCalledTimes(1);
    client.dispose();
    expect(spawnedWorker(0).terminate).toHaveBeenCalledTimes(1);

    const unavailable = new MailCryptoWorkerClient(() => {
      throw new Error("Web Workers are not available in this runtime.");
    });
    expect(() => unavailable.warm()).not.toThrow();
  });

  it("terminates a failed worker and spawns a fresh one for the next request", async () => {
    const client = new MailCryptoWorkerClient(
      () =>
        new MockWorker(new URL("https://example.com/mail-crypto.worker.ts"), {
          type: "module",
        }) as unknown as Worker,
      { requestTimeoutMs: 1_000 },
    );

    const firstRequest = client.generateKeyPair({
      name: "Alice",
      email: "alice@solace.onl",
      privateKeyPassphrase: "hunter2",
    });
    const firstWorker = spawnedWorker(0);

    firstWorker.emitError("Mail crypto worker failed.");

    await expect(firstRequest).rejects.toThrow("Mail crypto worker failed.");
    await expect(firstRequest).rejects.toBeInstanceOf(MailServerError);
    expect(firstWorker.terminate).toHaveBeenCalledTimes(1);

    const secondRequest = client.generateKeyPair({
      name: "Bob",
      email: "bob@solace.onl",
      privateKeyPassphrase: "hunter2",
    });
    const secondWorker = spawnedWorker(1);

    expect(secondWorker).not.toBe(firstWorker);

    secondWorker.emitMessage({
      requestId: 2,
      payload: {
        publicKeyArmored: "public",
        privateKeyArmored: "private",
        fingerprint: "ABCD",
      },
    });

    await expect(secondRequest).resolves.toEqual({
      publicKeyArmored: "public",
      privateKeyArmored: "private",
      fingerprint: "ABCD",
    });
  });

  const vault = { privateKeyArmored: "private", privateKeyPassphrase: "secret", publicKeyArmored: "public", ownerUserId: "user-1" };
  const loads = (worker: MockWorker) =>
    worker.postMessage.mock.calls.filter(([message]) => (message as { type: string }).type === "LOAD_ACTIVE_VAULT");
  async function openClient(options?: { requestTimeoutMs?: number }) {
    const client = new MailCryptoWorkerClient(
      () => new MockWorker(new URL("https://example.com/mail-crypto.worker.ts"), { type: "module" }) as unknown as Worker,
      options,
    );
    const loading = client.loadVault(vault);
    spawnedWorker(0).emitMessage({ requestId: 1, payload: { fingerprint: "ABCD" } });
    await loading;
    return client;
  }

  it("rejects only the request that timed out and keeps the vault open for the others", async () => {
    const client = await openClient({ requestTimeoutMs: 25 });
    const worker = spawnedWorker(0);
    const context = client.getVerificationContext();
    const stuck = client.decryptMessage({ armoredMessage: "stuck" });
    const rejected = expect(stuck).rejects.toThrow("Mail crypto worker request timed out after 25ms.");
    jest.advanceTimersByTime(24);
    const other = client.decryptMessage({ armoredMessage: "other" });
    jest.advanceTimersByTime(1);
    await rejected;
    worker.emitMessage({ requestId: 2, payload: { plaintext: "late" } });
    worker.emitMessage({ requestId: 3, payload: { plaintext: "other" } });
    await expect(other).resolves.toEqual({ plaintext: "other" });
    expect(worker.terminate).not.toHaveBeenCalled();
    expect(client.getVerificationContext()).toBe(context);
  });

  it("opens the vault again in the worker that replaces a crashed one, once", async () => {
    const client = await openClient();
    const pending = client.decryptMessage({ armoredMessage: "ciphertext" });
    const rejected = expect(pending).rejects.toThrow("Worker failed");
    spawnedWorker(0).emitError();
    await rejected;
    expect(client.getVerificationContext()).toBeNull();
    expect(loads(spawnedWorker(1))).toHaveLength(1);
    spawnedWorker(0).emitError();
    spawnedWorker(1).emitMessage({ requestId: 3, payload: { fingerprint: "ABCD" } });
    await Promise.resolve();
    await Promise.resolve();
    expect(client.getVerificationContext()).toMatchObject({ fingerprint: "ABCD", ownerUserId: "user-1" });

    spawnedWorker(1).emitError();
    spawnedWorker(2).emitError();
    await Promise.resolve();
    expect(MockWorker.instances).toHaveLength(3);
  });

  it("does not open the vault again after it was cleared", async () => {
    const client = await openClient();
    client.clear().catch(() => undefined);
    spawnedWorker(0).emitError();
    await Promise.resolve();
    expect(MockWorker.instances).toHaveLength(1);
  });
});
