export type NewEventGuest = { email: string; name?: string | null };

let pendingGuest: NewEventGuest | null = null;

/** Leaves a guest for the new event Calendar opens next; kept in memory so no address enters a URL. */
export function setNewEventGuest(guest: NewEventGuest) {
  pendingGuest = guest;
}

export function takeNewEventGuest(): NewEventGuest | null {
  const guest = pendingGuest;
  pendingGuest = null;
  return guest;
}
