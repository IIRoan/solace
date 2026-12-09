"use client";

import { IdentityAvatar } from "@workspace/ui/components/ui/identity-avatar";
import { isSolaceProfileAvatarUrl } from "@workspace/calendar-core";
import { useSenderLogo } from "@/hooks/use-sender-logo";
import { useSolaceProfileImage } from "@/hooks/use-solace-profile-image";
import { resolveAvatarUrl } from "@/lib/profile-picture";

export function SolaceAvatar({
  email,
  name,
  src,
  logoDomain,
  className,
  title,
}: {
  email?: string | null;
  name?: string | null;
  src?: string | null;
  /** Set only from `verifiedSenderLogoDomain`, so an unverified sender never asks for a logo. */
  logoDomain?: string | null;
  className?: string;
  title?: string;
}) {
  const resolvedSrc = resolveAvatarUrl(src);
  const lookedUp = useSolaceProfileImage(email, { enabled: !resolvedSrc });
  const displaySrc = resolvedSrc || lookedUp;
  const logo = useSenderLogo(displaySrc ? null : logoDomain);

  return (
    <IdentityAvatar
      email={email}
      name={name}
      src={displaySrc}
      logo={logo}
      className={className}
      title={title}
      crossOrigin={
        isSolaceProfileAvatarUrl(displaySrc) ? "use-credentials" : undefined
      }
    />
  );
}
