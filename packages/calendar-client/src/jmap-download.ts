import { JmapHttpStatusError, MailServerError } from "@workspace/calendar-core";

const RANGE_SIZE = 4 * 1024 * 1024;
const MAX_RETRIES = 4;

type FetchRange = (
  headers: Record<string, string>,
  signal: AbortSignal,
) => Promise<Response>;

function checkActive(signal: AbortSignal) {
  if (signal.aborted) throw new Error("Mail download cancelled.");
}

function retryDelay(attempt: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, 300 * 2 ** attempt);
    signal.addEventListener("abort", finish);
  });
}

function partialRange(response: Response, offset: number, end: number) {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(
    response.headers.get("Content-Range") ?? "",
  );
  const tag = response.headers.get("ETag");
  if (!match || !tag || !/^"[^"\s]+"$/.test(tag)) return null;
  const start = Number(match[1]);
  const last = Number(match[2]);
  const total = Number(match[3]);
  const length = response.headers.get("Content-Length");
  if (
    !Number.isSafeInteger(total) ||
    start !== offset ||
    last < start ||
    last !== Math.min(end, total - 1) ||
    (length !== null && Number(length) !== last - start + 1)
  )
    return null;
  return { tag, total, last };
}

class InvalidBody extends MailServerError {}

async function readBytes(
  response: Response,
  append: (part: Uint8Array) => void,
) {
  const reader = response.body?.getReader();
  if (!reader) {
    append(new Uint8Array(await response.arrayBuffer()));
    return;
  }
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) return;
      append(part.value);
    }
  } finally {
    reader.releaseLock();
  }
}

/** Partial bytes belong only to this request. A full response always replaces them. */
export async function downloadJmapBlob(
  fetchRange: FetchRange,
  subscribe: (cancel: () => void) => () => void,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const unsubscribe = subscribe(cancel);
  if (signal?.aborted) cancel();
  signal?.addEventListener("abort", cancel);
  try {
    return await transfer(fetchRange, controller.signal);
  } finally {
    unsubscribe();
    signal?.removeEventListener("abort", cancel);
    cancel();
  }
}

async function transfer(fetchRange: FetchRange, signal: AbortSignal) {
  const chunks: Uint8Array[] = [];
  let offset = 0;
  let version: { tag: string; total: number } | undefined;
  let fullOnly = false;
  let failures = 0;
  for (;;) {
    checkActive(signal);
    const end = Math.min(offset + RANGE_SIZE, version?.total ?? Infinity) - 1;
    const headers: Record<string, string> = {};
    if (!fullOnly) headers.Range = `bytes=${offset}-${end}`;
    if (version) headers["If-Range"] = version.tag;
    const response = await fetchRange(headers, signal).catch(() => null);
    checkActive(signal);
    if (!response || response.status >= 500) {
      await response?.body?.cancel();
      if (failures >= MAX_RETRIES)
        throw new MailServerError("Blob download interrupted.");
      await retryDelay(failures++, signal);
      continue;
    }
    if (response.status === 200) {
      chunks.length = 0;
      const length = response.headers.get("Content-Length");
      const bytes = await response.arrayBuffer().catch(() => null);
      checkActive(signal);
      if (
        bytes &&
        !response.headers.has("Content-Range") &&
        (length === null || bytes.byteLength === Number(length))
      ) {
        return new Uint8Array(bytes);
      }
      throw new InvalidBody("Incomplete blob download.");
    }
    if (fullOnly || (response.status !== 206 && response.status !== 416)) {
      throw new JmapHttpStatusError(response.status, `Blob download failed with status ${response.status}.`);
    }
    const range =
      response.status === 206 ? partialRange(response, offset, end) : null;
    if (
      !range ||
      (version && (range.tag !== version.tag || range.total !== version.total))
    ) {
      await response.body?.cancel();
      fullOnly = true;
      chunks.length = 0;
      offset = 0;
      version = undefined;
      continue;
    }
    version = range;
    const complete = await readBytes(response, (part) => {
      checkActive(signal);
      if (offset + part.length > range.last + 1)
        throw new InvalidBody("Invalid blob range.");
      if (part.length) chunks.push(part);
      offset += part.length;
    }).then(
      () => true,
      (error: unknown) => {
        if (error instanceof InvalidBody) throw error;
        return false;
      },
    );
    checkActive(signal);
    if (!complete || offset !== range.last + 1) {
      if (offset > range.last || failures >= MAX_RETRIES)
        throw new MailServerError("Blob download interrupted.");
      await retryDelay(failures++, signal);
      continue;
    }
    if (offset === range.total) {
      const result = new Uint8Array(offset);
      let start = 0;
      for (const chunk of chunks) {
        result.set(chunk, start);
        start += chunk.length;
      }
      return result;
    }
  }
}
