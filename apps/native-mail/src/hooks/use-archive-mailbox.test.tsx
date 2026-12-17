/** @jest-environment jsdom */

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { QUERY_KEYS } from "@workspace/native-core/lib/query-keys";
import type { MailRuntime } from "../lib/mail/mail-runtime";
import type { JmapMailbox } from "../lib/mail/types";
import { useArchiveMailbox } from "./use-archive-mailbox";

const inbox: JmapMailbox = { id: "inbox", name: "Inbox", role: "inbox" };
const archive: JmapMailbox = { id: "arc", name: "Archive", role: "archive" };

async function resolveWith(runtime: Partial<MailRuntime>, queryClient: QueryClient) {
  let resolve: (() => Promise<string>) | null = null;
  function Probe() {
    resolve = useArchiveMailbox(runtime as MailRuntime);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <Probe />
      </QueryClientProvider>,
    ),
  );
  let id: string | undefined;
  await act(async () => {
    id = await resolve?.();
  });
  await act(async () => root.unmount());
  return id;
}

describe("useArchiveMailbox", () => {
  it("creates the Archive folder once and shows it in the mailbox list", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const ensureArchiveMailbox = jest.fn(async () => archive);
    const runtime: Partial<MailRuntime> = {
      mailboxes: [inbox],
      client: { ensureArchiveMailbox } as Partial<MailRuntime["client"]> as MailRuntime["client"],
    };
    const queryClient = new QueryClient();
    queryClient.setQueryData(QUERY_KEYS.mailRuntime(), runtime);

    await expect(resolveWith(runtime, queryClient)).resolves.toBe("arc");
    await expect(resolveWith(runtime, queryClient)).resolves.toBe("arc");

    const cached = queryClient.getQueryData<MailRuntime>(QUERY_KEYS.mailRuntime());
    expect(cached?.mailboxes.map((mailbox) => mailbox.id)).toEqual(["inbox", "arc"]);
  });
});
