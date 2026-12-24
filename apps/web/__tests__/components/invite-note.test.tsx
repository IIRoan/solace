/** @jest-environment jsdom */

import React from "react";
import { expect, it, jest } from "@jest/globals";
import { renderToStaticMarkup } from "react-dom/server";

jest.mock("lucide-react", () => ({ CalendarDays: () => null, Loader2: () => null, Trash2: () => null }));
jest.mock("@workspace/ui/components/calendar", () => ({ getEventColorStyles: () => ({}) }));
jest.mock("@workspace/ui/components/ui/button", () => ({ Button: () => null }));

import { InviteNote } from "@/components/mail/message-reader/message-reader-calendar-cards";

type Controller = React.ComponentProps<typeof InviteNote>["controller"];

const MASKED = "33mlvoaoncwjahoj.aa48g7xuzj6gnzvlsmlj1l9s@solace.test";
const note = (to: string, inviteDeclined = false) => {
  const controller = {
    inviteDeclined,
    props: {
      identities: [{ id: "i1", name: "Alex", email: "alex@solace.test" }],
      message: { id: "m1", from: [{ email: "hello@shop.example" }], to: [{ email: to }] },
    },
  } as unknown as Controller; // Only the fields the note reads.
  return renderToStaticMarkup(<InviteNote controller={controller} cancelled={false} />);
};

it("names the address the organiser will see for an invitation sent to a masked address", () => {
  expect(note(MASKED)).toContain("the organiser will see alex@solace.test");
});

it("says nothing about the sender for the account's own address or once the invitation was declined", () => {
  expect(note("alex@solace.test")).toBe("");
  expect(note(MASKED, true)).not.toContain("will see");
});
