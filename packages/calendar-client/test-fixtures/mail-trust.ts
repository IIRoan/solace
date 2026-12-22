import type { Schema } from "@workspace/api-contracts";

/** The encrypted index and its immutable records change together or not at all. */
export class MailTrustStore {
  row: string | null = null;
  readonly records = new Map<string, string>();

  read = async () => ({ encryptedTrust: this.row });

  fetchRecord = async (
    _path: string,
    { body }: { body: Schema<"GetMailTrustRecordRequest">; retries: number; isCurrent: () => boolean },
  ) => {
    const encryptedRecord = this.records.get(body.recordId);
    if (!encryptedRecord) throw { statusCode: 404 };
    return { encryptedRecord };
  };

  write = async (_path: string, { body }: { body: Schema<"PutMailTrustRequest"> }) => this.commit(body);

  commit = (body: Schema<"PutMailTrustRequest">) => {
    if (this.row !== body.expectedEncryptedTrust) throw { statusCode: 409 };
    const next = new Map<string, string>();
    for (const { recordId, encryptedRecord } of body.records) {
      const sealed = encryptedRecord ?? this.records.get(recordId);
      if (!sealed || next.has(recordId) || Boolean(encryptedRecord) === this.records.has(recordId))
        throw { statusCode: 409 };
      next.set(recordId, sealed);
    }
    this.records.clear();
    next.forEach((value, id) => this.records.set(id, value));
    this.row = body.encryptedTrust;
    return { encryptedTrust: this.row };
  };
}
