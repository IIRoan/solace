"use client";

import { useRouter } from "next/navigation";
import { Settings2 } from "lucide-react";
import { countListIdeasBySection, type ListIdea, type ListSection } from "@workspace/calendar-core";
import { WorkspaceHeader } from "@workspace/ui/components/layout";
import { Button } from "@workspace/ui/components/ui/button";
import { cn } from "@workspace/ui/lib/utils";

import { ConnectionStatusCard } from "@/components/workspace/connection-status-card";
import { SignOutPrompt, useSignOutPrompt } from "@/components/workspace/sign-out-prompt";
import { handleLogout } from "@/hooks/use-dashboard-user-actions";
import { LISTS_PATH, type useListIdeas } from "@/hooks/use-lists";
import { SETTINGS_PATH } from "@/lib/app-routes";
import { useSession } from "@/lib/auth-client";
import { resolveAvatarUrl } from "@/lib/profile-picture";

import { ListsSearch } from "./lists-search";
import { DoingList, KindSwitch } from "./lists-sidebar";

function ListsHeader({ className }: { className?: string }) {
  const { data: session } = useSession();
  const router = useRouter();
  const { requestSignOut, signOutPrompt } = useSignOutPrompt(
    () => void handleLogout().catch(() => undefined),
  );
  return (
    <>
      <WorkspaceHeader
        activeApp="lists"
        user={{
          name: session?.user.name || "Unknown User",
          email: session?.user.email || "",
          avatar: resolveAvatarUrl(session?.user.image),
        }}
        onLogout={requestSignOut}
        onOpenSettings={() => router.push(`${SETTINGS_PATH}?from=${encodeURIComponent(LISTS_PATH)}`)}
        listsHref={LISTS_PATH}
        className={className}
      />
      <SignOutPrompt {...signOutPrompt} />
    </>
  );
}

/** Lists' left column: the search field that adds ideas, the kind filter, what is in progress and, at its foot, Lists settings. */
export function ListsColumn({
  lists,
  ideas,
  kind,
  sections,
  onKindChange,
  onOpenSettings,
  onOpen,
  className,
}: {
  lists: ReturnType<typeof useListIdeas>;
  ideas: ListIdea[];
  kind: string | null;
  sections: readonly ListSection[];
  onKindChange: (kind: string | null) => void;
  onOpenSettings: () => void;
  onOpen: (id: string) => void;
  className?: string;
}) {
  const counts = countListIdeasBySection(ideas, sections);
  return (
    <div className={cn("flex min-h-0 flex-col", className)}>
      <ListsHeader className="pr-1 pl-3.5 md:h-[74px] md:pt-1 max-md:h-[60px] max-md:px-4" />
      <div className="shrink-0 px-3.5 max-md:px-4">
        <ListsSearch lists={lists} kind={kind} sections={sections} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3.5 pb-3 [scrollbar-width:none] max-md:px-4">
        <KindSwitch kind={kind} total={ideas.length} counts={counts} sections={sections} onChange={onKindChange} />
        {lists.state === "ready" ? <DoingList ideas={ideas} kind={kind} sections={sections} onOpen={onOpen} /> : null}
      </div>
      <ConnectionStatusCard className="mx-3.5 mt-2 max-md:mx-4" />
      <div className="shrink-0 px-4 pt-2 max-md:px-[18px] max-md:pb-2">
        <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={onOpenSettings} disabled={!lists.enabled}>
          <Settings2 aria-hidden />
          Lists settings
        </Button>
      </div>
    </div>
  );
}
