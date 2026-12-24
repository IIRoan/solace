import {
  AtSign,
  Ban,
  Bell,
  Inbox,
  List,
  ListFilter,
  Mail,
  Palette,
  PenLine,
  Reply,
  Shield,
  Tag,
  Users,
  type LucideIcon,
} from "lucide-react";
import { getBaseSettingsNavigationItems } from "@/components/command-palette/base-navigation";
import { MAIL_SETTINGS_NAV_ITEMS, MASKED_ADDRESS_KEYWORDS } from "./mail-settings-navigation";

export interface MailPaletteItem {
  id: string;
  label: string;
  icon: LucideIcon;
  description: string;
  keywords?: readonly string[];
  badge?: string | number;
}

/** Design 04 app-grouped sidebar sections for Mail settings. */
export function buildMailPaletteSections(input: {
  timezone?: string;
  beside: boolean;
  hasLists?: boolean;
  autoReplyBadge?: string;
  mailboxCount?: number;
}) {
  const solaceItems: MailPaletteItem[] = [
    {
      id: "general",
      label: "General",
      icon: Palette,
      description: input.timezone
        ? `Theme, ${input.timezone}, profile, and invites`
        : "Theme, time zone, profile, and invites",
      keywords: ["theme", "appearance", "week numbers", "compact view", "timezone", "time format", "profile", "invites"],
    },
    {
      id: "notifications",
      label: "Notifications",
      icon: Bell,
      description: "Email reminders and iPhone alerts",
      keywords: ["notification", "reminder", "alert", "push", "iphone"],
    },
    {
      id: "privacy",
      label: "Privacy and security",
      icon: Shield,
      description: "Passkeys, password, recovery kit, and encryption",
      keywords: ["privacy", "security", "passkey", "password", "recovery kit", "encryption", "search index", "delete account"],
    },
  ];

  const mailItems: MailPaletteItem[] = [
    {
      id: "mail-writing",
      label: "Writing",
      icon: PenLine,
      description: "Signatures, templates, undo send, and outgoing mail",
      keywords: ["writing", "compose", "signature", "templates", "undo send", "plain text", "photo location", "sign outgoing mail"],
    },
    {
      id: "mail-reading",
      label: "Reading",
      icon: Mail,
      description: "Remote images, links, trusted senders, density, and shortcuts",
      keywords: ["reading", "display", "images", "trusted", "tracking", "confirm links", "link popup", "density", "shortcuts", "mark as read"],
    },
    {
      id: "mail-senders",
      label: "Blocked and allowed",
      icon: Ban,
      description: "Senders and domains for Spam or your Inbox",
      keywords: ["block", "blocked", "allow", "allowed", "trust", "safe", "sender", "domain", "spam", "junk"],
    },
    {
      id: "mail-rules",
      label: "Rules",
      icon: ListFilter,
      description: "Sort new mail while your devices are off",
      keywords: ["rules", "filter", "filters", "sort", "move", "folder", "mailing list", "sieve"],
    },
    {
      id: "auto-reply",
      label: "Auto-reply",
      icon: Reply,
      description: "Reply automatically while you're away",
      badge: input.autoReplyBadge,
      keywords: ["vacation", "away", "out of office", "auto reply"],
    },
    {
      id: "masked-addresses",
      label: "Masked addresses",
      icon: AtSign,
      description: "Receive mail without giving out your own address",
      keywords: MASKED_ADDRESS_KEYWORDS,
    },
    {
      id: "mailboxes",
      label: "Mailboxes",
      icon: Inbox,
      description: "Create, edit, hide, and delete mailboxes",
      badge: input.mailboxCount && input.mailboxCount > 0 ? input.mailboxCount : undefined,
      keywords: ["mailbox", "folder", "inbox", "archive", "hide"],
    },
    {
      id: "labels",
      label: "Labels",
      icon: Tag,
      description: "Manage message labels",
      keywords: ["label", "tag", "keyword"],
    },
    {
      id: "contacts",
      label: "Contacts",
      icon: Users,
      description: "People you email and receive mail from",
      keywords: ["contact", "address", "recipient", "people"],
    },
  ];

  const sections = [
    { label: "Solace", items: solaceItems },
    { label: "Mail", items: mailItems },
  ];

  if (input.hasLists) {
    sections.push({
      label: "Lists",
      items: [
        {
          id: "lists",
          label: "Lists",
          icon: List,
          description: "Board sections and streaming preferences",
          keywords: ["lists", "sections", "streaming", "anime", "films"],
        },
        {
          id: "lists-sharing",
          label: "Sharing",
          icon: Users,
          description: "Share your lists or join someone else's",
          keywords: ["sharing", "share", "partner"],
        },
      ],
    });
  }

  return sections;
}

/** Every page the search field finds, including nested drill-downs and legacy aliases. */
export function buildMailPaletteSearchItems(input: {
  timezone?: string;
  hasLists?: boolean;
}): MailPaletteItem[] {
  const sectionItems = buildMailPaletteSections({
    timezone: input.timezone,
    beside: true,
    hasLists: input.hasLists,
  }).flatMap((section) => section.items);

  const seen = new Set(sectionItems.map((item) => item.id));
  const extras: MailPaletteItem[] = [
    ...MAIL_SETTINGS_NAV_ITEMS,
    ...getBaseSettingsNavigationItems({ timezone: input.timezone }),
  ].filter((item) => !seen.has(item.id));

  return [...sectionItems, ...extras];
}
