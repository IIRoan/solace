import {
  AtSign,
  CalendarDays,
  Folder,
  HardDrive,
  Mail,
  MailOpen,
  Paperclip,
  Star,
  Tag,
  TextSearch,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import type { MailFilterIcon } from "@workspace/calendar-core";

export const FILTER_ICONS: Record<MailFilterIcon, LucideIcon> = {
  person: UserRound,
  recipient: AtSign,
  words: TextSearch,
  attachment: Paperclip,
  unread: Mail,
  read: MailOpen,
  starred: Star,
  date: CalendarDays,
  folder: Folder,
  label: Tag,
  size: HardDrive,
};
