const NEW_ACCOUNT_KEY = "solace:new-account";
const listeners = new Set<() => void>();

/** Remembers which account this tab just created, across the page load that follows sign-up. */
export function setNewAccount(userId: string | null): void {
  try {
    if (userId) sessionStorage.setItem(NEW_ACCOUNT_KEY, userId);
    else sessionStorage.removeItem(NEW_ACCOUNT_KEY);
  } catch {
    // Without storage the recovery kit stays available in Settings.
  }
  for (const listener of listeners) listener();
}

/** Another tab can have signed in to an older account since, so the id has to match. */
export function isNewAccount(userId: string | undefined): boolean {
  try {
    return !!userId && sessionStorage.getItem(NEW_ACCOUNT_KEY) === userId;
  } catch {
    return false;
  }
}

export function subscribeNewAccount(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
