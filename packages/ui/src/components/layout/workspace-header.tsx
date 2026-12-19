"use client";

import * as React from "react";
import Link from "next/link";

import { cn } from "@workspace/ui/lib/utils";
import { type User } from "@workspace/ui/components/calendar/types";
import { NavUser } from "@workspace/ui/components/navigation/nav-user";
import { Button } from "@workspace/ui/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@workspace/ui/components/ui/tooltip";

/** Lists has no title in the switch; it opens from the account menu. */
export type WorkspaceApp = "calendar" | "mail" | "lists";

const APPS = [
  { id: "mail", label: "Mail", href: "/mail" },
  { id: "calendar", label: "Calendar", href: "/calendar" },
] as const;

export interface WorkspaceAction {
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
}

export interface WorkspaceHeaderProps {
  activeApp: WorkspaceApp;
  /** Unread mail, shown beside Mail while Calendar is open. */
  unreadMail?: number;
  user?: User;
  onLogout?: () => void;
  onOpenSettings?: () => void;
  /** Set only for accounts with Lists, which the account menu then opens. */
  listsHref?: string;
  /** Compose or New event, the one accent control of the view. */
  primaryAction?: WorkspaceAction;
  className?: string;
}

/** The page title doubles as the switch between the two apps, beside the primary action and the account. */
export function WorkspaceHeader({
  activeApp,
  unreadMail = 0,
  user,
  onLogout,
  onOpenSettings,
  listsHref,
  primaryAction,
  className,
}: WorkspaceHeaderProps) {
  return (
    <header className={cn("@container flex shrink-0 items-center gap-3 max-md:gap-2", className)}>
      <nav aria-label="Apps" className="flex min-w-0 flex-1 items-baseline gap-[0.85em] text-[clamp(20px,(100cqw-104px)/7.1,32px)] leading-10 font-[650]">
        {APPS.map((app) => {
          const active = app.id === activeApp;
          const count = app.id === "mail" && !active ? unreadMail : 0;
          return (
            <Link
              key={app.id}
              href={app.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "relative rounded-md transition-colors duration-150",
                active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {app.label}{" "}
              {count > 0 ? (
                <span className="absolute top-0 left-full ml-1 text-[15px] leading-5 font-[650] text-accent tabular-nums">
                  {count > 99 ? "99+" : count}
                  <span className="sr-only"> unread</span>
                </span>
              ) : null}
            </Link>
          );
        })}
      </nav>
      {primaryAction ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="icon"
              className="size-10 shrink-0 rounded-xl shadow-none max-md:size-11 max-md:rounded-[15px]"
              onClick={primaryAction.onClick}
              aria-label={primaryAction.label}
            >
              {primaryAction.icon}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{primaryAction.label}</TooltipContent>
        </Tooltip>
      ) : null}
      {user ? (
        <NavUser
          user={user}
          onLogout={onLogout}
          onOpenSettings={onOpenSettings}
          listsHref={listsHref}
          listsCurrent={activeApp === "lists"}
        />
      ) : null}
    </header>
  );
}
