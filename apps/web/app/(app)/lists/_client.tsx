"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { LIST_CAT_ANY, LIST_CAT_MIN_IDEAS, countListIdeasBySection, listCatPool } from "@workspace/calendar-core";
import { PageLoadingOverlay } from "@workspace/ui/components/ui";
import { Drawer, DrawerContent, DrawerTitle } from "@workspace/ui/components/ui/drawer";
import { DRAWER_SLIDE_MS, MOTION_EASING, slideFadeIn } from "@workspace/ui/lib/motion";

import { CatButton, CatRoom } from "@/components/lists/list-cat";
import { ListDetail } from "@/components/lists/list-detail";
import { ListsBoard } from "@/components/lists/lists-board";
import { ListsColumn } from "@/components/lists/lists-column";
import { ListsSettings } from "@/components/lists/lists-settings";
import { deleteListIdea, useListDateEvents, useListIdeas, useListPicturesRefresh, useListSections } from "@/hooks/use-lists";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useSmoothRouter } from "@/hooks/use-smooth-router";
import { useSession } from "@/lib/auth-client";
import { completeAuthNavigation, isAuthNavigationPending } from "@/lib/auth-navigation";
import { LOGIN_PATH } from "@/lib/app-routes";

/** From here an open idea has its own sheet beside the board; narrower windows open it in a drawer. */
const DETAIL_BESIDE_QUERY = "(min-width: 1200px)";
const PHONE_QUERY = "(max-width: 767px)";

type Lists = ReturnType<typeof useListIdeas>;

function useLoginRedirect() {
  const { data: session, isPending } = useSession();
  const router = useSmoothRouter();
  const hasSession = Boolean(session?.user);
  const redirect = useEffectEvent(() => {
    if (isAuthNavigationPending()) return;
    const next = `${window.location.pathname}${window.location.search}`;
    router.startRouteTransition({ messageContext: "AUTH_FLOW" });
    completeAuthNavigation(`${LOGIN_PATH}?next=${encodeURIComponent(next)}`);
  });
  useEffect(() => {
    if (!isPending && !hasSession) redirect();
  }, [isPending, hasSession]);
  return { ready: !isPending && hasSession };
}

function DetailBeside({ label, children }: { label: string; children: React.ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const sheet = ref.current;
    if (!sheet) return;
    const enter = slideFadeIn(sheet, { x: 24 }, { duration: DRAWER_SLIDE_MS, easing: MOTION_EASING.soft });
    return () => enter?.cancel();
  }, []);
  return (
    <aside
      ref={ref}
      aria-label={label}
      className="w-[clamp(320px,30%,384px)] shrink-0 overflow-y-auto overscroll-contain rounded-sheet bg-card p-6 [scrollbar-width:thin]"
    >
      {children}
    </aside>
  );
}

/** An invite link's fragment; its secret never reached a server and is taken off the address once read. */
function readInviteFragment(): string | null {
  const { hash } = window.location;
  return hash.startsWith("#join=") ? hash : null;
}

/** On phones the cat comes up in a drawer; wider windows give it the board's place. */
function CatDrawer({ awake, onAwakeChange, buttonRef, children }: {
  awake: boolean;
  onAwakeChange: (awake: boolean) => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
  children: ReactNode;
}) {
  return (
    <Drawer open={awake} onOpenChange={onAwakeChange} direction="bottom">
      <DrawerContent
        aria-describedby={undefined}
        onEscapeKeyDown={(event) => {
          // Escape first closes the panel open inside it.
          if (event.target instanceof Element && event.target.closest("[role=dialog] [role=dialog]")) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          buttonRef.current?.focus();
        }}
        className="overflow-hidden border-t-0 bg-cat-wall p-0"
      >
        <DrawerTitle className="sr-only">The cat&apos;s pick</DrawerTitle>
        {children}
      </DrawerContent>
    </Drawer>
  );
}

function useCat() {
  const [awake, setAwake] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  return {
    awake,
    setAwake,
    buttonRef,
    close: () => {
      // The button is only back on the page, and can take the focus, once the board is.
      flushSync(() => setAwake(false));
      buttonRef.current?.focus();
    },
  };
}

function ListsWorkspace({ lists }: { lists: Lists }) {
  const [chosenKind, setKind] = useState<string | null>(null);
  const { sections, save: saveSections } = useListSections();
  // A section removed here or by the other account falls back to every idea.
  const kind = sections.some((section) => section.id === chosenKind) ? chosenKind : null;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [joinCode] = useState(readInviteFragment);
  const [settingsOpen, setSettingsOpen] = useState(joinCode !== null);
  useEffect(() => {
    if (joinCode) window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}`);
  }, [joinCode]);
  const beside = useMediaQuery(DETAIL_BESIDE_QUERY);
  const ideas = lists.ideas.data ?? [];
  const selected = ideas.find((idea) => idea.id === selectedId) ?? null;
  const phone = useMediaQuery(PHONE_QUERY);
  const { awake, setAwake, buttonRef: catButtonRef, close: closeCat } = useCat();
  const canPick = listCatPool(ideas, LIST_CAT_ANY, sections).length >= LIST_CAT_MIN_IDEAS;
  const show = (next: { id?: string | null; settings?: boolean }) => {
    setSelectedId(next.id ?? null);
    setSettingsOpen(next.settings ?? false);
  };
  const close = () => show({});
  const open = (id: string) => show({ id });
  const openSettings = () => show({ settings: true });
  const catRoom = <CatRoom lists={lists} section={kind} sections={sections} onOpen={open} onClose={closeCat} />;
  let detail: React.ReactNode = null;
  let label = "Idea";
  if (settingsOpen) {
    detail = (
      <ListsSettings
        share={lists.share.data}
        joinCode={joinCode}
        sections={sections}
        counts={countListIdeasBySection(ideas, sections)}
        onSaveSections={saveSections}
        onClose={close}
      />
    );
    label = "Lists settings";
  } else if (selected) {
    detail = (
      <ListDetail key={selected.id} idea={selected} lists={lists} sections={sections} onClose={close} onOpenSettings={openSettings} />
    );
    label = selected.content?.title ?? "Idea";
  }

  return (
    <div className="flex h-dvh gap-4 overflow-hidden p-3.5 max-md:h-auto max-md:min-h-dvh max-md:flex-col max-md:gap-2 max-md:overflow-visible max-md:p-0">
      <ListsColumn
        lists={lists}
        ideas={ideas}
        kind={kind}
        sections={sections}
        onKindChange={(next) => {
          setKind(next);
          setAwake(false);
        }}
        onOpenSettings={openSettings}
        onOpen={open}
        className="w-[clamp(280px,24vw,362px)] shrink-0 max-md:w-full"
      />
      <main className="flex min-h-0 min-w-0 flex-1 gap-3">
        {awake && !phone ? (
          <section aria-label="The cat's pick" className="relative flex min-h-0 min-w-0 flex-1 flex-col rounded-sheet bg-cat-wall">
            {catRoom}
          </section>
        ) : (
          <ListsBoard
            state={lists.state}
            ideas={ideas}
            kind={kind}
            sections={sections}
            selectedId={selectedId}
            update={lists.update}
            onOpen={open}
            onDelete={(idea) => {
              deleteListIdea(lists, idea);
              if (idea.id === selectedId) close();
            }}
            onShowAll={() => setKind(null)}
            onRetry={lists.retry}
            cat={canPick ? <CatButton ref={catButtonRef} onClick={() => setAwake(true)} /> : null}
          />
        )}
        {beside && detail ? <DetailBeside label={label}>{detail}</DetailBeside> : null}
      </main>
      {beside ? null : (
        <Drawer open={detail !== null} onOpenChange={(open) => {
            if (open) return;
            // A field saves what was typed when it is left, which closing alone would skip.
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
            close();
          }} direction="bottom">
          <DrawerContent responsive aria-describedby={undefined} className="flex flex-col overflow-hidden bg-card p-0">
            <DrawerTitle className="sr-only">{label}</DrawerTitle>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pt-2 pb-8">{detail}</div>
          </DrawerContent>
        </Drawer>
      )}
      {phone ? <CatDrawer awake={awake} onAwakeChange={setAwake} buttonRef={catButtonRef}>{catRoom}</CatDrawer> : null}
    </div>
  );
}

export function ListsPageContent() {
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const { ready } = useLoginRedirect();
  const lists = useListIdeas();
  useListPicturesRefresh();
  useListDateEvents();

  return (
    <>
      {mounted && ready ? <ListsWorkspace lists={lists} /> : null}
      <PageLoadingOverlay
        isLoading={!mounted || !ready || lists.state === "loading"}
        messageContext={ready ? "LISTS_LOAD" : "AUTH_FLOW"}
        enableCycling
        priority
      />
    </>
  );
}
