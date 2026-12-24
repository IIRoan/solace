import {
  isApiError,
  MASKED_ADDRESS_DETAILS_AAD,
  MASKED_ADDRESS_EXPIRY_OPTIONS,
  MASKED_ADDRESS_LABELS,
  MaskedAddressError,
  mergeMaskedAddressDraft,
  openMaskedAddress,
  sealMaskedAddressDetails,
  type MailboxNameCipher,
  type MaskedAddress,
  type MaskedAddressDetails,
  type MaskedAddressDraft,
  type MaskedAddressExpiry,
} from "@workspace/calendar-core";
import type { MailApiService } from "./mail-api-service";

/** `id` is the form's own, so sending the form again after a lost answer makes no second address. */
export type NewMaskedAddress = MaskedAddressDraft & { id: string; expiry: MaskedAddressExpiry };

type MaskedAddressApi = Pick<
  MailApiService,
  "getMaskedAddresses" | "createMaskedAddress" | "updateMaskedAddress" | "deleteMaskedAddress"
>;

/** The account's masked addresses, whose labels and notes are sealed and opened on this device. */
export class MaskedAddressesClient {
  constructor(
    private readonly api: MaskedAddressApi,
    private readonly getMailboxNameCipher: () => Promise<MailboxNameCipher | null>,
  ) {}

  private async cipher(): Promise<MailboxNameCipher | null> {
    return (await this.getMailboxNameCipher())?.withAad(MASKED_ADDRESS_DETAILS_AAD) ?? null;
  }

  private async seal(draft: MaskedAddressDraft, previous: MaskedAddressDetails | null) {
    const cipher = await this.cipher();
    if (!cipher) throw new MaskedAddressError(MASKED_ADDRESS_LABELS.locked);
    return { encryptedDetails: await sealMaskedAddressDetails(draft, previous, cipher), isCurrent: () => cipher.isCurrent() };
  }

  async list(): Promise<MaskedAddress[]> {
    const cipher = await this.cipher();
    const addresses = await this.api.getMaskedAddresses();
    return Promise.all(addresses.map((address) => openMaskedAddress(address, cipher)));
  }

  /** Resolves to the new address's id. */
  async create(input: NewMaskedAddress): Promise<string> {
    const days = MASKED_ADDRESS_EXPIRY_OPTIONS.find(({ value }) => value === input.expiry)?.days;
    const sealed = input.label.trim() || input.note.trim() ? await this.seal(input, null) : undefined;
    const request = {
      id: input.id,
      ...(sealed ? { encryptedDetails: sealed.encryptedDetails } : {}),
      ...(days ? { expiresInDays: days } : {}),
    };
    return (await this.api.createMaskedAddress(request, sealed?.isCurrent)).id;
  }

  setEnabled(id: string, enabled: boolean): Promise<void> {
    return this.api.updateMaskedAddress(id, { enabled });
  }

  async updateDetails(address: MaskedAddress, draft: MaskedAddressDraft): Promise<void> {
    if (!address.details) throw new MaskedAddressError(MASKED_ADDRESS_LABELS.unreadable);
    const stored = (await this.list()).find(({ id }) => id === address.id);
    if (!stored) throw new MaskedAddressError(MASKED_ADDRESS_LABELS.deletedElsewhere);
    if (!stored.details) throw new MaskedAddressError(MASKED_ADDRESS_LABELS.changedElsewhere);
    const merged = mergeMaskedAddressDraft(stored.details, address.details, draft);
    const { encryptedDetails, isCurrent } = await this.seal(merged, stored.details);
    await this.api.updateMaskedAddress(address.id, { encryptedDetails }, isCurrent);
  }

  async remove(id: string): Promise<void> {
    await this.api.deleteMaskedAddress(id).catch((error: unknown) => {
      // Already deleted, by another device or by a request whose answer was lost.
      if (!(isApiError(error) && error.code === "NOT_FOUND")) throw error;
    });
  }
}
