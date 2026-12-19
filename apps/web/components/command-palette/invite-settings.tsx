"use client";

import React, { useRef, useState } from "react";
import {
  UserPlus,
  Copy,
  Check,
  Mail,
  Loader2,
  RotateCcw,
} from "lucide-react";
import type { InviteRecord } from "@workspace/calendar-client";
import { toast } from "@workspace/ui/lib/toast";
import {
  useCreateInvite,
  useInvites,
  useRevokeInvite,
} from "@/hooks/use-invites";
import { format } from "date-fns";
import {
  PaletteButton,
  PaletteEmptyState,
  PaletteIconBox,
  PaletteSection,
  PaletteView,
} from "./palette-ui";
import { PALETTE_INPUT_CLASS } from "./palette-styles";
import { SimpleTooltip } from "@workspace/ui/components/ui/tooltip";
import { confirmActionToast } from "@/components/settings/settings-confirm-toast";

interface InviteSettingsProps {
  goBack: () => void;
}

type SectionMessage =
  | { kind: "success"; text: string }
  | { kind: "warning"; text: string }
  | { kind: "error"; text: string }
  | null;

const STATUS_LABELS: Record<InviteRecord["status"], string> = {
  pending: "Pending",
  claimed: "Claimed",
  accepted: "Accepted",
  revoked: "Revoked",
};

const STATUS_COLORS: Record<InviteRecord["status"], string> = {
  pending: "text-warning",
  claimed: "text-info",
  accepted: "text-success",
  revoked: "text-muted-foreground line-through",
};

function isInviteActive(invite: InviteRecord): boolean {
  return invite.status === "pending" || invite.status === "claimed";
}

function isInviteExpired(invite: InviteRecord): boolean {
  return new Date(invite.expiresAt) < new Date();
}

function InviteRow({
  invite,
  onRevoke,
  revoking,
}: {
  invite: InviteRecord;
  onRevoke: (id: string) => void;
  revoking: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const revokeRef = useRef<HTMLButtonElement>(null);
  const isActive = isInviteActive(invite);
  const isExpired = isActive && isInviteExpired(invite);
  const isInactive = invite.status === "revoked" || isExpired;

  async function copyToken() {
    await navigator.clipboard.writeText(invite.token);
    setCopied(true);
    toast.success("Invite token copied.");
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="flex items-start gap-3 py-2.5">
      <PaletteIconBox boxed>
        <Mail className="size-4" />
      </PaletteIconBox>
      <div className="min-w-0 flex-1">
        <p
          className={`truncate text-[14px] leading-[1.35] font-medium ${
            isInactive ? "text-muted-foreground" : "text-foreground"
          }`}
        >
          {invite.email}
        </p>
        <div className="mt-0.5 flex items-center gap-2 text-[13px] leading-[1.35]">
          <span className={STATUS_COLORS[invite.status]}>
            {STATUS_LABELS[invite.status]}
            {isExpired ? " (expired)" : ""}
          </span>
          <span className="text-muted-foreground/60">·</span>
          <span className="text-muted-foreground">
            {format(new Date(invite.createdAt), "MMM d, yyyy")}
          </span>
        </div>
        {isActive && !isExpired && (
          <div className="mt-1.5 flex items-center gap-1.5">
            <code className="max-w-[180px] truncate rounded-[6px] bg-muted px-2 py-0.5 font-mono text-xs text-foreground ring-1 ring-inset ring-border">
              {invite.token}
            </code>
            <SimpleTooltip content="Copy invite token">
              <button
                type="button"
                onClick={copyToken}
                className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md bg-muted text-muted-foreground ring-1 ring-inset ring-border outline-none transition-colors hover:bg-foreground/[0.08] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-foreground/[0.12]"
                aria-label="Copy invite token"
              >
                {copied ? (
                  <Check className="size-3.5 text-success" />
                ) : (
                  <Copy className="size-3.5" />
                )}
              </button>
            </SimpleTooltip>
          </div>
        )}
      </div>
      {isActive && !isExpired && (
        <PaletteButton
          variant="destructive"
          ref={revokeRef}
          onClick={() =>
            confirmActionToast({
              id: `confirm-revoke-invite-${invite.id}`,
              title: `Revoke the invite for “${invite.email}”?`,
              description:
                "Their invite token stops working, so they can’t use it to sign up.",
              confirmLabel: "Revoke invite",
              destructive: true,
              onConfirm: () => onRevoke(invite.id),
              onCancel: () =>
                requestAnimationFrame(() => revokeRef.current?.focus()),
            })
          }
          disabled={revoking}
          loading={revoking}
          aria-label="Revoke invite"
        >
          Revoke
        </PaletteButton>
      )}
    </div>
  );
}

function showInviteFeedback(message: SectionMessage) {
  if (!message) return;
  if (message.kind === "success") toast.success(message.text);
  else if (message.kind === "warning") toast.warning(message.text);
  else toast.error(message.text);
}

export function InviteSettings({ goBack }: InviteSettingsProps) {
  const [email, setEmail] = useState("");
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const { data, isLoading, refetch } = useInvites();

  const createMutation = useCreateInvite({
    onCreated: () => setEmail(""),
    onFeedback: showInviteFeedback,
  });

  const revokeMutation = useRevokeInvite({
    onRevoked: () => setRevokingId(null),
    onFeedback: showInviteFeedback,
  });

  function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed) {
      toast.error("Enter an email address to invite.");
      return;
    }
    createMutation.mutate(trimmed);
  }

  function handleRevoke(id: string) {
    setRevokingId(id);
    revokeMutation.mutate(id);
  }

  const invites = data?.invites ?? [];
  const activeInvites = invites.filter(
    (invite) => isInviteActive(invite) && !isInviteExpired(invite),
  );
  const inactiveInvites = invites.filter(
    (invite) => !isInviteActive(invite) || isInviteExpired(invite),
  );

  return (
    <PaletteView
      title="Invites"
      subtitle="Invite someone to join Solace. They'll receive a token to use at sign-up."
      backLabel="General"
      onBack={goBack}
      actions={
        <SimpleTooltip content="Refresh invites">
          <button
            type="button"
            onClick={() => refetch()}
            aria-label="Refresh invites"
            className="flex size-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <RotateCcw className="size-3.5" />
          </button>
        </SimpleTooltip>
      }
    >
      <form onSubmit={handleCreate} className="mt-4 flex gap-2 pb-2">
        <div className="flex-1">
          <input
            id="invite-email"
            aria-label="Email address to invite"
            type="email"
            placeholder="friend@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={createMutation.isPending}
            className={PALETTE_INPUT_CLASS}
            autoComplete="off"
          />
        </div>
        <PaletteButton
          type="submit"
          variant="primary"
          loading={createMutation.isPending}
          className="h-11 shrink-0 md:h-9"
        >
          {createMutation.isPending ? null : <UserPlus className="size-4" />}
          Invite
        </PaletteButton>
      </form>

      {isLoading ? (
        <div className="flex items-center justify-center py-8">
          <Loader2 className="size-5 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <>
          {activeInvites.length > 0 && (
            <PaletteSection label="Active Invites">
              {activeInvites.map((invite) => (
                <InviteRow
                  key={invite.id}
                  invite={invite}
                  onRevoke={handleRevoke}
                  revoking={revokingId === invite.id}
                />
              ))}
            </PaletteSection>
          )}

          {inactiveInvites.length > 0 && (
            <PaletteSection label="Past Invites">
              {inactiveInvites.map((invite) => (
                <InviteRow
                  key={invite.id}
                  invite={invite}
                  onRevoke={handleRevoke}
                  revoking={revokingId === invite.id}
                />
              ))}
            </PaletteSection>
          )}

          {invites.length === 0 && (
            <PaletteEmptyState>
              <span className="block text-[15px]">No invites yet</span>
              <span className="block text-muted-foreground">
                Invite someone above to get started
              </span>
            </PaletteEmptyState>
          )}
        </>
      )}
    </PaletteView>
  );
}
