/** @jest-environment jsdom */

import React, { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ComposeMode } from "@/lib/mail/compose-request";
import type { JmapEmailMessage } from "@/lib/mail/types";
import { useComposeIdentity } from "./use-compose-identity";

jest.mock("@/lib/mail/use-mail", () => ({ resolveComposeContext: () => null }));

const runtime = {
  pickerIdentities: [
    { id: "a", email: "alex@solace.test", name: "Alex" },
    { id: "w", email: "work@solace.test", name: "Work" },
  ],
} as never;
let root: Root;
let latest: ReturnType<typeof useComposeIdentity>;

function Probe(props: { message: JmapEmailMessage | null; mode?: ComposeMode; auto?: boolean }) {
  const identity = useComposeIdentity({ runtime, sourceMessage: props.message, mode: props.mode, autoSelectReplyIdentity: props.auto ?? true });
  useLayoutEffect(() => {
    latest = identity;
  });
  return null;
}
const render = (props: React.ComponentProps<typeof Probe>) => act(() => root.render(<Probe {...props} />));
const mail = (fields: Partial<JmapEmailMessage>): JmapEmailMessage => ({ id: "m", from: [{ email: "shop@example.com" }], ...fields });

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.createElement("div"));
});
afterEach(() => act(() => root.unmount()));

it("answers from the plus address a message was sent to and forwards from the mailbox behind it", () => {
  const message = mail({ to: [{ email: "work+shop@solace.test" }] });
  render({ message, mode: "reply" });
  expect(latest.selectedIdentity).toEqual({ id: "w+shop", email: "work+shop@solace.test", name: "Work" });
  render({ message, mode: "forward" });
  expect(latest.selectedIdentityId).toBe("w");
  render({ message, mode: "reply", auto: false });
  expect(latest.selectedIdentityId).toBe("a");
});

it("picks no plus address when several of the user's addresses were written to", () => {
  render({ message: mail({ to: [{ email: "work+shop@solace.test" }, { email: "alex+shop@solace.test" }] }), mode: "reply" });
  expect(latest.selectedIdentity?.email).not.toContain("+");
});

it("reopens a draft from the address it was saved with, and an unavailable one from the first identity", () => {
  render({ message: mail({ from: [{ email: "work+shop@solace.test" }] }), mode: "draft", auto: false });
  expect(latest.selectedIdentityId).toBe("w+shop");
  render({ message: mail({ from: [{ email: "old@solace.test" }] }), mode: "draft" });
  expect(latest.selectedIdentityId).toBe("a");
});

it("keeps a picked address over the one the message asks for", () => {
  const message = mail({ to: [{ email: "work+shop@solace.test" }] });
  render({ message, mode: "reply" });
  expect(latest.changed).toBe(false);
  act(() => latest.pick("a+orders"));
  expect(latest.selectedIdentity?.email).toBe("alex+orders@solace.test");
  expect(latest.changed).toBe(true);
  // An autosave may have stored the other sender by now, so switching back is a change to save too.
  act(() => latest.pick("w+shop"));
  expect(latest.changed).toBe(true);
});
