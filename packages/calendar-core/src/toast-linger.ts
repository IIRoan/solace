const LINGER_MS = 8000;
const READ_WORD_MS = 400;

/** How long a toast stays that has to be read or acted on: 8 seconds, and longer when its words take longer to read. */
export function toastLingerMs(...texts: unknown[]): number {
  const words = texts.flatMap((text) => (typeof text === "string" ? (text.match(/\S+/g) ?? []) : []));
  return Math.max(LINGER_MS, words.length * READ_WORD_MS);
}
