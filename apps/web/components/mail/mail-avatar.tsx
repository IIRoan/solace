"use client";

import { senderLogoDomainFor, type SenderLogoFields } from "@workspace/calendar-core";
import { IdentityAvatar } from "@workspace/ui/components/ui/identity-avatar";
import { SolaceAvatar } from "@/components/solace-avatar";

export function SenderAvatar({
  email,
  name,
  message,
  className,
}: {
  email: string;
  name?: string;
  /** The mail this sender wrote; its logo shows only when its From is this address and passed DMARC. */
  message?: SenderLogoFields | null;
  className?: string;
}) {
  // Nothing can be looked up without an address, so the mark is drawn from the name.
  if (!email) return <IdentityAvatar name={name} className={className} />;
  return (
    <SolaceAvatar
      email={email}
      name={name}
      logoDomain={senderLogoDomainFor(email, message)}
      className={className}
      title={name || email}
    />
  );
}
