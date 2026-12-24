import {
  AtSign,
  Ban,
  Bell,
  Calendar,
  FileText,
  Globe,
  Inbox,
  Key,
  Layers,
  List,
  ListFilter,
  Mail,
  Palette,
  PenLine,
  Reply,
  Shield,
  Signature,
  Star,
  Tag,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import type { PaletteListItem } from "@/hooks/use-command-palette-list";
import { MASKED_ADDRESS_KEYWORDS } from "@/components/mail/mail-settings-navigation";
import type { SettingsListSection } from "@/components/command-palette/settings-list";

export type UnifiedSettingsView =
  | "main"
  | "general"
  | "timezone"
  | "invites"
  | "notifications"
  | "privacy"
  | "passkeys"
  | "calendar"
  | "riftbound"
  | "calendars"
  | "calendar-create"
  | "calendar-edit"
  | "subscriptions"
  | "subscriptions-add-feed"
  | "subscriptions-holidays"
  | "subscriptions-import-ics"
  | "subscriptions-edit"
  | "categories"
  | "category-create"
  | "category-edit"
  | "trash"
  | "mail-writing"
  | "mail-signatures"
  | "mail-templates"
  | "mail-reading"
  | "mail-trusted-senders"
  | "mail-senders"
  | "mail-rules"
  | "mail-auto-reply"
  | "mail-masked-addresses"
  | "lists"
  | "lists-sharing";

export type UnifiedSettingsNavItem = PaletteListItem & {
  id: UnifiedSettingsView;
  targetView: UnifiedSettingsView;
};

export function buildUnifiedSettingsSections(input: {
  calendarCount?: number;
  trashCount?: number;
  autoReplyBadge?: string;
  hasLists?: boolean;
}): SettingsListSection<UnifiedSettingsNavItem>[] {
  const sections: SettingsListSection<UnifiedSettingsNavItem>[] = [
    {
      label: "Solace",
      items: [
        {
          id: "general",
          targetView: "general",
          label: "General",
          icon: Palette,
          description: "Theme, time zone, time format, profile, and invites",
          keywords: [
            "theme",
            "dark",
            "light",
            "appearance",
            "week numbers",
            "compact view",
            "timezone",
            "time zone",
            "time format",
            "12 hour",
            "24 hour",
            "profile",
            "avatar",
            "photo",
            "invites",
            "reset",
          ],
        },
        {
          id: "notifications",
          targetView: "notifications",
          label: "Notifications",
          icon: Bell,
          description: "Email reminders, push alerts, and devices",
          keywords: ["notification", "reminder", "alert", "push", "email", "iphone", "device"],
        },
        {
          id: "privacy",
          targetView: "privacy",
          label: "Privacy and security",
          icon: Shield,
          description: "Passkeys, password, recovery kit, encryption, and account",
          keywords: [
            "privacy",
            "security",
            "passkey",
            "password",
            "sign out everywhere else",
            "log out sessions devices",
            "lost phone",
            "recovery kit",
            "encryption",
            "search index",
            "delete account",
          ],
        },
      ],
    },
    {
      label: "Calendar",
      items: [
        {
          id: "calendar",
          targetView: "calendar",
          label: "Calendar",
          icon: Calendar,
          description: "Default view, duration, reminders, working days, and shortcuts",
          keywords: [
            "calendar defaults",
            "default view",
            "duration",
            "reminder",
            "working days",
            "week start",
            "first day",
            "shortcuts",
            "riftbound",
          ],
        },
        {
          id: "calendars",
          targetView: "calendars",
          label: "Calendars and feeds",
          icon: Layers,
          description: "Create calendars, feeds, holidays, and ICS import",
          badge: input.calendarCount && input.calendarCount > 0 ? input.calendarCount : undefined,
          keywords: ["calendar", "feeds", "subscription", "holidays", "ics", "import", "export"],
        },
        {
          id: "categories",
          targetView: "categories",
          label: "Categories",
          icon: Tag,
          description: "Create, rename, recolor, and delete categories",
          keywords: ["category", "categories", "tag", "color"],
        },
        {
          id: "trash",
          targetView: "trash",
          label: "Trash",
          icon: Trash2,
          description: "Restore events deleted in the last 30 days",
          badge: input.trashCount && input.trashCount > 0 ? input.trashCount : undefined,
          keywords: ["trash", "deleted", "restore", "bin"],
        },
      ],
    },
    {
      label: "Mail",
      items: [
        {
          id: "mail-writing",
          targetView: "mail-writing",
          label: "Writing",
          icon: PenLine,
          description: "Signatures, templates, undo send, and outgoing mail",
          keywords: [
            "writing",
            "compose",
            "composing",
            "signature",
            "templates",
            "undo send",
            "plain text",
            "attachment",
            "photo location",
            "sign outgoing mail",
          ],
        },
        {
          id: "mail-reading",
          targetView: "mail-reading",
          label: "Reading",
          icon: Mail,
          description: "Remote images, links, trusted senders, density, and mail shortcuts",
          keywords: [
            "reading",
            "remote images",
            "trusted senders",
            "tracking",
            "confirm links",
            "link popup",
            "density",
            "compact",
            "comfortable",
            "mark as read",
            "mail shortcuts",
          ],
        },
        {
          id: "mail-senders",
          targetView: "mail-senders",
          label: "Blocked and allowed",
          icon: Ban,
          description: "Senders and domains for Spam or your Inbox",
          keywords: ["block", "blocked", "allow", "allowed", "trust", "safe", "sender", "domain", "spam", "junk"],
        },
        {
          id: "mail-rules",
          targetView: "mail-rules",
          label: "Rules",
          icon: ListFilter,
          description: "Sort new mail while your devices are off",
          keywords: ["rules", "filter", "filters", "sort", "move", "folder", "mailing list", "sieve"],
        },
        {
          id: "mail-auto-reply",
          targetView: "mail-auto-reply",
          label: "Auto-reply",
          icon: Reply,
          description: "Reply automatically while you're away",
          badge: input.autoReplyBadge ?? "Off",
          keywords: ["auto-reply", "vacation", "away", "out of office"],
        },
        {
          id: "mail-masked-addresses",
          targetView: "mail-masked-addresses",
          label: "Masked addresses",
          icon: AtSign,
          description: "Receive mail without giving out your own address",
          keywords: MASKED_ADDRESS_KEYWORDS,
        },
      ],
    },
  ];

  if (input.hasLists) {
    sections.push({
      label: "Lists",
      items: [
        {
          id: "lists",
          targetView: "lists",
          label: "Lists",
          icon: List,
          description: "Board sections and streaming lookup preferences",
          keywords: ["lists", "sections", "country", "streaming", "anime", "films"],
        },
        {
          id: "lists-sharing",
          targetView: "lists-sharing",
          label: "Sharing",
          icon: Users,
          description: "Share your lists or join someone else's",
          keywords: ["sharing", "share", "lists invite", "partner"],
        },
      ],
    });
  }

  return sections;
}

export function buildUnifiedSettingsSearchItems(
  sections: SettingsListSection<UnifiedSettingsNavItem>[],
): UnifiedSettingsNavItem[] {
  const rootItems = sections.flatMap((section) => section.items);
  const nestedItems: UnifiedSettingsNavItem[] = [
    {
      id: "timezone",
      targetView: "timezone",
      label: "Time zone",
      icon: Globe,
      description: "Choose your city or region time zone",
      keywords: ["timezone", "time zone", "city", "utc", "amsterdam"],
    },
    {
      id: "invites",
      targetView: "invites",
      label: "Invites",
      icon: UserPlus,
      description: "Invite friends to join Solace",
      keywords: ["invite", "friends", "token", "referral"],
    },
    {
      id: "passkeys",
      targetView: "passkeys",
      label: "Passkeys",
      icon: Key,
      description: "Face ID, Touch ID or a security key",
      keywords: ["passkey", "webauthn", "face id", "touch id", "yubikey"],
    },
    {
      id: "riftbound",
      targetView: "riftbound",
      label: "Riftbound",
      icon: Star,
      description: "Import public store tournaments into Calendar",
      keywords: ["riftbound", "riot", "tournaments", "stores"],
    },
    {
      id: "subscriptions",
      targetView: "subscriptions",
      label: "Feeds and subscriptions",
      icon: Inbox,
      description: "Public holidays, external feeds, and .ics import",
      keywords: ["feeds", "subscriptions", "holidays", "ics", "import"],
    },
    {
      id: "mail-signatures",
      targetView: "mail-signatures",
      label: "Signatures",
      icon: Signature,
      description: "Sign-offs for new messages and replies",
      keywords: ["signature", "sign-off", "footer"],
    },
    {
      id: "mail-templates",
      targetView: "mail-templates",
      label: "Templates",
      icon: FileText,
      description: "Saved replies to insert while you write",
      keywords: ["template", "canned", "snippet"],
    },
  ];
  return [...rootItems, ...nestedItems];
}

export function resolveInitialSettingsSection(
  sectionParam?: string | null,
): UnifiedSettingsView {
  switch (sectionParam) {
    case "general":
    case "appearance":
    case "time-region":
    case "account":
      return "general";
    case "notifications":
      return "notifications";
    case "privacy":
    case "security":
      return "privacy";
    case "passkeys":
      return "passkeys";
    case "calendar":
    case "calendar-defaults":
      return "calendar";
    case "calendars":
      return "calendars";
    case "categories":
      return "categories";
    case "trash":
      return "trash";
    case "writing":
    case "mail-writing":
    case "composing":
      return "mail-writing";
    case "reading":
    case "mail-reading":
    case "mail-display":
    case "mail-list":
      return "mail-reading";
    case "mail-senders":
      return "mail-senders";
    case "mail-rules":
      return "mail-rules";
    case "auto-reply":
    case "mail-auto-reply":
      return "mail-auto-reply";
    case "masked-addresses":
    case "mail-masked-addresses":
      return "mail-masked-addresses";
    case "lists":
      return "lists";
    case "sharing":
    case "lists-sharing":
      return "lists-sharing";
    default:
      return "general";
  }
}
