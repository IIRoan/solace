import type { TitleIndexDocument } from "./title-search-index";
import { looksLikeMimeMessage } from "./outgoing-mime";
import { stripHtmlTags } from "./html-text";

/** Per-message cap so the encrypted on-device index stays small. */
export const MAIL_BODY_EXCERPT_MAX_CHARS = 5000;
/** Only the newest messages carry a body excerpt. */
export const MAIL_BODY_MAX_INDEXED = 1000;
const DEFAULT_PASS_LIMIT = 60;
const DEFAULT_BATCH_SIZE = 10;
const MAIL_BODY_SOURCE_MAX_CHARS = 100_000;

const HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === "#") {
      const code =
        entity[1]?.toLowerCase() === "x"
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : " ";
    }
    return HTML_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

function stripHtml(html: string): string {
  return decodeHtmlEntities(
    // An unclosed element runs to the end in one match, so hostile mail cannot make this quadratic.
    stripHtmlTags(html.replace(/<(script|style|head)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, " ")),
  );
}

/** Plain, whitespace-collapsed text of a decrypted message, truncated for the on-device index. */
export function buildMailBodyExcerpt(input: {
  text?: string | null;
  html?: string | null;
}): string {
  const text = input.text?.slice(0, MAIL_BODY_SOURCE_MAX_CHARS);
  // Embedded pictures hold no words and would use up the whole window.
  const html = input.html?.replace(/data:image\/[^"'\s>]*/gi, "").slice(0, MAIL_BODY_SOURCE_MAX_CHARS);
  const source =
    text?.trim() && !(html && looksLikeMimeMessage(text))
      ? text
      : stripHtml(html ?? "");
  return source
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAIL_BODY_EXCERPT_MAX_CHARS);
}

/** A short window of the body around the first query word that appears in it. */
export function mailBodySnippet(
  body: string,
  queryWords: readonly string[],
  radius = 48,
): string | undefined {
  const lower = body.toLowerCase();
  let index = -1;
  for (const word of queryWords) {
    const found = word ? lower.indexOf(word) : -1;
    if (found >= 0 && (index < 0 || found < index)) index = found;
  }
  if (index < 0) return undefined;

  const start = Math.max(0, index - radius);
  const end = Math.min(body.length, index + radius * 2);
  return `${start > 0 ? "…" : ""}${body.slice(start, end).trim()}${end < body.length ? "…" : ""}`;
}

/** True when a search hit matched only the message text, so the snippet is the useful context. */
export function isBodyOnlyMatch(matchedFields: readonly string[]): boolean {
  return matchedFields.length === 1 && matchedFields[0] === "body";
}

type IndexedMailBody = { body: string; hasFile?: boolean };

export type MailBodyLoader = (
  batch: TitleIndexDocument[],
) => Promise<Map<string, IndexedMailBody>>;

/** Reads one message at a time so indexing never holds several decrypted bodies in memory. */
export function createMailBodyLoader<Message extends { id: string }>(
  getMessages: (ids: string[]) => Promise<Message[]>,
  readBody: (message: Message) => Promise<IndexedMailBody>,
): MailBodyLoader {
  return async (batch) => {
    const ids = batch.flatMap(({ messageId }) => (messageId ? [messageId] : []));
    const bodies = new Map<string, IndexedMailBody>();
    for (const message of await getMessages(ids)) {
      try {
        bodies.set(`mail:${message.id}`, await readBody(message));
      } catch {
        // Left out so the pass can tell unreadable messages from a locked vault.
      }
    }
    return bodies;
  };
}

/** Carries over recent excerpts and leaves failed reads pending for a later pass. */
export async function refreshMailBodyExcerpts(input: {
  documents: TitleIndexDocument[];
  previous: readonly TitleIndexDocument[];
  loadBodies: MailBodyLoader;
  maxIndexed?: number;
  passLimit?: number;
  batchSize?: number;
}): Promise<{
  documents: TitleIndexDocument[];
  pending: number;
  loaded: number;
}> {
  const maxIndexed = input.maxIndexed ?? MAIL_BODY_MAX_INDEXED;
  const passLimit = input.passLimit ?? DEFAULT_PASS_LIMIT;
  const batchSize = input.batchSize ?? DEFAULT_BATCH_SIZE;

  const previousBodies = new Map<string, IndexedMailBody>();
  for (const document of input.previous) {
    if (document.source === "mail" && document.body !== undefined) {
      previousBodies.set(document.id, { body: document.body, hasFile: document.hasFile });
    }
  }

  const newestIds = new Set(
    input.documents
      .filter((document) => document.source === "mail")
      .sort((left, right) =>
        (right.timestamp ?? "").localeCompare(left.timestamp ?? ""),
      )
      .slice(0, maxIndexed)
      .map((document) => document.id),
  );

  const bodies = new Map<string, IndexedMailBody>();
  const missing: TitleIndexDocument[] = [];
  for (const document of input.documents) {
    if (!newestIds.has(document.id)) continue;
    const carried = previousBodies.get(document.id);
    if (carried) bodies.set(document.id, carried);
    // An excerpt from before files were noted stays searchable until its message is read again.
    if (carried?.hasFile === undefined) missing.push(document);
  }
  missing.sort((left, right) =>
    (right.timestamp ?? "").localeCompare(left.timestamp ?? ""),
  );

  let loadedCount = 0;
  let cursor = 0;
  while (cursor < missing.length && loadedCount < passLimit) {
    const batch = missing.slice(
      cursor,
      cursor + Math.min(batchSize, passLimit - loadedCount),
    );
    cursor += batch.length;
    let loaded: Map<string, IndexedMailBody>;
    try {
      loaded = await input.loadBodies(batch);
    } catch {
      break;
    }
    if (!batch.some((document) => loaded.has(document.id))) break;
    for (const document of batch) {
      const body = loaded.get(document.id);
      if (body === undefined) continue;
      bodies.set(document.id, body);
      loadedCount += 1;
    }
  }

  const documents = input.documents.map((document) => {
    const { body: _previousBody, hasFile: _previousFile, ...rest } = document;
    return { ...rest, ...bodies.get(document.id) };
  });

  return {
    documents,
    pending: missing.length - loadedCount,
    loaded: loadedCount,
  };
}
