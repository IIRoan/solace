import {
  MAIL_TRUST_MAX_CIPHERTEXT_LENGTH,
  MAIL_TRUST_MAX_RECORDS,
  MailTrustBlockedError,
  mailTrustIndexSchema,
  mailTrustPinSchema,
  mailTrustQueryKeys,
  mailTrustSignerSchema,
  newClientEntityId,
  type MailTrustIndex,
  type MailTrustReference,
  normalizeEmailAddress,
  normalizeMailTrustAddress,
  observeMailTrustPin,
  parseRecipientString,
  parseMailTrustState,
  runTasksWithConcurrencyLimit,
  type MailTrustInspectedKey,
  type MailTrustObservedKey,
  type MailSenderVerification,
  type MailTrustProblem,
  type MailTrustReviewAction,
  type MailTrustState,
  type MailTrustPin,
} from "@workspace/calendar-core";
import * as z from "@workspace/calendar-core/zod";
import type { Schema } from "@workspace/api-contracts";
import type { QueryClient } from "@tanstack/react-query";
import { parseEncryptedJsonPayload } from "@workspace/e2ee";
import type { HttpClient } from "./http-client";

const mailTrustResponseSchema = z
  .object({
    encryptedTrust: z.string().max(MAIL_TRUST_MAX_CIPHERTEXT_LENGTH).nullable(),
  })
  .strict();
export type MailTrustResponse = Schema<"MailTrust">;
export type PutMailTrustRequest = Schema<"PutMailTrustRequest">;
function parseMailTrustResponse(value: unknown): MailTrustResponse {
  const parsed = mailTrustResponseSchema.parse(value);
  return { encryptedTrust: parsed.encryptedTrust };
}

export class MailTrustApiService {
  constructor(
    private readonly client: HttpClient,
    private readonly isCurrent: () => boolean,
  ) {}
  forAccount(
    accountId: string,
    queries: QueryClient,
  ): Pick<MailTrustClientOptions, "read" | "readRecord" | "write"> {
    const key = mailTrustQueryKeys.account(accountId);
    return {
      read: (fresh) =>
        queries.fetchQuery({
          queryKey: key,
          queryFn: () => this.get(),
          staleTime: fresh ? 0 : 60_000,
          retry: false,
        }),
      readRecord: (recordId) =>
        queries.fetchQuery({
          queryKey: mailTrustQueryKeys.record(accountId, recordId),
          queryFn: () => this.readRecord(recordId),
          // A new version gets a new id. Only ciphertext lives in this cache.
          staleTime: Infinity,
          retry: false,
        }),
      write: async (body) => {
        const response = await this.put(body);
        if (!this.isCurrent()) throw new Error("Mail encryption session changed.");
        queries.setQueryData(key, response);
        return response;
      },
    };
  }
  private requestOptions() {
    return {
      retries: 0,
      isCurrent: this.isCurrent,
    };
  }
  async get(): Promise<MailTrustResponse> {
    return parseMailTrustResponse(
      await this.client.get("/api/mail/trust", this.requestOptions()),
    );
  }
  async readRecord(recordId: string): Promise<string> {
    const body: Schema<"GetMailTrustRecordRequest"> = { recordId };
    const response = await this.client.post("/api/mail/trust/record", {
      body,
      ...this.requestOptions(),
    });
    return z.object({
      encryptedRecord: z.string().min(1).max(MAIL_TRUST_MAX_CIPHERTEXT_LENGTH),
    }).strict().parse(response).encryptedRecord;
  }
  async put(body: PutMailTrustRequest): Promise<MailTrustResponse> {
    return parseMailTrustResponse(
      await this.client.put("/api/mail/trust", {
        body,
        ...this.requestOptions(),
      }),
    );
  }
}

export type MailTrustClientOptions = {
  accountId: string;
  isCurrent: () => boolean;
  read: (fresh?: boolean) => Promise<MailTrustResponse>;
  readRecord: (recordId: string) => Promise<string>;
  write: (body: PutMailTrustRequest) => Promise<MailTrustResponse>;
  encryptJson: (value: unknown, aad: string) => Promise<string>;
  decryptJson: (encrypted: string, aad: string) => Promise<unknown>;
  readAnchor: () => Promise<number | null>;
  markEstablished: (revision: number) => Promise<void>;
  inspectKey: (
    armored: string,
    knownArmored?: string,
    purpose?: "send" | "verify" | "saved_signer",
    certifiedAddress?: string,
  ) => Promise<MailTrustInspectedKey>;
  now?: () => string;
};

type OpenedTrust = { state: MailTrustIndex | MailTrustState; encryptedTrust: string | null };
type TrustRecord = MailTrustObservedKey & { email: string };
type PendingTrust = {
  version: 1 | 2 | 3;
  revision: number;
  pins: (MailTrustReference | MailTrustPin)[];
  externalSigners?: (MailTrustReference | TrustRecord)[];
};

/** One conditional write moves about this much ciphertext, so a large history stays inside the API's body limit. */
const RESEAL_BYTES = 1_000_000;

/** Only the first account key wrote this version; everything newer opens with the current one alone. */
function needsRetiredKey(ciphertext: string): boolean {
  return parseEncryptedJsonPayload(ciphertext)?.version === 1;
}

function emptyTrustIndex(revision: number): MailTrustIndex {
  return { version: 3, revision, pins: [], externalSigners: [] };
}

class MissingTrustRecord extends MailTrustBlockedError {}

// Another device can retire an immutable record before this device's cached index expires.
async function retryMissingRecord<T>(read: (fresh: boolean) => Promise<T>): Promise<T> {
  try {
    return await read(false);
  } catch (error) {
    if (!(error instanceof MissingTrustRecord)) throw error;
    return read(true);
  }
}

function isTrustConflict(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "statusCode" in error && error.statusCode === 409);
}

function openTrustCiphertext(ciphertext: string): string {
  const match = /^mt([0-9]+)\./.exec(ciphertext);
  if (match && Number(match[1]) > 1)
    throw new MailTrustBlockedError({ kind: "update_required" });
  if (!ciphertext.startsWith("mt1."))
    throw new MailTrustBlockedError({ kind: "unavailable" });
  return ciphertext.slice(4);
}

export class MailTrustClient {
  private tail: Promise<unknown> = Promise.resolve();
  private readonly aad: string;
  private highestRevision: number | null = null;
  private localAnchorAvailable = true;
  private openedState: {
    ciphertext: string;
    state: MailTrustState | MailTrustIndex;
  } | null = null;
  constructor(private readonly options: MailTrustClientOptions) {
    this.aad = `mail-trust:v1:${options.accountId}`;
  }
  private assertCurrent() {
    if (!this.options.isCurrent())
      throw new Error("Mail encryption session changed.");
  }
  private async checked<T>(operation: () => Promise<T>): Promise<T> {
    this.assertCurrent();
    const result = await operation();
    this.assertCurrent();
    return result;
  }
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation);
    this.tail = result.catch(() => undefined);
    return result;
  }
  private async readRaw(fresh = false): Promise<MailTrustResponse> {
    try {
      return parseMailTrustResponse(
        await this.checked(() => this.options.read(fresh)),
      );
    } catch (error: unknown) {
      this.assertCurrent();
      if (error instanceof MailTrustBlockedError) throw error;
      throw new MailTrustBlockedError({ kind: "unavailable" });
    }
  }
  private async readHighestRevision(): Promise<number | null> {
    try {
      const saved = await this.checked(this.options.readAnchor);
      if (saved !== null)
        this.highestRevision = Math.max(this.highestRevision ?? 0, saved);
      this.localAnchorAvailable = true;
    } catch {
      this.assertCurrent();
      this.localAnchorAvailable = false;
    }
    return this.highestRevision;
  }
  private async rememberRevision(revision: number): Promise<void> {
    if (this.highestRevision !== null && revision < this.highestRevision)
      throw new MailTrustBlockedError({ kind: "rollback" });
    this.highestRevision = Math.max(this.highestRevision ?? 0, revision);
    try {
      await this.checked(() =>
        this.options.markEstablished(this.highestRevision ?? revision),
      );
      this.localAnchorAvailable = true;
    } catch (error: unknown) {
      this.assertCurrent();
      this.localAnchorAvailable = false;
      if (error instanceof MailTrustBlockedError) throw error;
    }
  }
  /** Every lookup reads the same history until it changes, so the last ciphertext opened is kept with what it held. */
  private async decryptState(ciphertext: string): Promise<MailTrustState | MailTrustIndex> {
    if (this.openedState?.ciphertext === ciphertext) {
      this.assertCurrent();
      return this.openedState.state;
    }
    const state = await this.parseState(ciphertext);
    this.openedState = { ciphertext, state };
    return state;
  }
  private async parseState(ciphertext: string): Promise<MailTrustState | MailTrustIndex> {
    const value = await this.checked(() =>
      this.options.decryptJson(openTrustCiphertext(ciphertext), this.aad),
    );
    if (value && typeof value === "object" && "version" in value && value.version === 3) {
      const index = mailTrustIndexSchema.safeParse(value);
      if (!index.success) throw new MailTrustBlockedError({ kind: "unavailable" });
      return index.data;
    }
    return parseMailTrustState(value);
  }
  private recordAad(kind: "pin" | "signer", recordId: string): string {
    return `mail-trust-record:v1:${this.options.accountId}:${kind}:${recordId}`;
  }
  private async readRecord(ref: MailTrustReference | MailTrustPin, kind: "pin"): Promise<MailTrustPin>;
  private async readRecord(ref: MailTrustReference | TrustRecord, kind: "signer"): Promise<TrustRecord>;
  private async readRecord(ref: MailTrustReference | TrustRecord, kind: "pin" | "signer") {
    if (!("recordId" in ref)) return ref;
    let value: unknown;
    try {
      const ciphertext = await this.checked(() => this.options.readRecord(ref.recordId));
      value = await this.checked(() =>
        this.options.decryptJson(ciphertext, this.recordAad(kind, ref.recordId)),
      );
    } catch (error) {
      this.assertCurrent();
      if (error && typeof error === "object" && "statusCode" in error && error.statusCode === 404)
        throw new MissingTrustRecord({ kind: "unavailable", email: ref.email });
      throw new MailTrustBlockedError({ kind: "unavailable", email: ref.email });
    }
    const parsed = kind === "pin" ? mailTrustPinSchema.safeParse(value) : mailTrustSignerSchema.safeParse(value);
    if (!parsed.success || parsed.data.email !== ref.email || parsed.data.fingerprint !== ref.fingerprint)
      throw new MailTrustBlockedError({ kind: "unavailable", email: ref.email });
    return parsed.data;
  }
  private async open(fresh = false): Promise<OpenedTrust> {
    // Another tab can advance the anchor during the request, so read it after the response.
    const { encryptedTrust, highest } = await this.readRaw(fresh).then(async ({ encryptedTrust }) => ({
      encryptedTrust,
      highest: await this.readHighestRevision(),
    }));
    try {
      if (encryptedTrust === null) {
        if (highest !== null)
          throw new MailTrustBlockedError({ kind: "missing" });
        return { state: emptyTrustIndex(0), encryptedTrust };
      }
      const state = await this.decryptState(encryptedTrust);
      if (highest !== null && state.revision < highest)
        throw new MailTrustBlockedError({ kind: "rollback" });
      await this.rememberRevision(state.revision);
      return { state, encryptedTrust };
    } catch (error: unknown) {
      this.assertCurrent();
      const problem: MailTrustProblem =
        error instanceof MailTrustBlockedError
          ? error.problem
          : { kind: "unavailable" };
      if (!fresh && (problem.kind === "missing" || problem.kind === "rollback"))
        return this.open(true);
      throw new MailTrustBlockedError({
        ...problem,
        expectedEncryptedTrust: encryptedTrust,
        resetAllowed: problem.kind !== "update_required" && problem.resetAllowed !== false,
      });
    }
  }
  private async inspectSavedPin(
    pin: MailTrustPin,
  ): Promise<MailTrustObservedKey> {
    try {
      const key = await this.checked(() =>
        this.options.inspectKey(pin.publicKeyArmored, undefined, "verify"),
      );
      if (key.fingerprint !== pin.fingerprint)
        throw new Error("Invalid saved key.");
      return key;
    } catch {
      this.assertCurrent();
      throw new MailTrustBlockedError({
        kind: "unavailable",
        email: pin.email,
        resetAllowed: true,
      });
    }
  }
  private async verificationPin(email: string) {
    return retryMissingRecord(async (fresh) => {
      const { state } = await this.open(fresh);
      const ref = state.pins.find((candidate) => candidate.email === email);
      if (!ref) return undefined;
      const pin = await this.readRecord(ref, "pin");
      return { pin, key: await this.inspectSavedPin(pin) };
    });
  }
  /** Whether this device saved a key for any of these addresses; such a correspondent is never treated as outside Solace. */
  async hasSavedKey(emails: readonly string[]): Promise<boolean> {
    const addresses = new Set(
      emails.map((email) =>
        normalizeEmailAddress(parseRecipientString(email).email),
      ),
    );
    const { state } = await this.open();
    return state.pins.some((pin) => addresses.has(pin.email));
  }
  async lookupVerificationKey(emailInput: string): Promise<string | undefined> {
    const saved = await this.verificationPin(
      normalizeMailTrustAddress(emailInput),
    );
    return saved && savedHistory(saved.pin, saved.key);
  }
  /** Unsigned mail needs only the index, never a public key or a directory lookup. */
  async hasExternalSigner(emailInput: string): Promise<boolean> {
    const email = normalizeMailTrustAddress(emailInput);
    const { state } = await this.open();
    return this.localAnchorAvailable && Boolean(state.externalSigners?.some((key) => key.email === email));
  }
  /** Outside senders have no directory lookup. Opening mail never saves an attached key. */
  async verifyExternalSender(
    emailInput: string,
    review?: (problem: MailTrustProblem) => Promise<MailTrustReviewAction>,
  ): Promise<MailSenderVerification> {
    const email = normalizeMailTrustAddress(emailInput);
    const offer = review
      ? { reviewAttachedKey: (key: MailTrustObservedKey) => this.reviewExternalSigner(email, key, review) }
      : {};
    return retryMissingRecord<MailSenderVerification>(async (fresh) => {
      let state: MailTrustIndex | MailTrustState;
      try {
        ({ state } = await this.open(fresh));
      } catch (error) {
        this.assertCurrent();
        // Review can survive a lookup outage because approval checks fresh history before writing.
        if (!(error instanceof MailTrustBlockedError) || error.problem.kind !== "unavailable" ||
            error.problem.expectedEncryptedTrust !== undefined) throw error;
        return { senderKeyTrustState: { kind: "unavailable", reason: "history" }, ...offer };
      }
      const saved = state.externalSigners?.find((key) => key.email === email);
      if (!saved) return {
        senderKeyTrustState: { kind: "not_applicable" },
        ...(!state.pins.some((pin) => pin.email === email) ? offer : {}),
      };
      const signer = await this.readRecord(saved, "signer");
      const key = await this.checkExternalSigner(email, signer, "saved_signer");
      const previous = { fingerprint: saved.fingerprint, revision: state.revision };
      return {
        senderPublicKeyArmored: key.publicKeyArmored,
        ...(review ? { reviewReplacement: (next: MailTrustObservedKey) =>
          this.reviewExternalSigner(email, next, review, previous) } : {}),
        senderKeyTrustState: this.localAnchorAvailable ? { kind: "pinned" } : { kind: "unavailable", reason: "local" },
      };
    });
  }
  private async checkExternalSigner(
    email: string,
    offered: MailTrustObservedKey,
    purpose: "verify" | "saved_signer" = "verify",
    known?: string,
  ) {
    const key = await this.checked(() => this.options.inspectKey(offered.publicKeyArmored, known, purpose, email));
    if (key.fingerprint !== offered.fingerprint)
      throw new MailTrustBlockedError({ kind: "review_changed", email });
    return { email, fingerprint: key.fingerprint, publicKeyArmored: key.publicKeyArmored };
  }
  async reviewExternalSigner(
    emailInput: string,
    offered: MailTrustObservedKey,
    review: (problem: MailTrustProblem) => Promise<MailTrustReviewAction>,
    previous?: { fingerprint: string; revision: number },
  ): Promise<boolean> {
    const email = normalizeMailTrustAddress(emailInput);
    const { fingerprint, publicKeyArmored } = offered;
    const action = await this.checked(() => review({
      kind: "trust_signer", email, newFingerprint: fingerprint, oldFingerprint: previous?.fingerprint,
    }));
    if (action !== "approve") return false;
    return this.enqueue(async () => {
      const { state, encryptedTrust } = await this.open(true);
      const signers = state.externalSigners ?? [];
      const saved = signers.find((key) => key.email === email);
      if (state.pins.some((pin) => pin.email === email) || saved?.fingerprint !== previous?.fingerprint ||
          (previous && state.revision !== previous.revision))
        throw new MailTrustBlockedError({ kind: "review_changed", email });
      if (!saved && signers.length >= MAIL_TRUST_MAX_RECORDS)
        throw new MailTrustBlockedError({ kind: "capacity", email });
      const known = saved?.fingerprint === fingerprint ? (await this.readRecord(saved, "signer")).publicKeyArmored : undefined;
      const signer = await this.checkExternalSigner(email, { fingerprint, publicKeyArmored }, "verify", known);
      const externalSigners = [...signers.filter((item) => item.email !== email), signer];
      try {
        await this.save({ ...state, externalSigners }, encryptedTrust);
      } catch (error: unknown) {
        this.assertCurrent();
        if (isTrustConflict(error))
          throw new MailTrustBlockedError({ kind: "review_changed", email });
        throw error;
      }
      return true;
    });
  }
  // Split older histories in the same conditional write as the user's change, reusing immutable records by id.
  private async save(
    state: PendingTrust,
    expectedEncryptedTrust: string | null,
    revision = state.revision + 1,
  ): Promise<void> {
    const records: PutMailTrustRequest["records"] = [];
    const reference = async (kind: "pin" | "signer", key: TrustRecord | MailTrustReference) => {
      if ("recordId" in key) {
        records.push({ recordId: key.recordId });
        return key;
      }
      const recordId = newClientEntityId();
      const encryptedRecord = await this.checked(() =>
        this.options.encryptJson(key, this.recordAad(kind, recordId)),
      );
      if (!encryptedRecord || encryptedRecord.length > MAIL_TRUST_MAX_CIPHERTEXT_LENGTH)
        throw new MailTrustBlockedError({ kind: "capacity", email: key.email });
      records.push({ recordId, encryptedRecord });
      return { recordId, email: key.email, fingerprint: key.fingerprint };
    };
    // Bound the number of OpenPGP keys in memory during the one-time conversion on mobile.
    const [pins, externalSigners] = await Promise.all([
      runTasksWithConcurrencyLimit(state.pins.map((pin) => async () => {
        // A re-seal changes no key, so one that no longer reads moves along as it is.
        if (revision !== state.revision && state.version !== 3 && !("recordId" in pin)) await this.inspectSavedPin(pin);
        return reference("pin", pin);
      }), 2),
      runTasksWithConcurrencyLimit((state.externalSigners ?? []).map((signer) =>
        () => reference("signer", signer)
      ), 2),
    ]);
    const next = mailTrustIndexSchema.parse({ version: 3, revision, pins, externalSigners });
    const encryptedTrust = `mt1.${await this.checked(() => this.options.encryptJson(next, this.aad))}`;
    if (encryptedTrust.length <= 4 || encryptedTrust.length > MAIL_TRUST_MAX_CIPHERTEXT_LENGTH)
      throw new MailTrustBlockedError({ kind: "capacity" });
    const response = await this.checked(() => this.options.write({ encryptedTrust, expectedEncryptedTrust, records }));
    if (response.encryptedTrust !== encryptedTrust)
      throw new MailTrustBlockedError({ kind: "unavailable" });
    await this.rememberRevision(next.revision);
  }
  /** Moves saved keys off the retired account key at the same revision, so a restored older history never passes for a newer one. */
  resealHistory(): Promise<void> {
    return this.enqueue(async () => {
      // A session that only holds the retired key would write the same version again without end.
      if (needsRetiredKey(await this.checked(() => this.options.encryptJson(null, this.aad)))) return;
      for (;;) {
        const { state, encryptedTrust } = await this.open(true);
        // A device that cannot read its revision mark cannot tell a rollback, so it leaves the history as it is.
        if (encryptedTrust === null || !this.localAnchorAvailable) return;
        const history: PendingTrust = state;
        let bytes = 0;
        const move = async <T extends MailTrustReference | TrustRecord>(ref: T, open: () => Promise<T>): Promise<T> => {
          if (!("recordId" in ref) || bytes >= RESEAL_BYTES) return ref;
          const ciphertext = await this.checked(() => this.options.readRecord(ref.recordId));
          if (!needsRetiredKey(ciphertext)) return ref;
          const opened = await open().catch((error: unknown) => {
            this.assertCurrent();
            if (error instanceof MissingTrustRecord) throw error;
            return null;
          });
          // A record that does not open keeps its key and takes no room from the others.
          if (opened === null || bytes >= RESEAL_BYTES) return ref;
          bytes += ciphertext.length;
          return opened;
        };
        // A message waiting to be sent stands behind this pass, so records are read several at a time.
        const [pins, externalSigners] = await Promise.all([
          runTasksWithConcurrencyLimit(history.pins.map((pin) =>
            () => move(pin, () => this.readRecord(pin, "pin"))
          ), 4),
          runTasksWithConcurrencyLimit((history.externalSigners ?? []).map((signer) =>
            () => move(signer, () => this.readRecord(signer, "signer"))
          ), 4),
        ]);
        if (bytes === 0 && !needsRetiredKey(openTrustCiphertext(encryptedTrust))) return;
        await this.save({ ...history, pins, externalSigners }, encryptedTrust, history.revision);
      }
    });
  }
  /** Opening the history renews this device's revision mark, also when another device already moved the history itself. */
  async renewRevisionMark(): Promise<void> {
    await this.open();
  }
  async verifySender(
    email: string,
    lookupDirectory: () => Promise<string>,
  ): Promise<MailSenderVerification> {
    const address = normalizeMailTrustAddress(email);
    let saved: { pin: MailTrustPin; key: MailTrustObservedKey } | undefined;
    try {
      saved = await this.verificationPin(address);
    } catch (error: unknown) {
      this.assertCurrent();
      if (!(error instanceof MailTrustBlockedError)) throw error;
      const kind = error.problem.kind;
      return {
        senderKeyTrustState:
          kind === "missing" ||
          kind === "rollback" ||
          kind === "update_required"
            ? { kind }
            : { kind: "unavailable", reason: "history" },
      };
    }
    // A first-contact sender is checked against its published key; only sending saves a key.
    if (!saved) {
      const published = await this.checked(lookupDirectory)
        .then((armored) =>
          this.checked(() => this.options.inspectKey(armored, undefined, "send", address)),
        )
        .catch(() => {
          this.assertCurrent();
          return undefined;
        });
      return {
        ...(published
          ? { senderPublicKeyArmored: published.publicKeyArmored }
          : {}),
        senderKeyTrustState: { kind: "unpinned" },
      };
    }
    const history = savedHistory(saved.pin, saved.key);
    const { key } = saved;
    try {
      const current = await this.checked(lookupDirectory);
      const offered = await this.checked(() =>
        this.options.inspectKey(current, key.publicKeyArmored, "send", address),
      );
      // A replacement the saved key certified is the sender's own rotation; its mail verifies against it and the saved keys.
      const rotated =
        offered.fingerprint !== key.fingerprint &&
        offered.certifiedByKnown === true;
      return {
        senderPublicKeyArmored: rotated
          ? `${offered.publicKeyArmored}\n${history}`
          : history,
        senderKeyTrustState:
          key.fingerprint === offered.fingerprint || rotated
            ? this.localAnchorAvailable
              ? { kind: "pinned" }
              : { kind: "unavailable", reason: "local" }
            : {
                kind: "key_changed",
                oldFingerprint: key.fingerprint,
                newFingerprint: offered.fingerprint,
              },
      };
    } catch {
      this.assertCurrent();
      return {
        senderPublicKeyArmored: history,
        senderKeyTrustState: { kind: "unavailable", reason: "directory" },
      };
    }
  }

  ensureRecipient(
    emailInput: string,
    armored: string,
    reviewed?: { oldFingerprint: string; newFingerprint: string },
  ): Promise<string> {
    return this.enqueue(async () => {
      const email = normalizeMailTrustAddress(emailInput);
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const opened = await this.open(true);
        try {
          const { state } = opened;
          const ref = state.pins.find((candidate) => candidate.email === email);
          const pin = ref ? await this.readRecord(ref, "pin") : undefined;
          if (pin) await this.inspectSavedPin(pin);
          const key = await this.checked(() =>
            this.options.inspectKey(
              armored,
              pin?.publicKeyArmored,
              "send",
              email,
            ),
          );
          if (reviewed && key.fingerprint !== reviewed.newFingerprint)
            throw new MailTrustBlockedError({ kind: "review_changed", email });
          // A replacement the saved key certified for this address is a rotation, so it needs no review.
          const certifiedRotation =
            pin && pin.fingerprint !== key.fingerprint && key.certifiedByKnown
              ? pin.fingerprint
              : undefined;
          const updated = observeMailTrustPin(
            pin,
            email,
            { fingerprint: key.fingerprint, publicKeyArmored: key.publicKeyArmored },
            this.options.now?.() ?? new Date().toISOString(),
            reviewed?.oldFingerprint ?? certifiedRotation,
          );
          if (updated === pin && state.version === 3) return key.publicKeyArmored;
          if (!pin && state.pins.length >= MAIL_TRUST_MAX_RECORDS)
            throw new MailTrustBlockedError({ kind: "capacity", email });
          if (state.externalSigners?.some((signer) => signer.email === email))
            throw new MailTrustBlockedError({ kind: "review_changed", email });
          const pins = ref
            ? state.pins.map((entry) => entry === ref ? updated : entry)
            : [...state.pins, updated];
          await this.save({ ...state, pins }, opened.encryptedTrust);
          return key.publicKeyArmored;
        } catch (error: unknown) {
          this.assertCurrent();
          if (isTrustConflict(error)) continue;
          const problem: MailTrustProblem =
            error instanceof MailTrustBlockedError
              ? error.problem
              : { kind: "unavailable" };
          throw new MailTrustBlockedError({
            ...problem,
            email: problem.email ?? email,
            expectedEncryptedTrust: opened.encryptedTrust,
            resetAllowed:
              problem.resetAllowed === true || problem.kind === "capacity",
            ...(problem.kind === "capacity"
              ? {
                  removablePins: opened.state.pins.map(
                    ({ email: savedEmail, fingerprint }) => ({
                      email: savedEmail,
                      fingerprint,
                    }),
                  ),
                }
              : {}),
          });
        }
      }
      throw new MailTrustBlockedError({ kind: "review_changed", email });
    });
  }
  reset(problem: MailTrustProblem): Promise<void> {
    return this.enqueue(async () => {
      if (
        problem.resetAllowed !== true ||
        problem.expectedEncryptedTrust === undefined ||
        !["unavailable", "missing", "rollback", "capacity"].includes(
          problem.kind,
        )
      )
        throw new MailTrustBlockedError({ kind: "review_changed" });
      const current = await this.readRaw(true);
      if (current.encryptedTrust !== problem.expectedEncryptedTrust)
        throw new MailTrustBlockedError({ kind: "review_changed" });
      if (problem.kind === "rollback" && current.encryptedTrust === null)
        throw new MailTrustBlockedError({ kind: "review_changed" });
      const highest = (await this.readHighestRevision()) ?? 0;
      let revision = highest;
      if (current.encryptedTrust !== null) {
        let readable: MailTrustState | MailTrustIndex | null = null;
        try {
          readable = await this.decryptState(current.encryptedTrust);
        } catch (error: unknown) {
          this.assertCurrent();
          if (
            error instanceof MailTrustBlockedError &&
            error.problem.kind === "update_required"
          )
            throw error;
        }
        if (
          problem.kind === "rollback" &&
          (!readable || readable.revision >= highest)
        )
          throw new MailTrustBlockedError({ kind: "review_changed" });
        if (readable) {
          revision = Math.max(revision, readable.revision);
          if (problem.kind !== "capacity" && problem.kind !== "rollback") {
            const suspect = readable.pins.find(
              (pin) => pin.email === problem.email,
            );
            if (!suspect)
              throw new MailTrustBlockedError({ kind: "review_changed" });
            const pin = await this.readRecord(suspect, "pin");
            let corrupt = false;
            try {
              const key = await this.checked(() =>
                this.options.inspectKey(
                  pin.publicKeyArmored,
                  undefined,
                  "verify",
                ),
              );
              corrupt = key.fingerprint !== pin.fingerprint;
            } catch {
              this.assertCurrent();
              corrupt = true;
            }
            if (!corrupt)
              throw new MailTrustBlockedError({ kind: "review_changed" });
          }
        }
      }
      await this.save(emptyTrustIndex(revision), current.encryptedTrust);
    });
  }
  removePin(
    problem: MailTrustProblem,
    selected: { email: string; fingerprint: string },
  ): Promise<void> {
    return this.enqueue(async () => {
      if (
        problem.kind !== "capacity" ||
        problem.expectedEncryptedTrust === undefined
      )
        throw new MailTrustBlockedError({ kind: "review_changed" });
      const opened = await this.open(true);
      const pin = opened.state.pins.find(
        (candidate) => candidate.email === selected.email,
      );
      if (
        opened.encryptedTrust !== problem.expectedEncryptedTrust ||
        pin?.fingerprint !== selected.fingerprint
      )
        throw new MailTrustBlockedError({ kind: "review_changed" });
      const pins = opened.state.pins.filter((candidate) => candidate.email !== selected.email);
      await this.save({ ...opened.state, pins }, opened.encryptedTrust);
    });
  }
}

/** Runs behind an open mailbox; the client is bound to the session it began in, and a conflict or outage waits for the next start. */
export async function resealMailTrustHistory(
  http: HttpClient,
  client: Pick<MailTrustClient, "renewRevisionMark" | "resealHistory">,
): Promise<void> {
  const { accountKeyVersion, counts } = await http.get("/api/e2ee/retained-content");
  if (accountKeyVersion !== 2) return;
  const saved = counts.filter(({ kind }) => kind === "mailTrustDirectory" || kind === "mailTrustRecords");
  if (saved.some(({ generationOne }) => generationOne > 0)) await client.resealHistory();
  else if (saved.some(({ total }) => total > 0)) await client.renewRevisionMark();
}

/** The saved key and the keys it replaced, so mail signed before a rotation still verifies. */
function savedHistory(pin: MailTrustPin, key: MailTrustObservedKey): string {
  return [
    key.publicKeyArmored,
    ...(pin.previous ?? []).map((earlier) => earlier.publicKeyArmored),
  ].join("\n");
}

const mailTrustAnchorSchema = z
  .object({
    version: z.literal(1),
    revision: z
      .number()
      .int()
      .min(0)
      .max(Number.MAX_SAFE_INTEGER - 1),
  })
  .strict();

export function createMailTrustAnchor(options: {
  accountId: string;
  readCiphertext: () => Promise<string | null>;
  /** Writes only over `expected`; false when another tab wrote first. */
  writeCiphertext: (ciphertext: string, expected: string | null) => Promise<boolean>;
  encryptJson: MailTrustClientOptions["encryptJson"];
  decryptJson: MailTrustClientOptions["decryptJson"];
}) {
  const aad = `mail-trust-anchor:v1:${options.accountId}`;
  let highest: number | null = null;
  // What this anchor last wrote: storage still holding it needs neither a decrypt nor another write.
  let written: { ciphertext: string; revision: number } | null = null;
  let tail: Promise<unknown> = Promise.resolve();
  const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = tail.then(operation);
    tail = result.catch(() => undefined);
    return result;
  };
  const readStored = async (): Promise<typeof written> => {
    const ciphertext = await options.readCiphertext();
    if (ciphertext === null) return null;
    if (ciphertext === written?.ciphertext) return written;
    const value = await options.decryptJson(ciphertext, aad);
    const parsed = mailTrustAnchorSchema.safeParse(value);
    if (!parsed.success)
      throw new Error("Local key-history revision is unavailable.");
    return { ciphertext, revision: parsed.data.revision };
  };
  const readSaved = async (): Promise<typeof written> => {
    const stored = await readStored();
    if (stored) highest = Math.max(highest ?? 0, stored.revision);
    return stored;
  };
  return {
    read: (): Promise<number | null> =>
      serialize(async () => {
        await readSaved();
        return highest;
      }),
    mark: (revision: number): Promise<void> =>
      serialize(async () => {
        for (let lostWrite = false; ; lostWrite = true) {
          const stored = await readSaved();
          if (highest !== null && highest > revision) {
            // Another tab saved a newer history after this one was accepted, which is no rollback.
            if (lostWrite) return;
            throw new MailTrustBlockedError({ kind: "rollback" });
          }
          // A mark under the retired account key is written again, once for as long as this device holds no newer key.
          if (stored?.revision === revision && (stored === written || !needsRetiredKey(stored.ciphertext))) return;
          const ciphertext = await options.encryptJson(
            { version: 1, revision },
            aad,
          );
          if (!(await options.writeCiphertext(ciphertext, stored?.ciphertext ?? null))) continue;
          written = { ciphertext, revision };
          highest = revision;
          return;
        }
      }),
  };
}

export async function resolveMailTrustRecipient(input: {
  client: MailTrustClient;
  email: string;
  lookup: () => Promise<string>;
  review: (problem: MailTrustProblem) => Promise<MailTrustReviewAction>;
  isCurrent: () => boolean;
}): Promise<string> {
  const assertCurrent = () => {
    if (!input.isCurrent()) throw new Error("Mail encryption session changed.");
  };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    assertCurrent();
    const armored = await input.lookup();
    assertCurrent();
    try {
      return await input.client.ensureRecipient(input.email, armored);
    } catch (error: unknown) {
      assertCurrent();
      if (!(error instanceof MailTrustBlockedError)) throw error;
      const action = await input.review(error.problem);
      assertCurrent();
      if (action === "cancel") throw error;
      if (typeof action === "object" && action.kind === "remove") {
        await input.client.removePin(error.problem, action);
        assertCurrent();
        continue;
      }
      if (action === "reset") {
        await input.client.reset(error.problem);
        assertCurrent();
        throw new MailTrustBlockedError({ kind: "reset_complete" });
      }
      if (
        action === "approve" &&
        error.problem.kind === "changed" &&
        error.problem.oldFingerprint &&
        error.problem.newFingerprint
      ) {
        const refreshed = await input.lookup();
        assertCurrent();
        return input.client.ensureRecipient(input.email, refreshed, {
          oldFingerprint: error.problem.oldFingerprint,
          newFingerprint: error.problem.newFingerprint,
        });
      }
    }
  }
  throw new MailTrustBlockedError({ kind: "unavailable" });
}

export async function reviewMailTrustSender(input: {
  client: MailTrustClient;
  email: string;
  lookup: () => Promise<string>;
  review: (problem: MailTrustProblem) => Promise<MailTrustReviewAction>;
  isCurrent: () => boolean;
}): Promise<void> {
  const assertCurrent = () => {
    if (!input.isCurrent()) throw new Error("Mail encryption session changed.");
  };
  assertCurrent();
  const result = await input.client.verifySender(input.email, input.lookup);
  assertCurrent();
  const state = result.senderKeyTrustState;
  if (state?.kind !== "key_changed") return;
  const action = await input.review({
    kind: "changed",
    email: normalizeMailTrustAddress(input.email),
    oldFingerprint: state.oldFingerprint,
    newFingerprint: state.newFingerprint,
  });
  assertCurrent();
  if (action !== "approve") return;
  const offered = await input.lookup();
  assertCurrent();
  await input.client.ensureRecipient(input.email, offered, {
    oldFingerprint: state.oldFingerprint,
    newFingerprint: state.newFingerprint,
  });
  assertCurrent();
}
