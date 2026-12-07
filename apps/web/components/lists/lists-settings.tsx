"use client";

import { useId, useState } from "react";
import { Check, Copy, Users, X } from "lucide-react";
import {
  LIST_COUNTRIES,
  getErrorMessage,
  listSharePartner,
  listShareStatus,
  listsPreferencesSchema,
  parseListInvite,
  type ListSection,
  type ListShareInviteView,
  type ListShareView,
  type ListsPreferences,
} from "@workspace/calendar-core";
import type { ListSectionsChange } from "@workspace/calendar-client/use-lists";
import { Button } from "@workspace/ui/components/ui/button";
import { cn } from "@workspace/ui/lib/utils";
import { toast } from "@workspace/ui/lib/toast";

import { useListShareInvite, useListSharing, useListsPreferences } from "@/hooks/use-lists";

import { ListSectionsSettings } from "./list-sections-settings";

type SiteField = "animeSite" | "watchSite";

const FIELD_CLASS =
  "h-9 w-full min-w-0 rounded-[10px] border border-input-border bg-transparent px-3 text-[14px] text-foreground placeholder:text-muted-foreground max-md:h-11 max-md:text-base";
const LABEL_CLASS = "flex flex-col gap-1.5 text-[13.5px] font-medium text-foreground";
const HINT_CLASS = "text-[13px] font-normal text-muted-foreground";

function SiteInput({
  field,
  label,
  hint,
  preferences,
  save,
}: {
  field: SiteField;
  label: string;
  hint: string;
  preferences: ListsPreferences;
  save: (change: Partial<ListsPreferences>) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const errorId = `lists-${field}-error`;
  return (
    <label className={LABEL_CLASS}>
      {label}
      <span className={HINT_CLASS}>{hint}</span>
      <input
        defaultValue={preferences[field]}
        inputMode="url"
        maxLength={2048}
        placeholder="https://example.com/search?q={title}"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onBlur={(event) => {
          const value = event.target.value.trim();
          if (value === preferences[field]) return;
          const parsed = listsPreferencesSchema.shape[field].safeParse(value);
          if (!parsed.success) {
            setError(parsed.error.issues[0]?.message ?? "Enter a web address that starts with http or https.");
            return;
          }
          setError(null);
          save({ [field]: parsed.data });
        }}
        className={FIELD_CLASS}
      />
      {error ? (
        <span id={errorId} className="text-[13px] font-normal text-destructive">
          {error}
        </span>
      ) : null}
    </label>
  );
}

const SECTION_TITLE_CLASS = "text-[15px] font-[650] text-foreground";

function InviteLink({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard.writeText(link).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      },
      () => toast.error("The link could not be copied. Select it and copy it yourself."),
    );
  };
  return (
    <div className="flex flex-col gap-1.5">
      <div data-field className="flex items-center gap-1 rounded-[10px] border border-input-border pr-1">
        <input
          readOnly
          value={link}
          aria-label="Invite link"
          onFocus={(event) => event.target.select()}
          className="h-9 min-w-0 flex-1 border-0 bg-transparent px-3 text-[14px] text-foreground max-md:h-11 max-md:text-base"
        />
        <Button type="button" variant="ghost" size="icon-sm" aria-label={copied ? "Copied" : "Copy invite link"} onClick={copy}>
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        </Button>
      </div>
      <span className={HINT_CLASS}>
        It works once, for 7 days. Whoever opens it can join, so send it only to the person you share with.
      </span>
    </div>
  );
}

function JoinConfirm({ invite, onCancel }: { invite: ListShareInviteView; onCancel: () => void }) {
  const { join } = useListSharing();
  const inviter = invite.inviterName || invite.inviterEmail;
  const titleId = useId();
  return (
    <fieldset aria-labelledby={titleId} className="flex min-w-0 flex-col gap-1 rounded-[12px] bg-muted p-3">
      <p id={titleId} className="text-[14px] font-medium break-words text-foreground">
        Join {inviter}’s lists?
      </p>
      <p className={HINT_CLASS}>Your ideas move into the shared list, so {inviter} sees them too.</p>
      <div className="mt-2 flex gap-2">
        <Button type="button" size="sm" disabled={join.isPending} onClick={() => join.mutate(invite, { onSuccess: onCancel })}>
          {join.isPending ? "Joining…" : "Join"}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </fieldset>
  );
}

function JoinField({ initialCode }: { initialCode: string | null }) {
  const [text, setText] = useState(initialCode ?? "");
  const [checking, setChecking] = useState<string | null>(initialCode);
  const [typo, setTypo] = useState(false);
  const invite = useListShareInvite(checking);
  const errorId = useId();
  let error: string | null = null;
  if (typo) error = "Paste the whole invite link.";
  else if (invite.isError) error = getErrorMessage(invite.error, "This invite could not be read.");
  if (invite.data) return <JoinConfirm invite={invite.data} onCancel={() => setChecking(null)} />;
  return (
    <form
      className={LABEL_CLASS}
      onSubmit={(event) => {
        event.preventDefault();
        const valid = parseListInvite(text) !== null;
        setTypo(!valid);
        setChecking(valid ? text : null);
      }}
    >
      <label htmlFor={`${errorId}-input`}>Join someone’s lists</label>
      <span className={HINT_CLASS}>Paste the invite link they sent you.</span>
      <div className="flex gap-2">
        <input
          id={`${errorId}-input`}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setTypo(false);
          }}
          placeholder="https://…/lists#join=…"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          className={FIELD_CLASS}
        />
        <Button type="submit" variant="outline" className="h-9 shrink-0 max-md:h-11" disabled={!text.trim() || invite.isFetching}>
          {invite.isFetching ? "Checking…" : "Join"}
        </Button>
      </div>
      {error ? (
        <span id={errorId} className="text-[13px] font-normal text-destructive">
          {error}
        </span>
      ) : null}
    </form>
  );
}

function StopSharingConfirm({ partner, onCancel }: { partner: string | null; onCancel: () => void }) {
  const { end } = useListSharing();
  const titleId = useId();
  return (
    <fieldset aria-labelledby={titleId} className="flex min-w-0 flex-col gap-1 rounded-[12px] bg-muted p-3">
      <p id={titleId} className="text-[14px] font-medium break-words text-foreground">
        {partner ? `Stop sharing with ${partner}?` : "Stop sharing?"}
      </p>
      <p className={HINT_CLASS}>
        {partner ? "You each keep your own copy of every idea." : "Your ideas stay yours."}
      </p>
      <div className="mt-2 flex gap-2">
        <Button type="button" variant="destructive" size="sm" disabled={end.isPending} onClick={() => end.mutate()}>
          Stop sharing
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </fieldset>
  );
}

const TEXT_BUTTON_CLASS =
  "cursor-pointer rounded-sm outline-none underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring";

function ShareAction({ share, onStop }: { share: ListShareView | null; onStop: () => void }) {
  const { invite } = useListSharing();
  if (listSharePartner(share)) {
    return (
      <Button type="button" variant="outline" size="sm" onClick={onStop}>
        Stop sharing
      </Button>
    );
  }
  return (
    <Button type="button" variant="outline" size="sm" disabled={invite.isPending} onClick={() => invite.mutate()}>
      {invite.isPending ? "Making a link…" : share ? "New link" : "Invite"}
    </Button>
  );
}

/** Joining is one link under the line until it is wanted, or open at once when Lists was opened from an invite. */
function JoinLink({ joinCode }: { joinCode: string | null }) {
  const [joining, setJoining] = useState(joinCode !== null);
  if (joining) return <JoinField initialCode={joinCode} />;
  return (
    <p className={HINT_CLASS}>
      Got a link?{" "}
      <button type="button" className={cn(TEXT_BUTTON_CLASS, "text-accent")} onClick={() => setJoining(true)}>
        Join someone’s lists
      </button>
    </p>
  );
}

/** Sharing as one status line with its action; links, joining and confirmations open under it. */
function ListsSharing({ share, joinCode }: { share: ListShareView | null; joinCode: string | null }) {
  const { invite } = useListSharing();
  const [stopping, setStopping] = useState(false);
  const partner = listSharePartner(share);
  if (share?.ended) {
    return <p className={HINT_CLASS}>Sharing ended. Keeping your copy of every idea…</p>;
  }
  const { title, detail } = listShareStatus(share);
  const waiting = share !== null && !partner;
  const link = waiting ? (invite.data ?? share.inviteLink) : null;
  return (
    <section aria-labelledby="lists-sharing" className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Users className="size-[18px]" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <h3 id="lists-sharing" className="text-[15px] font-[650] break-words text-foreground">
            {title}
          </h3>
          <p className={cn(HINT_CLASS, "break-words")}>{detail}</p>
        </div>
        <ShareAction share={share} onStop={() => setStopping(true)} />
      </div>
      <div className="flex flex-col gap-3 pl-[52px] empty:hidden">
        {link ? <InviteLink link={link} /> : null}
        {stopping ? (
          <StopSharingConfirm partner={partner ? partner.name || partner.email : null} onCancel={() => setStopping(false)} />
        ) : null}
        {waiting && !stopping ? (
          <p className={HINT_CLASS}>
            <button type="button" className={cn(TEXT_BUTTON_CLASS, "text-destructive")} onClick={() => setStopping(true)}>
              Stop sharing
            </button>
          </p>
        ) : null}
        {share ? null : <JoinLink joinCode={joinCode} />}
      </div>
    </section>
  );
}

/** Lists settings: sharing, the board's sections, the country streaming is checked in and the sites that open what the services lack. */
export function ListsSettings({
  share,
  joinCode,
  sections,
  counts,
  onSaveSections,
  onClose,
}: {
  share: ListShareView | null | undefined;
  joinCode: string | null;
  sections: readonly ListSection[];
  counts: Record<string, number>;
  onSaveSections: (change: ListSectionsChange) => void;
  onClose: () => void;
}) {
  const { preferences, save: savePreferences } = useListsPreferences();
  const save = (change: Partial<ListsPreferences>) => {
    savePreferences(change).catch((error: unknown) => toast.error(getErrorMessage(error, "Lists settings could not be saved.")));
  };
  return (
    <div className="flex flex-col">
      <div className="flex items-center justify-between">
        <h2 className="text-[22px] leading-7 font-[650] text-foreground">Lists settings</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Lists settings"
          className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring max-md:size-11"
        >
          <X aria-hidden className="size-[18px]" />
        </button>
      </div>
      <div className="mt-6 flex flex-col gap-8">
        {share === undefined ? null : <ListsSharing share={share} joinCode={joinCode} />}
        <ListSectionsSettings sections={sections} counts={counts} shared={listSharePartner(share ?? null) !== null} save={onSaveSections} />
        <section aria-labelledby="lists-where-to-watch" className="flex flex-col gap-4">
          <h3 id="lists-where-to-watch" className={SECTION_TITLE_CLASS}>
            Where to watch
          </h3>
          <label className={LABEL_CLASS}>
            Country
            <span className={HINT_CLASS}>Netflix, Prime Video and Crunchyroll are checked here.</span>
            <select
              value={preferences.country}
              onChange={(event) => save({ country: event.target.value })}
              className={cn(FIELD_CLASS, "cursor-pointer")}
            >
              <option value="">Not set</option>
              {LIST_COUNTRIES.map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <SiteInput
            key={`anime:${preferences.animeSite}`}
            field="animeSite"
            label="Anime site"
            hint="Opens anime none of the three services has."
            preferences={preferences}
            save={save}
          />
          <SiteInput
            key={`watch:${preferences.watchSite}`}
            field="watchSite"
            label="Film and series site"
            hint="Opens films and series none of the three services has."
            preferences={preferences}
            save={save}
          />
          <p className={HINT_CLASS}>
            Put {"{title}"} in a site’s address where the title goes. To check where something streams, Solace asks JustWatch
            with its title and your country; neither is stored.
          </p>
        </section>
      </div>
    </div>
  );
}
