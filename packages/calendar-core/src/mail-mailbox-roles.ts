const NO_ARCHIVE_ROLES = new Set(["archive", "junk", "spam", "trash"]);

/** Spam and Trash have their own way out, and Archive is where archived mail already is. */
export function canArchiveFromMailboxRole(role: string | null | undefined): boolean {
  return !NO_ARCHIVE_ROLES.has(role?.toLowerCase() ?? "");
}
