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

  it("times out stuck requests and clears pending entries", async () => {
    const client = new MailCryptoWorkerClient(
      () =>
        new MockWorker(new URL("https://example.com/mail-crypto.worker.ts"), {
          type: "module",
        }) as unknown as Worker,
      { requestTimeoutMs: 25 },
    );

    const request = client.decryptMessage({
      armoredMessage: "ciphertext",
    });
    const worker = spawnedWorker(0);

    jest.advanceTimersByTime(25);

    await expect(request).rejects.toThrow(
      "Mail crypto worker request timed out after 25ms.",
    );
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(
      (client as unknown as { pending: Map<number, unknown> }).pending.size,
    ).toBe(0);
  });
});
