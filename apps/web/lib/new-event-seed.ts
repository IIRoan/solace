/** What the next new event Calendar opens starts with: a guest from Mail, or a list idea's title and place. */
export type NewEventSeed = {
  guest?: { email: string; name?: string | null };
  title?: string;
  location?: string;
};

let pendingSeed: NewEventSeed | null = null;

/** Leaves the next new event's fields in memory, so no address or title enters a URL. */
export function setNewEventSeed(seed: NewEventSeed) {
  pendingSeed = seed;
}

export function takeNewEventSeed(): NewEventSeed | null {
  const seed = pendingSeed;
  pendingSeed = null;
  return seed;
}
