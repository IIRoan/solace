/** @jest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { useEmbeddedPgpText } from "@workspace/calendar-client/use-embedded-pgp-text";
import { useListedMailFiles, useMailFileSearch } from "@workspace/calendar-client/use-mail-files";
import { PGP_MESSAGE_BEGIN, PGP_MESSAGE_END, type JmapEmailMessage } from "@workspace/calendar-core";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let client: QueryClient;
let container: HTMLDivElement;
beforeEach(() => {
  client = new QueryClient();
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
});
const render = async (element: React.ReactElement) => {
  await act(async () => root.render(<QueryClientProvider client={client}>{element}</QueryClientProvider>));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

it("reads each sealed mail once, also one that does not open", async () => {
  const readFile = jest.fn(async ({ id }: { id: string }) => {
    if (id === "b") throw new Error("No key");
    return id === "c";
  });
  function List({ ids }: { ids: string[] }) {
    const messages = ids.map((id) => ({ id, hasAttachment: true, bodyStructure: { type: "multipart/encrypted" } }));
    const { files, isReading } = useListedMailFiles({ messages, enabled: true, readIndex: async () => [], readFile });
    return <>{isReading ? "reading" : JSON.stringify([...files])}</>;
  }
  await render(<List ids={["a", "b"]} />);
  await render(<List ids={["a", "b", "c"]} />);
  expect(readFile.mock.calls.map(([{ id }]) => id)).toEqual(["a", "b", "c"]);
  expect(container.textContent).toBe(JSON.stringify([["a", false], ["b", undefined], ["c", true]]));
});

it("stops an attachment search after 100 mails without finds, until older mail is asked for", async () => {
  let search: ReturnType<typeof useMailFileSearch> | undefined;
  function Search(props: Partial<Parameters<typeof useMailFileSearch>[0]>) {
    const state = useMailFileSearch({ enabled: true, scope: "inbox", listed: 100, found: 0, isReading: false, ...props });
    React.useEffect(() => { search = state; });
    return null;
  }
  const isPaused = async (props: Partial<Parameters<typeof useMailFileSearch>[0]>) => {
    await render(<Search {...props} />);
    return search?.isPaused;
  };
  expect(await isPaused({ listed: 50 })).toBe(false);
  expect(await isPaused({ enabled: false })).toBe(false);
  expect(await isPaused({ found: 5 })).toBe(false);
  expect(await isPaused({})).toBe(true);
  await act(async () => search?.searchOlder());
  expect(search?.isPaused).toBe(false);
  expect(await isPaused({ listed: 200 })).toBe(true);
  expect(await isPaused({ scope: "archive" })).toBe(true);
});

it("opens one encrypted message inside readable text, and keeps the text when it does not open", async () => {
  const armored = `${PGP_MESSAGE_BEGIN}\n\nabc\n${PGP_MESSAGE_END}`;
  const mail = (id: string, bodyStructure: JmapEmailMessage["bodyStructure"] = { type: "text/plain" }): JmapEmailMessage => ({
    id, blobId: "raw", size: 10,
    textBody: [{ partId: "1", type: "text/plain" }], bodyValues: { 1: { value: `Hello\n${armored}\nList footer` } },
    bodyStructure,
  });
  const decrypt = jest.fn(async (_armored: string) => ({ plaintext: "opened" }));
  function Mail({ message, open }: { message: JmapEmailMessage; open: Parameters<typeof useEmbeddedPgpText>[1] }) {
    return <>{String(useEmbeddedPgpText(message, open))}</>;
  }
  await render(<Mail message={mail("one")} open={decrypt} />);
  expect(container.textContent).toBe("Hello\nopened\nList footer");
  expect(decrypt).toHaveBeenCalledWith(armored);
  await render(<Mail message={mail("two")} open={() => Promise.reject(new Error("No key"))} />);
  expect(container.textContent).toBe("null");
  await render(<Mail message={mail("signed", { type: "multipart/signed", subParts: [{ type: "text/plain" }, { type: "application/pgp-signature" }] })} open={decrypt} />);
  expect(container.textContent).toBe("null");
  expect(decrypt).toHaveBeenCalledTimes(1);
});
