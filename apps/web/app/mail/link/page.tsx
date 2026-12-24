import type { Metadata } from "next";
import { metadata as mailMetadata } from "@/app/(app)/mail/layout";
import { MailLinkPageContent } from "./_client";

/** Outside the signed-in routes, whose session check mounts a page twice and would lose the link id the first mount took. */
export const metadata: Metadata = {
  icons: mailMetadata.icons,
  title: "Open link",
  referrer: "no-referrer",
  robots: { index: false },
};

export default function MailLinkPage() {
  return <MailLinkPageContent />;
}
