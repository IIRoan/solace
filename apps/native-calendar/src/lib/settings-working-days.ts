/** Serialize working days to the same JSON shape the web client uses. */
export function serializeWorkingDays(days: Set<number>): string {
  return JSON.stringify(Array.from(days).sort((a, b) => a - b));
}

/** Format a set of working days to a short readable label. */
export function formatWorkingDaysLabel(daysSet: Set<number>): string {
  const count = daysSet.size;
  if (count === 0) return "None";
  if (count === 7) return "Every day";
  if (count === 5 && !daysSet.has(0) && !daysSet.has(6)) return "Mon – Fri";
  return `${count} day${count !== 1 ? "s" : ""}`;
}
