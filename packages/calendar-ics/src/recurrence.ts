export type RecurrenceFrequency = "daily" | "weekly" | "monthly" | "yearly";

export interface RecurrenceRule {
  frequency: RecurrenceFrequency;
  interval: number;
  count?: number;
  until?: Date;
  timezone?: string;
  byWeekDay?: number[];
  byMonthDay?: number[];
  byMonth?: number[];
}

export interface RecurrenceInstance {
  date: Date;
  isOriginal: boolean;
  originalEventId: string;
  instanceId?: string;
}

interface DateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timezone: string): Intl.DateTimeFormat {
  const cached = formatterCache.get(timezone);
  if (cached) {
    return cached;
  }

  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  formatterCache.set(timezone, formatter);
  return formatter;
}

function parseDateParts(date: Date, timezone: string): DateParts {
  const parts = getFormatter(timezone).formatToParts(date);
  const byType: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {};

  for (const part of parts) {
    if (part.type === "literal") {
      continue;
    }

    const parsed = Number.parseInt(part.value, 10);
    if (!Number.isNaN(parsed)) {
      byType[part.type] = parsed;
    }
  }

  return {
    year: byType.year ?? date.getUTCFullYear(),
    month: byType.month ?? date.getUTCMonth() + 1,
    day: byType.day ?? date.getUTCDate(),
    hour: byType.hour ?? date.getUTCHours(),
    minute: byType.minute ?? date.getUTCMinutes(),
    second: byType.second ?? date.getUTCSeconds(),
  };
}

function getUtcParts(date: Date): DateParts {
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
    second: date.getUTCSeconds(),
  };
}

function partsToTimestamp(parts: DateParts, milliseconds: number): number {
  return Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
    milliseconds,
  );
}

const DAY_MS = 86_400_000;
/** Occurrences one call walks, from the first period that can reach the range. */
const MAX_ITERATIONS = 1000;
/** Periods one call scans: a daily rule with weekdays can miss six periods in a row. */
const MAX_PERIODS = 7 * (MAX_ITERATIONS + 1);
/** The last wall-clock time a `Date` can still convert, with a day to spare for any zone offset. */
const LAST_CONTEXT_MS = 8.64e15 - 2 * DAY_MS;
const PERIOD_CYCLES: Record<RecurrenceFrequency, number> = {
  daily: 7,
  weekly: 1,
  monthly: 4800,
  yearly: 400,
};

function isWholeWithin(value: unknown, low: number, high: number): boolean {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= low &&
    value <= high
  );
}

/** A list field is absent when falsy, else every member is a whole number inside the bounds. */
function isListWithin(value: unknown, low: number, high: number): boolean {
  return (
    !value ||
    (Array.isArray(value) &&
      value.every((item) => isWholeWithin(item, low, high)))
  );
}

/** Sunday is 0, as `getUTCDay()` counts. */
function weekday(day: number): number {
  return (((day + 4) % 7) + 7) % 7;
}

function monthLength(year: number, month: number): number {
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  if (month === 2) return leap ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/** `setUTCFullYear` because `Date.UTC` reads the years 0 to 99 as 1900 to 1999. */
function dayNumber(year: number, month: number, date: number): number {
  const at = new Date(0);
  at.setUTCFullYear(year, month - 1, date);
  return Math.floor(at.getTime() / DAY_MS);
}

function civilDate(day: number): { year: number; month: number; date: number } {
  const at = new Date(day * DAY_MS);
  return {
    year: at.getUTCFullYear(),
    month: at.getUTCMonth() + 1,
    date: at.getUTCDate(),
  };
}

/** The values in order, each once, or `fallback` when there are none. */
function sortedOr(values: readonly number[], fallback: number): number[] {
  return [...new Set(values.length > 0 ? values : [fallback])].sort(
    (left, right) => left - right,
  );
}

/** A rule's days one period (its interval of days, weeks, months or years) at a time, counted from the first occurrence. */
class RulePeriods {
  /** The first occurrence's day and time of day in the rule's wall clock. */
  readonly firstDay: number;
  readonly time: number;
  private readonly rule: RecurrenceRule;
  private readonly firstMonday: number;
  /** Months since year 0, its January counted 0. */
  private readonly firstMonth: number;
  private readonly firstYear: number;
  private readonly weekDays: readonly number[];
  /** Weekdays counted from Monday, the week start (`WKST=MO`). */
  private readonly weekOffsets: number[];
  private readonly monthDays: number[];
  private readonly months: number[];

  constructor(rule: RecurrenceRule, context: number) {
    this.rule = rule;
    this.firstDay = Math.floor(context / DAY_MS);
    this.time = context - this.firstDay * DAY_MS;
    const { year, month, date } = civilDate(this.firstDay);
    this.firstMonday = this.firstDay - ((weekday(this.firstDay) + 6) % 7);
    this.firstMonth = year * 12 + month - 1;
    this.firstYear = year;
    this.weekDays = rule.byWeekDay || [];
    this.weekOffsets = sortedOr(
      this.weekDays.map((day) => (day + 6) % 7),
      this.firstDay - this.firstMonday,
    );
    this.monthDays = sortedOr(rule.byMonthDay || [], date);
    this.months = sortedOr(rule.byMonth || [], month);
  }

  /** The days of a period, in order and each once. */
  days(period: number): number[] {
    const step = period * this.rule.interval;
    switch (this.rule.frequency) {
      case "daily": {
        const day = this.firstDay + step;
        const listed =
          this.weekDays.length === 0 || this.weekDays.includes(weekday(day));
        return listed ? [day] : [];
      }
      case "weekly":
        return this.weekOffsets.map(
          (offset) => this.firstMonday + 7 * step + offset,
        );
      case "monthly":
        return this.daysOfMonth(this.firstMonth + step);
      case "yearly":
        return this.months.flatMap((month) =>
          this.daysOfMonth((this.firstYear + step) * 12 + month - 1),
        );
    }
  }

  /** The listed days of a month counted from year 0; days past its end fall on its last day. */
  private daysOfMonth(month: number): number[] {
    const year = Math.floor(month / 12);
    const number = month - year * 12 + 1;
    const before = dayNumber(year, number, 1) - 1;
    const length = monthLength(year, number);
    const days: number[] = [];
    for (const day of this.monthDays) {
      const at = before + Math.min(day, length);
      if (days[days.length - 1] !== at) days.push(at);
    }
    return days;
  }

  /** The first period that can hold a day: every day of an earlier one comes before it. */
  reaching(day: number): number {
    const { frequency, interval } = this.rule;
    if (frequency === "daily") {
      return Math.max(0, Math.floor((day - this.firstDay) / interval));
    }
    if (frequency === "weekly") {
      return Math.max(0, Math.floor((day - this.firstMonday) / (7 * interval)));
    }
    const { year, month } = civilDate(day);
    const elapsed =
      frequency === "monthly"
        ? year * 12 + month - 1 - this.firstMonth
        : year - this.firstYear;
    return Math.max(0, Math.floor(elapsed / interval));
  }

  /** Count only until COUNT is met, scanning at most one week of days or 400 years of periods. */
  countBefore(period: number): number {
    const limit = Math.ceil(this.rule.count || Infinity);
    if (limit <= 1) return 1;
    const cycle = PERIOD_CYCLES[this.rule.frequency];
    const first = 1 + this.days(0).filter((day) => day > this.firstDay).length;
    if (first >= limit) return first;
    const whole = Math.floor((period - 1) / cycle);
    const rest = (period - 1) % cycle;
    let total = first;
    let remainder = 0;
    for (let next = 1; next <= Math.min(period - 1, cycle); next++) {
      const size = this.days(next).length;
      total += size;
      if (total >= limit) return total;
      if (next <= rest) remainder += size;
    }
    return Math.min(limit, first + whole * (total - first) + remainder);
  }
}

export class RecurrenceEngine {
  /** The stored rule, or null when it is not usable: an interval outside 1 to 999 or a list member out of range included. */
  static parseRecurrenceRule(recurrenceJson: string): RecurrenceRule | null {
    try {
      const rule = JSON.parse(recurrenceJson);

      if (!["daily", "weekly", "monthly", "yearly"].includes(rule.frequency)) {
        return null;
      }

      if (
        !isWholeWithin(rule.interval, 1, 999) ||
        !isListWithin(rule.byWeekDay, 0, 6) ||
        !isListWithin(rule.byMonthDay, 1, 31) ||
        !isListWithin(rule.byMonth, 1, 12)
      ) {
        return null;
      }

      if (rule.until) {
        rule.until = new Date(rule.until);
      }

      if (rule.timezone && typeof rule.timezone !== "string") {
        return null;
      }

      return rule as RecurrenceRule;
    } catch {
      return null;
    }
  }

  static createRecurrenceRule(rule: RecurrenceRule): string {
    return JSON.stringify(rule);
  }

  /** The occurrences inside the range minus excepted days, walking at most 1000 from the first period that can reach it. */
  static generateInstances(
    baseEvent: {
      id: string;
      start: Date;
      end: Date;
      recurrence: string;
    },
    rangeStart: Date,
    rangeEnd: Date,
    exceptions: Array<{
      exceptionDate: Date;
      type: "modified" | "deleted";
    }> = [],
  ): RecurrenceInstance[] {
    const rule = this.parseRecurrenceRule(baseEvent.recurrence);
    if (!rule) return [];

    const timezone = rule.timezone;
    const excepted = new Set(
      exceptions.map(({ exceptionDate }) =>
        Math.floor(
          this.toRuleContextDate(exceptionDate, timezone).getTime() / DAY_MS,
        ),
      ),
    );
    const periods = new RulePeriods(
      rule,
      this.toRuleContextDate(baseEvent.start, timezone).getTime(),
    );
    const instantOf = (day: number) =>
      this.fromRuleContextDate(
        new Date(day * DAY_MS + periods.time),
        timezone,
      );
    const instances: RecurrenceInstance[] = [];
    const first = instantOf(periods.firstDay);
    if (
      first >= rangeStart &&
      first <= rangeEnd &&
      (!rule.until || first <= rule.until) &&
      !excepted.has(periods.firstDay)
    ) {
      instances.push({ date: first, isOriginal: true, originalEventId: baseEvent.id });
    }

    const start = periods.reaching(
      Math.floor(rangeStart.getTime() / DAY_MS) - 2,
    );
    let generated = start > 0 && rule.count ? periods.countBefore(start) : 1;
    if (rule.count && generated >= rule.count) return instances;
    let iterations = 0;
    const lastContext = Math.min(rangeEnd.getTime() + DAY_MS, LAST_CONTEXT_MS);
    for (let period = start; period < start + MAX_PERIODS; period++) {
      for (const day of periods.days(period)) {
        if (day <= periods.firstDay) continue;
        if (
          iterations === MAX_ITERATIONS ||
          (rule.count && generated >= rule.count)
        ) {
          return instances;
        }
        iterations++;
        generated++;
        if (!(day * DAY_MS + periods.time <= lastContext)) return instances;
        const instant = instantOf(day);
        if ((rule.until && instant > rule.until) || instant > rangeEnd) {
          return instances;
        }
        if (instant >= rangeStart && !excepted.has(day)) {
          instances.push({ date: instant, isOriginal: false, originalEventId: baseEvent.id });
        }
      }
    }
    return instances;
  }

  private static toRuleContextDate(date: Date, timezone?: string): Date {
    if (!timezone) {
      return new Date(date);
    }

    const zonedParts = parseDateParts(date, timezone);
    return new Date(partsToTimestamp(zonedParts, date.getUTCMilliseconds()));
  }

  private static fromRuleContextDate(date: Date, timezone?: string): Date {
    if (!timezone) {
      return new Date(date);
    }

    const desired = getUtcParts(date);
    const milliseconds = date.getUTCMilliseconds();
    const targetTimestamp = partsToTimestamp(desired, milliseconds);
    let guess = new Date(targetTimestamp);

    for (let i = 0; i < 2; i++) {
      const actual = parseDateParts(guess, timezone);
      const actualTimestamp = partsToTimestamp(actual, milliseconds);
      const diff = targetTimestamp - actualTimestamp;

      if (diff === 0) {
        break;
      }

      guess = new Date(guess.getTime() + diff);
    }

    return guess;
  }

  static validateRecurrenceRule(rule: RecurrenceRule): string[] {
    const errors: string[] = [];

    if (!rule.frequency) {
      errors.push("Frequency is required");
    } else if (
      !["daily", "weekly", "monthly", "yearly"].includes(rule.frequency)
    ) {
      errors.push(
        "Invalid frequency. Must be daily, weekly, monthly, or yearly",
      );
    }

    if (!rule.interval) {
      errors.push("Interval is required");
    } else if (rule.interval < 1 || rule.interval > 999) {
      errors.push("Interval must be between 1 and 999");
    }

    if (rule.count && rule.count < 1) {
      errors.push("Count must be greater than 0");
    }

    if (rule.count && rule.until) {
      errors.push("Cannot specify both count and until date");
    }

    if (rule.timezone && typeof rule.timezone !== "string") {
      errors.push("timezone must be a valid IANA timezone string");
    }

    if (rule.byWeekDay) {
      if (rule.frequency !== "weekly" && rule.frequency !== "daily") {
        errors.push(
          "byWeekDay can only be used with weekly or daily frequency",
        );
      } else if (
        !Array.isArray(rule.byWeekDay) ||
        rule.byWeekDay.some((d) => d < 0 || d > 6)
      ) {
        errors.push(
          "byWeekDay must be an array of numbers 0-6 (Sunday-Saturday)",
        );
      }
    }

    if (rule.byMonthDay) {
      if (rule.frequency !== "monthly" && rule.frequency !== "yearly") {
        errors.push(
          "byMonthDay can only be used with monthly or yearly frequency",
        );
      } else if (
        !Array.isArray(rule.byMonthDay) ||
        rule.byMonthDay.some((d) => d < 1 || d > 31)
      ) {
        errors.push("byMonthDay must be an array of numbers 1-31");
      }
    }

    if (rule.byMonth) {
      if (rule.frequency !== "yearly") {
        errors.push("byMonth can only be used with yearly frequency");
      } else if (
        !Array.isArray(rule.byMonth) ||
        rule.byMonth.some((m) => m < 1 || m > 12)
      ) {
        errors.push("byMonth must be an array of numbers 1-12");
      }
    }

    return errors;
  }

  static getRecurrenceDescription(rule: RecurrenceRule): string {
    const { frequency, interval } = rule;

    let description = "";

    if (interval === 1) {
      switch (frequency) {
        case "daily":
          description = "Daily";
          break;
        case "weekly":
          description = "Weekly";
          break;
        case "monthly":
          description = "Monthly";
          break;
        case "yearly":
          description = "Yearly";
          break;
      }
    } else {
      switch (frequency) {
        case "daily":
          description = `Every ${interval} days`;
          break;
        case "weekly":
          description = `Every ${interval} weeks`;
          break;
        case "monthly":
          description = `Every ${interval} months`;
          break;
        case "yearly":
          description = `Every ${interval} years`;
          break;
      }
    }

    if (frequency === "weekly" && rule.byWeekDay && rule.byWeekDay.length > 0) {
      const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      const dayNames = rule.byWeekDay.map((d) => weekdays[d]).join(", ");
      description += ` on ${dayNames}`;
    }

    if (rule.count) {
      description += `, ${rule.count} times`;
    } else if (rule.until) {
      description += `, until ${rule.until.toLocaleDateString()}`;
    }

    return description;
  }

  static createCommonPatterns() {
    return {
      daily: (): RecurrenceRule => ({
        frequency: "daily",
        interval: 1,
      }),

      weekly: (weekdays?: number[]): RecurrenceRule => ({
        frequency: "weekly",
        interval: 1,
        ...(weekdays && { byWeekDay: weekdays }),
      }),

      biweekly: (weekdays?: number[]): RecurrenceRule => ({
        frequency: "weekly",
        interval: 2,
        ...(weekdays && { byWeekDay: weekdays }),
      }),

      monthly: (dayOfMonth?: number): RecurrenceRule => ({
        frequency: "monthly",
        interval: 1,
        ...(dayOfMonth && { byMonthDay: [dayOfMonth] }),
      }),

      yearly: (month?: number, dayOfMonth?: number): RecurrenceRule => ({
        frequency: "yearly",
        interval: 1,
        ...(month && { byMonth: [month] }),
        ...(dayOfMonth && { byMonthDay: [dayOfMonth] }),
      }),

      weekdays: (): RecurrenceRule => ({
        frequency: "weekly",
        interval: 1,
        byWeekDay: [1, 2, 3, 4, 5],
      }),
    };
  }
}
