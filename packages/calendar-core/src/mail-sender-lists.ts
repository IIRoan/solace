/** Stalwart matches the sender's address first, then its domain with every subdomain; at each step allowed goes before blocked. */
export type SenderListName = "blocked" | "allowed";

/** `address` is one address, or `@example.com` for a whole domain. */
export type SenderListEntry = { id: string; address: string };

export type SenderLists = Record<SenderListName, SenderListEntry[]>;

export type SenderEntryResult = { value: string; error?: undefined } | { value?: undefined; error: string };

export const SENDER_LISTS_DESCRIPTION =
  "Blocked mail goes to Spam, gets no auto-reply and skips your rules. Allowed mail stays out of Spam when the sender is verified.";
export const SENDER_LISTS_SERVER_NOTICE =
  "Your mail server keeps these addresses and domains unencrypted, so it can sort new mail while your apps are closed.";
export const SENDER_LISTS_TRUST_NOTICE =
  "Allowing a sender never changes signature checks or the encryption keys you saved.";
const SIMPLELOGIN_NOTICE = "When SimpleLogin forwards mail, only the forward is verified, not who wrote it.";
/** What a confirmation says once Allow is picked. */
export const SENDER_LISTS_ALLOW_NOTICE = `${SIMPLELOGIN_NOTICE} ${SENDER_LISTS_TRUST_NOTICE}`;
export const SENDER_LISTS_ORDER_NOTICE =
  `An address goes before its domain, and allowed goes before blocked. Mail that only claims to come from an allowed sender doesn't count as allowed. ${SIMPLELOGIN_NOTICE}`;
export const SENDER_LISTS_MAX_ENTRIES = 1024;

const MAX_ENTRY_LENGTH = 255;
// `*`, `?` and `\` are wildcards in a mail rule and `${` starts a variable, so an address holding one is refused.
const LOCAL_PART = /^[a-z0-9!#$%&'+/=^_`|~-]+(?:\.[a-z0-9!#$%&'+/=^_`|~-]+)*$/;
const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function isMailDomain(value: string): boolean {
  const labels = value.split(".");
  return labels.length > 1 && labels.every((label) => DOMAIN_LABEL.test(label));
}

/** Reads `name@example.com`, `example.com` or `@example.com`; anything else, line breaks and wildcards included, is refused. */
export function parseSenderEntry(input: string): SenderEntryResult {
  const value = input.trim().toLowerCase();
  if (!value) return { error: "Enter an address or a domain." };
  const at = value.lastIndexOf("@");
  const domain = value.slice(at + 1);
  const local = at > 0 ? value.slice(0, at) : null;
  const entry = local === null ? `@${domain}` : value;
  if (isMailDomain(domain) && (local === null || LOCAL_PART.test(local)) && entry.length <= MAX_ENTRY_LENGTH) {
    return { value: entry };
  }
  if (/[\u00a1-\uffff]/.test(domain) && domain.includes(".") && !/\s/.test(domain)) {
    return { error: "Write this domain in its xn-- form, as mail uses it." };
  }
  return { error: "Use an address like name@example.com or a domain like example.com." };
}

export function isDomainEntry(entry: string): boolean {
  return entry.startsWith("@");
}

/** The two entries a message's sender can have: the address itself and its whole domain. */
export function senderEntryTargets(email: string): { address: string; domain: string } | null {
  const address = parseSenderEntry(email).value;
  if (!address || isDomainEntry(address)) return null;
  return { address, domain: address.slice(address.lastIndexOf("@")) };
}

/** The address a message's sender can be listed under: null for the user's own and for one no list can hold. */
export function listableSender(
  from: readonly { email?: string | null }[] | null | undefined,
  ownAddresses: readonly (string | null | undefined)[],
): string | null {
  const address = senderEntryTargets(from?.[0]?.email ?? "")?.address ?? null;
  return address && !ownAddresses.some((own) => own?.trim().toLowerCase() === address) ? address : null;
}

export function senderEntryLabel(entry: string): string {
  return isDomainEntry(entry) ? `everyone at ${entry.slice(1)}` : entry;
}

/** Whether a sender or a narrower domain falls under a listed domain, subdomains included. */
export function domainEntryCovers(domainEntry: string, entry: string): boolean {
  const domain = domainEntry.slice(1);
  const other = entry.slice(entry.lastIndexOf("@") + 1);
  return other === domain || other.endsWith(`.${domain}`);
}

/** Which list holds exactly this entry; the server looks at allowed first. */
export function senderEntryList(lists: SenderLists, entry: string): SenderListName | null {
  if (lists.allowed.some(({ address }) => address === entry)) return "allowed";
  return lists.blocked.some(({ address }) => address === entry) ? "blocked" : null;
}

function coveringDomain(entries: SenderListEntry[], entry: string): string | null {
  if (entries.some(({ address }) => address === entry)) return entry;
  return entries.find(({ address }) => isDomainEntry(address) && domainEntryCovers(address, entry))?.address ?? null;
}

/** What the mail server does with new mail from this address or domain, and the entry that decides it. */
export function senderVerdict(
  lists: SenderLists,
  entry: string,
): { list: SenderListName; entry: string } | null {
  if (!isDomainEntry(entry)) {
    const list = senderEntryList(lists, entry);
    if (list) return { list, entry };
  }
  for (const list of ["allowed", "blocked"] as const) {
    const domain = coveringDomain(lists[list], entry);
    if (domain) return { list, entry: domain };
  }
  return null;
}

export function withoutSenderEntry<T extends SenderLists>(lists: T, entry: string, list: SenderListName): T {
  return { ...lists, [list]: lists[list].filter(({ address }) => address !== entry) };
}

/** An entry sits in one list at most: adding it to one takes it out of the other, and `null` takes it out of both. */
export function withSenderEntry<T extends SenderLists>(lists: T, entry: string, list: SenderListName | null): T {
  const place = (name: SenderListName): SenderListEntry[] => {
    const others = lists[name].filter(({ address }) => address !== entry);
    if (name !== list) return others;
    const kept = lists[name].find(({ address }) => address === entry) ?? { id: `new:${entry}`, address: entry };
    return [...others, kept].sort((a, b) => (a.address < b.address ? -1 : 1));
  };
  return { ...lists, blocked: place("blocked"), allowed: place("allowed") };
}

/** The button that saves a choice for one entry. */
export function senderChangeAction(entry: string, list: SenderListName | null): string {
  const target = isDomainEntry(entry) ? "domain" : "address";
  return list === "blocked" ? `Block ${target}` : list === "allowed" ? `Allow ${target}` : `Remove ${target}`;
}

export function senderChangeDone(entry: string, list: SenderListName | null): string {
  const label = senderEntryLabel(entry);
  return list === "blocked" ? `Blocked ${label}.` : list === "allowed" ? `Allowed ${label}.` : `Removed ${label} from your lists.`;
}

export function senderRemovalDone(entry: string, list: SenderListName): string {
  return `Removed ${senderEntryLabel(entry)} from ${list === "blocked" ? "Blocked" : "Allowed"}.`;
}

/** Joins entries as they are read aloud, a domain without its `@`. */
export function nameSenderEntries(entries: string[]): string {
  const names = entries.map((entry) => (isDomainEntry(entry) ? entry.slice(1) : entry));
  if (names.length > 3) return `${names.slice(0, 2).join(", ")} and ${names.length - 2} others`;
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");
}

/** What happens to new mail once the entry is in `list` (or in neither), said before it is saved. */
export function describeSenderChange(lists: SenderLists, entry: string, list: SenderListName | null): string {
  const next = withSenderEntry(lists, entry, list);
  const verdict = senderVerdict(next, entry);
  const who = isDomainEntry(entry) ? `${senderEntryLabel(entry)}, subdomains included,` : entry;
  const outcome =
    verdict?.list === "blocked"
      ? `New mail from ${who} goes to Spam, without an auto-reply or rules.`
      : verdict?.list === "allowed"
        ? `New mail from ${who} stays out of Spam when the sender is verified.`
        : `New mail from ${who} gets the usual spam check.`;
  if (verdict && verdict.entry !== entry) {
    const parent = verdict.entry.slice(1);
    const because =
      list && list !== verdict.list
        ? `${parent} is allowed, and that goes before a blocked domain.`
        : `This follows from ${parent}, which is ${verdict.list}.`;
    return `${outcome} ${because}`;
  }
  if (!isDomainEntry(entry) || !list) return outcome;
  const other = list === "blocked" ? "allowed" : "blocked";
  const inside = next[other].filter(({ address }) => address !== entry && domainEntryCovers(entry, address));
  const exceptions = inside.filter(({ address }) => list === "blocked" || !isDomainEntry(address));
  const overruled = inside.filter((item) => !exceptions.includes(item));
  return [
    outcome,
    exceptions.length > 0 ? `Except ${other === "allowed" ? "verified " : ""}mail from ${nameSenderEntries(exceptions.map(({ address }) => address))}, which you ${other} separately.` : "",
    overruled.length > 0 ? `This also lets in ${nameSenderEntries(overruled.map(({ address }) => address))}, which you blocked.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}
