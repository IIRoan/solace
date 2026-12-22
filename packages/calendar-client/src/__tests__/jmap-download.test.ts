import { expect, it, jest } from "@jest/globals";
import { downloadJmapBlob } from "../jmap-download";

const subscribe = () => () => {};
const size = 4 * 1024 * 1024;
const tag = '"version-a"';

function part(body: BodyInit, range: string, version = tag) {
  return new Response(body, {
    status: 206,
    headers: { "Content-Range": range, ETag: version },
  });
}

it("resumes at the first unread byte of a broken stream and assembles the original bytes", async () => {
  const original = new Uint8Array(size + 137);
  for (let i = 0; i < original.length; i++) original[i] = i % 251;
  const cut = size - 601;
  let sent = false;
  const broken = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent) controller.error(new Error("lost connection"));
      else controller.enqueue(original.slice(0, cut));
      sent = true;
    },
  });
  const fetchRange = jest
    .fn<() => Promise<Response>>()
    .mockResolvedValueOnce(
      part(broken, `bytes 0-${size - 1}/${original.length}`),
    )
    .mockResolvedValueOnce(
      part(
        original.slice(cut),
        `bytes ${cut}-${original.length - 1}/${original.length}`,
      ),
    );
  const result = await downloadJmapBlob(fetchRange, subscribe);
  expect(fetchRange).toHaveBeenNthCalledWith(
    2,
    {
      Range: `bytes=${cut}-${original.length - 1}`,
      "If-Range": tag,
    },
    expect.anything(),
  );
  expect(Buffer.from(result).equals(Buffer.from(original))).toBe(true);
});

it.each(["changed", "wrong offset", "different total", "unsatisfied", "full"])(
  "never combines a saved prefix with a %s response",
  async (scenario) => {
    const next = {
      changed: part("456", "bytes 3-5/6", '"version-b"'),
      "wrong offset": part("456", "bytes 2-5/6"),
      "different total": part("456", "bytes 3-5/7"),
      unsatisfied: new Response(null, { status: 416 }),
      full: new Response("abcdef"),
    };
    const fetchRange = jest
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(part("123", "bytes 0-5/6"))
      .mockResolvedValueOnce(next[scenario as keyof typeof next])
      .mockResolvedValueOnce(new Response("abcdef"));
    const bytes = await downloadJmapBlob(fetchRange, subscribe);
    expect(new TextDecoder().decode(bytes)).toBe("abcdef");
    if (scenario !== "full")
      expect(fetchRange).toHaveBeenNthCalledWith(3, {}, expect.anything());
  },
);

it("does not accept an invalid full response or a weak validator", async () => {
  const fetchRange = jest
    .fn<() => Promise<Response>>()
    .mockResolvedValueOnce(part("abc", "bytes 0-2/3", 'W/"weak"'))
    .mockResolvedValueOnce(
      new Response("abc", { headers: { "Content-Length": "5" } }),
    );
  await expect(downloadJmapBlob(fetchRange, subscribe)).rejects.toThrow(
    "Incomplete",
  );
  expect(fetchRange).toHaveBeenNthCalledWith(2, {}, expect.anything());
});

it.each(["cancel", "sign-out"])(
  "drops the partial transfer on %s",
  async (reason) => {
    const controller = new AbortController();
    const unsubscribe = jest.fn();
    let endSession = () => {};
    const fetchRange = jest.fn(async () => {
      if (reason === "cancel") controller.abort();
      else endSession();
      return part("abc", "bytes 0-5/6");
    });
    await expect(
      downloadJmapBlob(
        fetchRange,
        (cancel) => {
          endSession = cancel;
          return unsubscribe;
        },
        controller.signal,
      ),
    ).rejects.toThrow("cancelled");
    expect(fetchRange).toHaveBeenCalledTimes(1);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  },
);

it("bounds network retries and never returns a truncated transfer", async () => {
  jest.useFakeTimers();
  try {
    const fetchRange = jest.fn<() => Promise<Response>>()
      .mockResolvedValueOnce(part("abc", "bytes 0-5/6"))
      .mockRejectedValue(new Error("offline"));
    const failed = expect(downloadJmapBlob(fetchRange, subscribe)).rejects.toThrow("interrupted");
    await jest.runAllTimersAsync();
    await failed;
    expect(fetchRange).toHaveBeenCalledTimes(5);
    expect(fetchRange).toHaveBeenLastCalledWith({
      Range: "bytes=3-5", "If-Range": tag,
    }, expect.anything());
  } finally {
    jest.useRealTimers();
  }
});

it("names the status of a blob the server no longer has, without asking again", async () => {
  const fetchRange = jest.fn(async () => new Response(null, { status: 404 }));
  await expect(downloadJmapBlob(fetchRange, subscribe)).rejects.toMatchObject({ name: "JmapHttpStatusError", status: 404 });
  expect(fetchRange).toHaveBeenCalledTimes(1);
});
