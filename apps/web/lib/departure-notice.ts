const DEPARTURE_NOTICE_KEY = "solace:departure-notice";

/** Carries one sentence across the page load that ends a session, because a URL would stay in the browser's history. */
export function leaveDepartureNotice(notice: string): void {
  try {
    sessionStorage.setItem(DEPARTURE_NOTICE_KEY, notice);
  } catch {
    // Without storage the page opens without it.
  }
}

/** Reads the sentence once, on the page the session ended at. */
export function takeDepartureNotice(): string | null {
  try {
    const notice = sessionStorage.getItem(DEPARTURE_NOTICE_KEY);
    sessionStorage.removeItem(DEPARTURE_NOTICE_KEY);
    return notice;
  } catch {
    return null;
  }
}
