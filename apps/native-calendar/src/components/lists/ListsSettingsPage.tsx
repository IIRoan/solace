import React, { useMemo, useState } from "react";
import { Alert, Pressable, Share, StyleSheet, Text, type TextStyle, type ViewStyle } from "react-native";
import {
  LIST_COUNTRIES,
  getErrorMessage,
  listCountryName,
  listSharePartner,
  listShareStatus,
  listsPreferencesSchema,
  parseListInvite,
  type ListShareInviteView,
  type ListsPreferences,
} from "@workspace/calendar-core";
import type { ThemeTokens } from "@workspace/design-tokens";
import { SheetSubPage, useSheetPageNavigator } from "@workspace/native-core/components/sheet/SheetPageStack";
import {
  SheetButton,
  SheetGroup,
  SheetItem,
  SheetMessage,
  SheetScroll,
  SheetSection,
  SheetTextField,
} from "@workspace/native-core/components/sheet/SheetSections";
import { useTheme } from "@workspace/native-core/providers/ThemeProvider";
import {
  useNativeListIdeas,
  useNativeListShareInvite,
  useNativeListSharing,
  useNativeListsPreferences,
} from "../../hooks/use-lists";
import { LISTS_COUNTRY_PAGE } from "../../lib/lists-sheet";
import { ListSectionsSection } from "./ListSectionPages";

type SiteField = "animeSite" | "watchSite";

function SiteSection({
  field,
  title,
  footer,
  preferences,
  save,
}: {
  field: SiteField;
  title: string;
  footer: string;
  preferences: ListsPreferences;
  save: (change: Partial<ListsPreferences>) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  return (
    <SheetSection title={title} footer={footer}>
      <SheetGroup>
        <SheetTextField
          defaultValue={preferences[field]}
          placeholder="https://example.com/search?q={title}"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          maxLength={2048}
          onEndEditing={(event) => {
            const value = event.nativeEvent.text.trim();
            if (value === preferences[field]) return;
            const parsed = listsPreferencesSchema.shape[field].safeParse(value);
            if (!parsed.success) {
              setError(parsed.error.issues[0]?.message ?? "Enter a web address that starts with http or https.");
              return;
            }
            setError(null);
            save({ [field]: parsed.data });
          }}
          accessibilityLabel={title}
        />
      </SheetGroup>
      {error ? <SheetMessage tone="destructive" text={error} /> : null}
    </SheetSection>
  );
}

function confirmStopSharing(partner: string | null, stop: () => void) {
  Alert.alert(
    partner ? `Stop sharing with ${partner}?` : "Stop sharing?",
    partner ? "You each keep your own copy of every idea." : "Your ideas stay yours.",
    [
      { text: "Cancel", style: "cancel" },
      { text: "Stop sharing", style: "destructive", onPress: stop },
    ],
  );
}

function JoinConfirm({ invite, onCancel }: { invite: ListShareInviteView; onCancel: () => void }) {
  const { join } = useNativeListSharing();
  const inviter = invite.inviterName || invite.inviterEmail;
  return (
    <SheetSection title={`Join ${inviter}’s lists?`} footer={`Your ideas move into the shared list, so ${inviter} sees them too.`}>
      <SheetButton label="Join" pending={join.isPending} onPress={() => join.mutate(invite, { onSuccess: onCancel })} />
      <SheetButton label="Cancel" variant="secondary" onPress={onCancel} />
    </SheetSection>
  );
}

function JoinSection() {
  const [text, setText] = useState("");
  const [checking, setChecking] = useState<string | null>(null);
  const [typo, setTypo] = useState(false);
  const invite = useNativeListShareInvite(checking);
  if (invite.data) return <JoinConfirm invite={invite.data} onCancel={() => setChecking(null)} />;
  let error: string | null = null;
  if (typo) error = "Paste the whole invite link.";
  else if (invite.isError) error = getErrorMessage(invite.error, "This invite could not be read.");
  const check = () => {
    const valid = parseListInvite(text) !== null;
    setTypo(!valid);
    setChecking(valid ? text : null);
  };
  return (
    <SheetSection title="Join someone’s lists" footer="Paste the invite link they sent you.">
      <SheetGroup>
        <SheetTextField
          value={text}
          onChangeText={(value) => {
            setText(value);
            setTypo(false);
          }}
          placeholder="Invite link"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          returnKeyType="go"
          onSubmitEditing={check}
          accessibilityLabel="Invite link"
        />
        <SheetItem
          label="Join"
          tone="accent"
          pending={invite.isFetching}
          disabled={!text.trim()}
          onPress={check}
          accessibilityRole="button"
        />
      </SheetGroup>
      {error ? <SheetMessage tone="destructive" text={error} /> : null}
    </SheetSection>
  );
}

/** A small outlined button at the end of the sharing line. */
function RowButton({ label, pending, onPress }: { label: string; pending: boolean; onPress: () => void }) {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <Pressable
      onPress={onPress}
      disabled={pending}
      hitSlop={6}
      style={({ pressed }) => [styles.rowButton, (pressed || pending) && styles.pressed]}
      accessibilityRole="button"
      accessibilityState={{ busy: pending }}
    >
      <Text style={styles.rowButtonLabel}>{label}</Text>
    </Pressable>
  );
}

function shareInviteLink(link: string) {
  Share.share({ message: link }).catch(() => undefined);
}

/** The invite still open, so it can be sent again after this drawer closed. */
function InviteLinkItem({ link }: { link: string }) {
  return <SheetItem icon="link" label="Send the invite link" detail={link} onPress={() => shareInviteLink(link)} accessibilityRole="button" />;
}

/** Sharing as one status line with its action; joining and stopping sit under it. */
function SharingSections() {
  const { share } = useNativeListIdeas();
  const { invite, end } = useNativeListSharing();
  const [joining, setJoining] = useState(false);
  if (share.data === undefined) return null;
  const current = share.data;
  if (current?.ended) return <SheetMessage text="Sharing ended. Keeping your copy of every idea…" />;
  const partner = listSharePartner(current);
  const { title, detail } = listShareStatus(current);
  const stop = () => confirmStopSharing(partner ? partner.name || partner.email : null, () => end.mutate());
  const action = partner ? (
    <RowButton label="Stop sharing" pending={end.isPending} onPress={stop} />
  ) : (
    <RowButton label={current ? "New link" : "Invite"} pending={invite.isPending} onPress={() => invite.mutate(undefined, { onSuccess: shareInviteLink })} />
  );
  const waiting = current !== null && !partner;
  const link = waiting ? (invite.data ?? current.inviteLink) : null;
  return (
    <>
      <SheetSection footer={partner ? SHARED_FOOTER : INVITE_FOOTER}>
        <SheetGroup>
          <SheetItem icon="users" label={title} detail={detail} trailing={action} />
          {link ? <InviteLinkItem link={link} /> : null}
          {waiting ? (
            <SheetItem label="Stop sharing" tone="destructive" pending={end.isPending} onPress={stop} accessibilityRole="button" />
          ) : null}
          {current || joining ? null : (
            <SheetItem label="Got a link? Join someone’s lists" tone="accent" onPress={() => setJoining(true)} accessibilityRole="button" />
          )}
        </SheetGroup>
      </SheetSection>
      {!current && joining ? <JoinSection /> : null}
    </>
  );
}

const SHARED_FOOTER = "You both see and change the same ideas. Each account opens them with its own key, so Solace cannot read them.";
const INVITE_FOOTER = "The link works once, for 7 days, so send it only to that person.";

/** Lists settings in the account drawer: sharing, the board's sections, the country streaming is checked in and the sites that open what the services lack. */
export function ListsSettingsPage() {
  const { preferences, save } = useNativeListsPreferences();
  const { push } = useSheetPageNavigator();
  return (
    <SheetSubPage title="Lists settings" backLabel="Back to Lists">
      <SheetScroll>
        <SharingSections />
        <ListSectionsSection />
        <SheetSection title="Where to watch" footer="Netflix, Prime Video and Crunchyroll are checked here.">
          <SheetGroup>
            <SheetItem
              label="Country"
              value={listCountryName(preferences.country) ?? "Not set"}
              chevron
              onPress={() => push(LISTS_COUNTRY_PAGE)}
            />
          </SheetGroup>
        </SheetSection>
        <SiteSection
          key={`anime:${preferences.animeSite}`}
          field="animeSite"
          title="Anime site"
          footer="Opens anime none of the three services has."
          preferences={preferences}
          save={save}
        />
        <SiteSection
          key={`watch:${preferences.watchSite}`}
          field="watchSite"
          title="Film and series site"
          footer="Opens films and series none of the three services has."
          preferences={preferences}
          save={save}
        />
        <SheetMessage text="Put {title} in a site’s address where the title goes. To check where something streams, Solace asks JustWatch with its title and your country; neither is stored." />
      </SheetScroll>
    </SheetSubPage>
  );
}

export function ListsCountryPage() {
  const { preferences, save } = useNativeListsPreferences();
  const { back } = useSheetPageNavigator();
  const choose = (country: string) => {
    if (country !== preferences.country) save({ country });
    back();
  };
  return (
    <SheetSubPage title="Country" backLabel="Back to Lists settings">
      <SheetScroll>
        <SheetGroup>
          <SheetItem
            label="Not set"
            checked={preferences.country === ""}
            onPress={() => choose("")}
            accessibilityRole="radio"
            accessibilityState={{ selected: preferences.country === "" }}
          />
          {LIST_COUNTRIES.map(([code, name]) => (
            <SheetItem
              key={code}
              label={name}
              checked={preferences.country === code}
              onPress={() => choose(code)}
              accessibilityRole="radio"
              accessibilityState={{ selected: preferences.country === code }}
            />
          ))}
        </SheetGroup>
      </SheetScroll>
    </SheetSubPage>
  );
}

function createStyles(theme: ThemeTokens) {
  const view = {
    rowButton: {
      minHeight: 34,
      justifyContent: "center",
      paddingHorizontal: theme.spacing["3"],
      borderRadius: theme.borderRadius.full,
      borderWidth: 1,
      borderColor: theme.colors.border,
    },
    pressed: {
      opacity: 0.6,
    },
  } satisfies Record<string, ViewStyle>;

  const text = {
    rowButtonLabel: {
      fontSize: 14,
      lineHeight: 19,
      fontWeight: "500",
      color: theme.colors.foreground,
    },
  } satisfies Record<string, TextStyle>;

  return { ...StyleSheet.create(view), ...StyleSheet.create(text) };
}
