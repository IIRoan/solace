import { useEffect, useState } from "react";
import { createMailLinkRewriter, registerMailLinks } from "@/lib/mail/mail-link-handoff";

/** Hands off the links rendered from `content`; call the returned rewriter during render. */
export function useMailLinkRewriter(content: string, confirmExternalLinks: boolean) {
  const [scope, setScope] = useState(() => ({ content, confirmExternalLinks, token: crypto.randomUUID() }));
  // A new link set gets new ids, so a link page still resolving an old id never receives a different link.
  if (scope.content !== content || scope.confirmExternalLinks !== confirmExternalLinks) {
    setScope({ content, confirmExternalLinks, token: crypto.randomUUID() });
  }
  const { links, rewriteLink } = createMailLinkRewriter(scope.token, confirmExternalLinks);
  // The compiler can reuse one rewriter across renders that add links, so every commit registers all it holds.
  useEffect(() => registerMailLinks(links));
  return rewriteLink;
}
