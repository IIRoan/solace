"use client";

import { senderInitial, senderKind, senderStamp } from "@workspace/calendar-core";

import { cn } from "@workspace/ui/lib/utils";

import { Avatar, AvatarFallback, AvatarImage } from "./avatar";

/** A profile picture, else a verified brand logo or letter tile for organisations, else a person's stamp. */
export function IdentityAvatar({
  email,
  name,
  src,
  logo,
  className,
  title,
  crossOrigin,
  onImageLoadedChange,
}: {
  email?: string | null;
  name?: string | null;
  src?: string | null;
  /** A verified BIMI logo from the API; never a URL on another host. */
  logo?: string | null;
  className?: string;
  title?: string;
  crossOrigin?: "" | "anonymous" | "use-credentials";
  onImageLoadedChange?: (loaded: boolean) => void;
}) {
  const label = title ?? name ?? email ?? "Avatar";
  const tile = !src && (Boolean(logo) || senderKind(email) === "organization");

  return (
    <Avatar
      className={cn("@container size-8 shrink-0", tile && "rounded-[30%]", className)}
    >
      {src ? (
        <AvatarImage
          src={src}
          alt={label}
          referrerPolicy="no-referrer"
          onLoadingStatusChange={(status) => onImageLoadedChange?.(status === "loaded")}
          {...(crossOrigin ? { crossOrigin } : {})}
        />
      ) : null}
      {/* A remounted row's cached picture loads within the delay, so it never flashes the mark first. */}
      <AvatarFallback
        className={cn("bg-transparent", tile && "rounded-[30%]")}
        delayMs={src ? 300 : undefined}
      >
        {logo && !src ? (
          <img src={logo} alt={label} className="size-full object-cover" />
        ) : tile ? (
          <span
            role="img"
            aria-label={label}
            className="flex size-full items-center justify-center bg-foreground/7 text-[46cqw] font-medium text-muted-foreground"
          >
            {senderInitial(name, email)}
          </span>
        ) : (
          <SenderStamp seed={email || name} label={label} />
        )}
      </AvatarFallback>
    </Avatar>
  );
}

function SenderStamp({ seed, label }: { seed?: string | null; label: string }) {
  const stamp = senderStamp(seed);
  return (
    <svg viewBox="0 0 40 40" role="img" aria-label={label} className="size-full">
      <rect width="40" height="40" fill={stamp.ground} />
      <path d={stamp.path} fill={stamp.ink} transform={`rotate(${stamp.rotation} 20 20)`} />
    </svg>
  );
}
