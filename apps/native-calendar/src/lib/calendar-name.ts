export const CALENDAR_NAME_MAX_LENGTH = 100;

export function validateCalendarName(name: string): string | undefined {
  const trimmed = name.trim();
  if (!trimmed) return "Calendar name is required";
  if (trimmed.length > CALENDAR_NAME_MAX_LENGTH) {
    return `Calendar name must be ${CALENDAR_NAME_MAX_LENGTH} characters or less`;
  }
  return undefined;
}
