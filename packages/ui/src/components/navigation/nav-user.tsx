import Link from "next/link";
import { Check, List, LogOut, Settings } from "lucide-react";

import { IdentityAvatar } from "@workspace/ui/components/ui/identity-avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@workspace/ui/components/ui/dropdown-menu";
import { useDropdownShortcuts } from "@workspace/ui/hooks/use-keyboard-shortcuts";
import { useShortcutLabel } from "@workspace/ui/hooks/use-shortcut-label";
import { User } from "@workspace/ui/components/calendar/types";

/** The account avatar beside the app title, opening Lists for accounts that have it, Settings and Sign out. */
export function NavUser({
  user,
  onLogout,
  onOpenSettings,
  listsHref,
  listsCurrent = false,
}: {
  user: User;
  onLogout?: () => void;
  onOpenSettings?: () => void;
  /** Set only for accounts with Lists. */
  listsHref?: string;
  listsCurrent?: boolean;
}) {
  useDropdownShortcuts([
    { key: "s", action: () => onOpenSettings?.() },
    { key: "l", action: () => onLogout?.() },
  ]);
  const settingsShortcut = useShortcutLabel("S");
  const signOutShortcut = useShortcutLabel("L");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Account menu, ${user.name || user.email}`}
          className="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-xl outline-none transition-colors hover:bg-hover data-[state=open]:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
        >
          <IdentityAvatar
            email={user.email}
            name={user.name}
            src={user.avatar}
            className="size-9 shrink-0"
            title={user.name}
          />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-60" side="bottom" align="end" sideOffset={8}>
        <div className="flex items-center gap-2 px-2 py-1.5">
          <IdentityAvatar
            email={user.email}
            name={user.name}
            src={user.avatar}
            className="size-8 shrink-0"
          />
          <div className="grid min-w-0 leading-[130%]">
            <span className="truncate text-[15px] text-foreground">
              {user.name}
            </span>
            <span className="truncate text-[13px] text-muted-foreground">
              {user.email}
            </span>
          </div>
        </div>
        <DropdownMenuSeparator />
        {listsHref ? (
          <>
            <DropdownMenuGroup>
              <DropdownMenuItem asChild>
                <Link href={listsHref} aria-current={listsCurrent ? "page" : undefined}>
                  <List size={16} />
                  Lists
                  {listsCurrent ? <Check aria-hidden size={16} className="ml-auto" /> : null}
                </Link>
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuGroup>
          <DropdownMenuItem onClick={onOpenSettings}>
            <Settings size={16} />
            Settings
            <DropdownMenuShortcut>{settingsShortcut}</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onLogout}>
            <LogOut size={16} />
            Sign out
            <DropdownMenuShortcut>{signOutShortcut}</DropdownMenuShortcut>
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
