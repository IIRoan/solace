//! `RecurrenceEngine` from `calendar-ics/src/recurrence.ts`: the stored JSON rule and its instances, walked period by period in the rule's wall clock.

use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::integrations::ics::{Frequency, truthy};

const MS_PER_DAY: f64 = 86_400_000.0;
const DAY_MS: i64 = 86_400_000;
/// Occurrences one call walks, from the first period that can reach the range.
const MAX_ITERATIONS: usize = 1000;
/// Periods one call scans: a daily rule with weekdays can miss six periods in a row.
const MAX_PERIODS: i64 = 7 * (MAX_ITERATIONS as i64 + 1);

/// A parsed rule; `count` and `until` stay `f64` because the stored JSON is read the way JavaScript reads them.
#[derive(Debug, Clone, PartialEq)]
pub struct Rule {
    pub frequency: Frequency,
    /// 1 to 999.
    pub interval: i64,
    pub count: Option<f64>,
    /// Epoch milliseconds; `NaN` for an unparseable date, as `new Date(rule.until)` gives.
    pub until: Option<f64>,
    pub timezone: Option<String>,
    /// Sunday is 0; each list is empty when the rule names none.
    pub by_week_day: Vec<i64>,
    pub by_month_day: Vec<i64>,
    pub by_month: Vec<i64>,
    /// The day a week starts on, Monday when the rule names none.
    pub week_start: i64,
    /// The stored JSON, for `validateRecurrenceRule`'s checks on fields as they were written.
    pub raw: Value,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Instance {
    pub date_ms: i64,
    pub is_original: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum RecurrenceError {
    #[error("invalid time zone")]
    TimeZone,
    #[error("invalid date")]
    InvalidDate,
}

/// `Number(value)` for the values a rule's count may hold.
fn to_number(value: &Value) -> f64 {
    match value {
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::String(s) => crate::http::zod::js_number(s),
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::Null => 0.0,
        Value::Array(_) | Value::Object(_) => f64::NAN,
    }
}

/// `new Date(value)` for an `until` that is a string or a number.
fn date_value(value: &Value) -> f64 {
    match value {
        Value::Number(n) => n.as_f64().map_or(f64::NAN, time_clip),
        Value::String(s) => crate::instant::parse_js_date(s).map_or(f64::NAN, |ms| ms as f64),
        Value::Bool(b) => f64::from(u8::from(*b)),
        _ => f64::NAN,
    }
}

/// A JSON number that is a whole number inside `[low, high]`.
fn whole_within(value: &Value, low: f64, high: f64) -> Option<i64> {
    value
        .as_f64()
        .filter(|number| number.fract() == 0.0 && (low..=high).contains(number))
        .map(|number| number as i64)
}

/// A list field: empty when absent or falsy, and `None` unless every member is a whole number inside `[low, high]`.
fn list_within(value: Option<&Value>, low: f64, high: f64) -> Option<Vec<i64>> {
    match value.filter(|value| truthy(value)) {
        Some(value) => value
            .as_array()?
            .iter()
            .map(|item| whole_within(item, low, high))
            .collect(),
        None => Some(Vec::new()),
    }
}

/// `parseRecurrenceRule`: `None` for anything that is not a usable rule, an interval or list member out of range included.
pub fn parse_rule(json: &str) -> Option<Rule> {
    let rule: Value = serde_json::from_str(json).ok()?;
    let field = |name: &str| rule.as_object().and_then(|object| object.get(name));
    let frequency = Frequency::parse(field("frequency")?.as_str()?)?;
    let interval = whole_within(field("interval")?, 1.0, 999.0)?;
    let timezone = match field("timezone") {
        Some(value) if truthy(value) => Some(value.as_str()?.to_owned()),
        _ => None,
    };
    Some(Rule {
        frequency,
        interval,
        count: field("count").filter(|v| truthy(v)).map(to_number),
        until: field("until").filter(|v| truthy(v)).map(date_value),
        timezone,
        by_week_day: list_within(field("byWeekDay"), 0.0, 6.0)?,
        by_month_day: list_within(field("byMonthDay"), 1.0, 31.0)?,
        by_month: list_within(field("byMonth"), 1.0, 12.0)?,
        week_start: match field("weekStart") {
            None | Some(Value::Null) => 1,
            Some(day) => whole_within(day, 0.0, 6.0)?,
        },
        raw: rule,
    })
}

/// `validateRecurrenceRule` for what parsing lets through, in TypeScript's order and words.
pub fn validate_rule(rule: &Rule) -> Vec<String> {
    let field = |name: &str| rule.raw.get(name).filter(|value| truthy(value));
    let frequency = rule.frequency;
    let mut errors = Vec::new();
    if field("count")
        .map(to_number)
        .is_some_and(|count| count < 1.0)
    {
        errors.push("Count must be greater than 0".into());
    }
    if field("count").is_some() && field("until").is_some() {
        errors.push("Cannot specify both count and until date".into());
    }
    if field("byWeekDay").is_some() && !matches!(frequency, Frequency::Weekly | Frequency::Daily) {
        errors.push("byWeekDay can only be used with weekly or daily frequency".into());
    }
    if field("byMonthDay").is_some() && !matches!(frequency, Frequency::Monthly | Frequency::Yearly)
    {
        errors.push("byMonthDay can only be used with monthly or yearly frequency".into());
    }
    if field("byMonth").is_some() && frequency != Frequency::Yearly {
        errors.push("byMonth can only be used with yearly frequency".into());
    }
    errors
}

/// A rule the API may store: readable, with nothing `validate_rule` refuses.
pub fn is_valid(json: &str) -> bool {
    parse_rule(json).is_some_and(|rule| validate_rule(&rule).is_empty())
}

/// The rule as an event that starts at `start` in `timezone` stores it, on that zone's wall clock; one that names no zone repeats in UTC, and one in `was`, the zone the event had, comes along to the new one.
pub fn zoned_rule(rule: String, was: &str, start: i64, timezone: &str) -> String {
    let Some(parsed) = parse_rule(&rule) else {
        return rule;
    };
    let moves = match parsed.timezone.as_deref() {
        Some(zone) if zone == timezone || zone != was => return rule,
        Some(_) => true,
        None => match names_first_day(&parsed, start, timezone) {
            Ok(named) => named == (true, false),
            Err(_) => return rule,
        },
    };
    if let Some(moved) = moves.then(|| rezoned(&parsed, start, timezone)).flatten() {
        return moved.raw.to_string();
    }
    in_zone(rule, timezone)
}

/// A rule as a form or a file names it for its event: one without a zone is in the event's, on the days it says.
pub fn in_zone(rule: String, timezone: &str) -> String {
    match parse_rule(&rule) {
        Some(mut parsed) if parsed.timezone.is_none() => {
            parsed.raw["timezone"] = timezone.into();
            parsed.raw.to_string()
        }
        _ => rule,
    }
}

/// Whether a rule names the day its series starts on in UTC, and the one in `timezone`: editors name the days people see, but a rule without a zone whose series was moved names those of UTC.
pub fn names_first_day(
    rule: &Rule,
    start: i64,
    timezone: &str,
) -> Result<(bool, bool), RecurrenceError> {
    let names = |context: f64| {
        let periods = Periods::new(rule, context);
        periods.days(0).contains(&periods.first_day)
    };
    let local = to_rule_context(start as f64, Some(&time_zone(timezone)?))?;
    Ok((names(start as f64), names(local)))
}

/// Occurrences compared when a rule gets another zone, over ten years of a daily event.
const MAX_COMPARED: usize = 4000;
/// The clocks of two zones move at most this far apart.
const MAX_CLOCK_CHANGE_MS: f64 = 7_200_000.0;

/// The rule on the wall clock of `timezone`, every occurrence still where it was but for a clock change; `None` when its days cannot be named that way. One that names no day repeats on the day it starts.
pub fn rezoned(rule: &Rule, start: i64, timezone: &str) -> Option<Rule> {
    let from = rule.timezone.as_deref().map(time_zone).transpose().ok()?;
    let to = time_zone(timezone).ok()?;
    let context = |zone| to_rule_context(start as f64, zone).ok();
    let (before, after) = (context(from.as_ref())?, context(Some(&to))?);
    let mut new = rule.clone();
    move_named_days(&mut new, before, after)?;
    let (old_periods, new_periods) = (Periods::new(rule, before), Periods::new(&new, after));
    let names_days = [&rule.by_week_day, &rule.by_month_day, &rule.by_month]
        .iter()
        .any(|days| !days.is_empty());
    let count = rule
        .count
        .map_or(MAX_COMPARED, |count| count.ceil() as usize);
    let (mut last, mut end) = (None, None);
    let pairs = old_periods.occurrences().zip(new_periods.occurrences());
    for (old_day, new_day) in pairs.take(count.min(MAX_COMPARED)) {
        let at = |day: i64, periods: &Periods<'_>, zone| {
            from_rule_context((day * DAY_MS + periods.time) as f64, zone)
        };
        let (Ok(old), Ok(moved)) = (
            at(old_day, &old_periods, from.as_ref()),
            at(new_day, &new_periods, Some(&to)),
        ) else {
            break;
        };
        if names_days && (old - moved).abs() > MAX_CLOCK_CHANGE_MS {
            return None;
        }
        if let Some(until) = rule.until.filter(|until| old > *until) {
            // The end moves only when it would leave out the last occurrence, or let in one more.
            end = last.filter(|last| *last > until || moved <= until);
            break;
        }
        last = Some(moved);
    }
    if let Some(at) = end.and_then(|end| crate::instant::from_unix_millis(end as i64)) {
        new.until = end;
        new.raw["until"] = crate::instant::iso(at).0.into();
    }
    for (key, days) in [
        ("byWeekDay", &new.by_week_day),
        ("byMonthDay", &new.by_month_day),
        ("byMonth", &new.by_month),
    ] {
        if !days.is_empty() {
            new.raw[key] = days.clone().into();
        }
    }
    new.timezone = Some(timezone.to_owned());
    new.raw["timezone"] = timezone.into();
    Some(new)
}

/// Moves the days a rule names as far as its first one moves; `None` when they would fall in another month.
fn move_named_days(rule: &mut Rule, before: f64, after: f64) -> Option<()> {
    let day = |context: f64| (context / MS_PER_DAY).floor() as i64;
    let (from, to) = (day(before), day(after));
    let ((_, old_month, _), (_, month, date)) = (civil_from_days(from), civil_from_days(to));
    for day in &mut rule.by_week_day {
        *day = (*day + to - from).rem_euclid(7);
    }
    match (from == to, rule.by_month_day.as_mut_slice()) {
        (true, _) => {}
        (false, [day]) => *day = date,
        (false, days) => {
            for day in days {
                *day += to - from;
                if !(1..=31).contains(day) {
                    return None;
                }
            }
        }
    }
    if old_month != month {
        match rule.by_month.as_mut_slice() {
            [] => {}
            [named] if *named == old_month => *named = month,
            _ => return None,
        }
    }
    Some(())
}

fn time_clip(time: f64) -> f64 {
    if !time.is_finite() || time.abs() > 8.64e15 {
        return f64::NAN;
    }
    time.trunc() + 0.0
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

/// `MakeDay`: months and days outside their range roll over, as in `Date.UTC`.
fn make_day(year: f64, month: f64, date: f64) -> f64 {
    if !year.is_finite() || !month.is_finite() || !date.is_finite() {
        return f64::NAN;
    }
    let (year, month, date) = (year.trunc(), month.trunc(), date.trunc());
    let ym = year + (month / 12.0).floor();
    let mn = month.rem_euclid(12.0);
    if ym.abs() > 400_000.0 {
        return f64::NAN;
    }
    days_from_civil(ym as i64, mn as i64 + 1, 1) as f64 + date - 1.0
}

fn make_date(day: f64, time: f64) -> f64 {
    time_clip(day * MS_PER_DAY + time)
}

/// The UTC fields of a time value, months zero-based as in JavaScript.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Fields {
    year: f64,
    month: f64,
    day: f64,
    hour: f64,
    minute: f64,
    second: f64,
}

fn utc_fields(time: f64) -> Fields {
    let day = (time / MS_PER_DAY).floor();
    let within = time.rem_euclid(MS_PER_DAY);
    let (year, month, date) = civil_from_days(day as i64);
    Fields {
        year: year as f64,
        month: (month - 1) as f64,
        day: date as f64,
        hour: (within / 3_600_000.0).floor(),
        minute: (within / 60_000.0).floor() % 60.0,
        second: (within / 1000.0).floor() % 60.0,
    }
}

fn milliseconds(time: f64) -> f64 {
    time.rem_euclid(1000.0)
}

/// `Date.UTC(year, month, day, hour, minute, second, ms)`.
fn date_utc(fields: Fields, ms: f64) -> f64 {
    let time = fields.hour * 3_600_000.0 + fields.minute * 60_000.0 + fields.second * 1000.0 + ms;
    make_date(make_day(fields.year, fields.month, fields.day), time)
}

/// Sunday is 0, as `getUTCDay()` counts.
fn weekday(day: i64) -> i64 {
    (day + 4).rem_euclid(7)
}

fn month_length(year: i64, month: i64) -> i64 {
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    match month {
        2 => 28 + i64::from(leap),
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

/// The values in order, each once, or `fallback` when there are none.
fn sorted_or(values: Vec<i64>, fallback: i64) -> Vec<i64> {
    let mut values = if values.is_empty() {
        vec![fallback]
    } else {
        values
    };
    values.sort_unstable();
    values.dedup();
    values
}

fn time_zone(name: &str) -> Result<jiff::tz::TimeZone, RecurrenceError> {
    crate::instant::time_zone(name).ok_or(RecurrenceError::TimeZone)
}

/// `parseDateParts`: the wall clock in `zone`, as `Intl.DateTimeFormat` reports it.
fn zoned_fields(time: f64, zone: &jiff::tz::TimeZone) -> Result<Fields, RecurrenceError> {
    if !time.is_finite() {
        return Err(RecurrenceError::InvalidDate);
    }
    let timestamp =
        jiff::Timestamp::from_millisecond(time as i64).map_err(|_| RecurrenceError::InvalidDate)?;
    let civil = zone.to_datetime(timestamp);
    Ok(Fields {
        year: f64::from(civil.year()),
        month: f64::from(civil.month()) - 1.0,
        day: f64::from(civil.day()),
        hour: f64::from(civil.hour()),
        minute: f64::from(civil.minute()),
        second: f64::from(civil.second()),
    })
}

/// The instant as the rule's wall clock written in UTC fields, so UTC arithmetic walks local days.
fn to_rule_context(time: f64, zone: Option<&jiff::tz::TimeZone>) -> Result<f64, RecurrenceError> {
    let Some(zone) = zone else {
        return Ok(time);
    };
    Ok(date_utc(zoned_fields(time, zone)?, milliseconds(time)))
}

/// Back from the rule's wall clock to an instant; a time the clocks skip comes as much later.
fn from_rule_context(time: f64, zone: Option<&jiff::tz::TimeZone>) -> Result<f64, RecurrenceError> {
    let Some(zone) = zone else {
        return Ok(time);
    };
    let ms = milliseconds(time);
    let target = date_utc(utc_fields(time), ms);
    let (mut previous, mut guess) = (f64::NAN, target);
    for _ in 0..3 {
        let next = guess + target - date_utc(zoned_fields(guess, zone)?, ms);
        // Two guesses that keep correcting each other lie around a time the clocks skip.
        if next == guess || next == previous {
            return Ok(guess.max(next));
        }
        (previous, guess) = (guess, next);
    }
    Ok(guess)
}

/// A rule's days one period (its interval of days, weeks, months or years) at a time, counted from the first occurrence.
struct Periods<'a> {
    rule: &'a Rule,
    /// The first occurrence's day and time of day in the rule's wall clock.
    first_day: i64,
    time: i64,
    /// The day the first occurrence's week starts on.
    first_week: i64,
    /// Months since year 0, its January counted 0.
    first_month: i64,
    first_year: i64,
    /// Weekdays counted from the week start (`WKST`).
    week_offsets: Vec<i64>,
    month_days: Vec<i64>,
    months: Vec<i64>,
}

impl<'a> Periods<'a> {
    fn new(rule: &'a Rule, context: f64) -> Self {
        let first_day = (context / MS_PER_DAY).floor() as i64;
        let (year, month, date) = civil_from_days(first_day);
        let from_week_start = |day: i64| (day - rule.week_start).rem_euclid(7);
        let first_week = first_day - from_week_start(weekday(first_day));
        Self {
            rule,
            first_day,
            time: context as i64 - first_day * DAY_MS,
            first_week,
            first_month: year * 12 + month - 1,
            first_year: year,
            week_offsets: sorted_or(
                rule.by_week_day
                    .iter()
                    .copied()
                    .map(from_week_start)
                    .collect(),
                first_day - first_week,
            ),
            month_days: sorted_or(rule.by_month_day.clone(), date),
            months: sorted_or(rule.by_month.clone(), month),
        }
    }

    /// The days of period `p`, in order and each once.
    fn days(&self, p: i64) -> Vec<i64> {
        let step = p * self.rule.interval;
        match self.rule.frequency {
            Frequency::Daily => {
                let day = self.first_day + step;
                let days = &self.rule.by_week_day;
                if days.is_empty() || days.contains(&weekday(day)) {
                    vec![day]
                } else {
                    Vec::new()
                }
            }
            Frequency::Weekly => self
                .week_offsets
                .iter()
                .map(|offset| self.first_week + 7 * step + offset)
                .collect(),
            Frequency::Monthly => self.days_of_month(self.first_month + step),
            Frequency::Yearly => self
                .months
                .iter()
                .flat_map(|month| self.days_of_month((self.first_year + step) * 12 + month - 1))
                .collect(),
        }
    }

    /// The listed days of a month counted from year 0; days past its end fall on its last day.
    fn days_of_month(&self, month: i64) -> Vec<i64> {
        let (year, month) = (month.div_euclid(12), month.rem_euclid(12) + 1);
        let before = days_from_civil(year, month, 1) - 1;
        let length = month_length(year, month);
        let mut days: Vec<i64> = self
            .month_days
            .iter()
            .map(|day| before + (*day).min(length))
            .collect();
        days.dedup();
        days
    }

    /// The day of every occurrence from the first on, without the rule's end.
    fn occurrences(&self) -> impl Iterator<Item = i64> {
        let later = (0..7 * MAX_FOLLOWED as i64)
            .flat_map(|period| self.days(period))
            .filter(|day| *day > self.first_day);
        std::iter::once(self.first_day).chain(later)
    }

    /// The first period that can hold `day`: every day of an earlier one comes before it.
    fn reaching(&self, day: i64) -> i64 {
        let interval = self.rule.interval;
        let elapsed = match self.rule.frequency {
            Frequency::Daily => (day - self.first_day).div_euclid(interval),
            Frequency::Weekly => (day - self.first_week).div_euclid(7 * interval),
            Frequency::Monthly => {
                let (year, month, _) = civil_from_days(day);
                (year * 12 + month - 1 - self.first_month).div_euclid(interval)
            }
            Frequency::Yearly => (civil_from_days(day).0 - self.first_year).div_euclid(interval),
        };
        elapsed.max(0)
    }

    /// Count only until COUNT is met, scanning at most one week of days or 400 years of periods.
    fn count_before(&self, p: i64) -> i64 {
        let limit = self
            .rule
            .count
            .map_or(i64::MAX, |count| count.ceil() as i64);
        if limit <= 1 {
            return 1;
        }
        let cycle = match self.rule.frequency {
            Frequency::Daily => 7,
            Frequency::Weekly => 1,
            Frequency::Monthly => 4800,
            Frequency::Yearly => 400,
        };
        let first = 1 + self
            .days(0)
            .into_iter()
            .filter(|day| *day > self.first_day)
            .count() as i64;
        if first >= limit {
            return first;
        }
        let (whole, rest) = ((p - 1) / cycle, (p - 1) % cycle);
        let mut total = first;
        let mut remainder = 0;
        for next in 1..=(p - 1).min(cycle) {
            let size = self.days(next).len() as i64;
            total += size;
            if total >= limit {
                return total;
            }
            if next <= rest {
                remainder += size;
            }
        }
        limit.min(first + whole * (total - first) + remainder)
    }
}

/// `generateInstances`: the occurrences inside `[range_start, range_end]` minus excepted days, walking at most 1000 from the first period that can reach the range.
pub fn generate_instances(
    start_ms: i64,
    rule: Option<Rule>,
    range_start_ms: i64,
    range_end_ms: i64,
    exceptions: &[i64],
) -> Result<Vec<Instance>, RecurrenceError> {
    let Some(rule) = rule else {
        return Ok(Vec::new());
    };
    let zone = rule.timezone.as_deref().map(time_zone).transpose()?;
    let zone = zone.as_ref();
    let (range_start, range_end) = (range_start_ms as f64, range_end_ms as f64);
    let excepted = exceptions
        .iter()
        .map(|exception| {
            Ok((to_rule_context(*exception as f64, zone)? / MS_PER_DAY).floor() as i64)
        })
        .collect::<Result<HashSet<i64>, RecurrenceError>>()?;
    let periods = Periods::new(&rule, to_rule_context(start_ms as f64, zone)?);
    let context = |day: i64| (day * DAY_MS + periods.time) as f64;
    let mut instances = Vec::new();
    let first = from_rule_context(context(periods.first_day), zone)?;
    if first >= range_start
        && first <= range_end
        && rule.until.is_none_or(|until| first <= until)
        && !excepted.contains(&periods.first_day)
    {
        instances.push(Instance {
            date_ms: first as i64,
            is_original: true,
        });
    }
    let start = periods.reaching(range_start_ms.div_euclid(DAY_MS) - 2);
    let mut generated = if start > 0 && rule.count.is_some() {
        periods.count_before(start)
    } else {
        1
    };
    if rule.count.is_some_and(|count| generated as f64 >= count) {
        return Ok(instances);
    }
    let mut iterations = 0;
    for period in start..start + MAX_PERIODS {
        for day in periods.days(period) {
            if day <= periods.first_day {
                continue;
            }
            if iterations == MAX_ITERATIONS
                || rule.count.is_some_and(|count| generated as f64 >= count)
            {
                return Ok(instances);
            }
            iterations += 1;
            generated += 1;
            if context(day) > range_end + MS_PER_DAY {
                return Ok(instances);
            }
            let instant = from_rule_context(context(day), zone)?;
            if rule.until.is_some_and(|until| instant > until) || instant > range_end {
                return Ok(instances);
            }
            if instant >= range_start && !excepted.contains(&day) {
                instances.push(Instance {
                    date_ms: instant as i64,
                    is_original: false,
                });
            }
        }
    }
    Ok(instances)
}

/// Occurrences one move follows, about 137 years of a daily event.
const MAX_FOLLOWED: usize = 50_000;

/// The day an instant falls on in the rule's wall clock, counted from 1970.
pub fn day_of(rule: &Rule, instant: i64) -> Result<i64, RecurrenceError> {
    let zone = rule.timezone.as_deref().map(time_zone).transpose()?;
    Ok((to_rule_context(instant as f64, zone.as_ref())? / MS_PER_DAY).floor() as i64)
}

/// The time of day of a series that starts at `start`, on the day `days` after that of `instant`: the clocks can move one occurrence away from it.
pub fn at_series_time(
    rule: &Rule,
    start: i64,
    instant: i64,
    days: i64,
) -> Result<i64, RecurrenceError> {
    let zone = rule.timezone.as_deref().map(time_zone).transpose()?;
    let time = to_rule_context(start as f64, zone.as_ref())?.rem_euclid(MS_PER_DAY);
    let context = ((day_of(rule, instant)? + days) * DAY_MS) as f64 + time;
    Ok(from_rule_context(context, zone.as_ref())? as i64)
}

/// Whether a series that starts at `start` has not ended before the day of `instant`, which need not be one of its days.
pub fn reaches(start: i64, rule: &Rule, instant: i64) -> Result<bool, RecurrenceError> {
    let last = at_series_time(rule, start, instant, 0)?;
    if rule.until.is_some_and(|until| until < last as f64) {
        return Ok(false);
    }
    Ok(count_from(start, rule, instant)? != Some(0))
}

/// How many occurrences a rule's COUNT leaves from the day of `instant` on, excepted ones included; `None` without a COUNT.
pub fn count_from(start: i64, rule: &Rule, instant: i64) -> Result<Option<usize>, RecurrenceError> {
    let Some(count) = rule.count else {
        return Ok(None);
    };
    let zone = rule.timezone.as_deref().map(time_zone).transpose()?;
    let periods = Periods::new(rule, to_rule_context(start as f64, zone.as_ref())?);
    let day = day_of(rule, instant)?;
    let count = count.ceil() as usize;
    let before = periods.occurrences().take(count);
    Ok(Some(
        count - before.take_while(|occurrence| *occurrence < day).count(),
    ))
}

/// Whether a series that starts at `start` has an occurrence at this very instant, an excepted one included.
pub fn occurs_at(start: i64, rule: Rule, instant: i64) -> Result<bool, RecurrenceError> {
    Ok(instant == start
        || !generate_instances(start, Some(rule), instant, instant, &[])?.is_empty())
}

/// The instant each excepted occurrence of `old` has in `new`, which starts at the old occurrence `from`; `None` in the list for a day that names none, and no list when `from` is no occurrence or the rule itself became another one.
pub fn follow_occurrences(
    (old, old_start): (&Rule, i64),
    (new, new_start): (&Rule, i64),
    from: i64,
    exceptions: &[i64],
) -> Result<Option<Vec<Option<i64>>>, RecurrenceError> {
    // A rule that names no day repeats on the one it starts on, except a daily one.
    let shape = |rule: &Rule| {
        let named = usize::from(rule.frequency != Frequency::Daily);
        (
            rule.frequency,
            rule.interval,
            rule.by_week_day.len().max(named),
            rule.by_month_day.len().max(named),
            rule.by_month.len().max(named),
        )
    };
    if shape(old) != shape(new) {
        return Ok(None);
    }
    let zone = |rule: &Rule| rule.timezone.as_deref().map(time_zone).transpose();
    let (old_zone, new_zone) = (zone(old)?, zone(new)?);
    let days = exceptions
        .iter()
        .map(|exception| day_of(old, *exception))
        .collect::<Result<Vec<i64>, RecurrenceError>>()?;
    let last = days.iter().copied().max().unwrap_or(i64::MIN);
    let before = Periods::new(old, to_rule_context(old_start as f64, old_zone.as_ref())?);
    let after = Periods::new(new, to_rule_context(new_start as f64, new_zone.as_ref())?);
    let first = day_of(old, from)?;
    let mut later = before
        .occurrences()
        .skip_while(|day| *day < first)
        .peekable();
    if later.peek() != Some(&first) {
        return Ok(None);
    }
    let followed: HashMap<i64, i64> = later
        .zip(after.occurrences())
        .take(MAX_FOLLOWED)
        .take_while(|(day, _)| *day <= last)
        .collect();
    days.iter()
        .map(|day| {
            followed
                .get(day)
                .map(|day| {
                    let context = (day * DAY_MS + after.time) as f64;
                    Ok(from_rule_context(context, new_zone.as_ref())? as i64)
                })
                .transpose()
        })
        .collect::<Result<_, _>>()
        .map(Some)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn ms(iso: &str) -> i64 {
        iso.parse::<jiff::Timestamp>().unwrap().as_millisecond()
    }

    fn iso(ms: i64) -> String {
        jiff::Timestamp::from_millisecond(ms)
            .unwrap()
            .strftime("%Y-%m-%dT%H:%M:%S%.3fZ")
            .to_string()
    }

    #[test]
    fn expansion_matches_the_cases_both_engines_share() {
        let cases: Value = serde_json::from_str(include_str!(
            "../../../../packages/calendar-ics/src/recurrence-cases.json"
        ))
        .unwrap();
        for case in cases.as_array().unwrap() {
            let (name, start) = (case["name"].as_str().unwrap(), &case["start"]);
            let at = |key: &str| ms(case[key].as_str().unwrap());
            let exceptions: Vec<i64> = case["exceptions"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|date| ms(date.as_str().unwrap()))
                .collect();
            let began = std::time::Instant::now();
            let instances = generate_instances(
                at("start"),
                parse_rule(&case["rule"].to_string()),
                at("rangeStart"),
                at("rangeEnd"),
                &exceptions,
            )
            .unwrap();
            assert!(began.elapsed().as_millis() < 1000, "{name} is slow");
            let dates: Vec<String> = instances.iter().map(|i| iso(i.date_ms)).collect();
            assert_eq!(json!(dates), case["dates"], "{name}");
            assert!(
                instances
                    .iter()
                    .all(|i| i.is_original == (json!(iso(i.date_ms)) == *start)),
                "{name}: only the first occurrence is the original"
            );
        }
    }

    #[test]
    fn pre_counting_stops_at_exhaustion() {
        for frequency in ["daily", "weekly", "monthly", "yearly"] {
            for count in [1, 2, 31, 32, 1000] {
                let rule = parse_rule(
                    &json!({
                        "frequency": frequency, "interval": 1, "count": count,
                        "byMonthDay": (1..=31).collect::<Vec<_>>(), "byMonth": [1]
                    })
                    .to_string(),
                )
                .unwrap();
                let periods = Periods::new(&rule, ms("1600-01-01T09:00:00Z") as f64);
                let generated = periods.count_before(10000);
                assert!(
                    generated >= count && generated <= count + 30,
                    "{frequency}: {count}: {generated}"
                );
            }
        }
    }

    #[test]
    fn pre_counting_keeps_exact_counts_across_cycles() {
        for frequency in ["daily", "weekly", "monthly", "yearly"] {
            for interval in [1, 2, 7, 999] {
                let rule = parse_rule(
                    &json!({
                        "frequency": frequency, "interval": interval, "count": 1e300,
                        "byMonthDay": [28, 29, 30, 31], "byMonth": [2, 9], "byWeekDay": [0, 3]
                    })
                    .to_string(),
                )
                .unwrap();
                let periods = Periods::new(&rule, ms("1600-02-29T09:00:00Z") as f64);
                let mut expected = 1;
                for period in 0..10000 {
                    if [1, 2, 7, 400, 4800, 4801, 9600, 9999].contains(&period) {
                        assert_eq!(
                            periods.count_before(period),
                            expected,
                            "{frequency}: {interval}: {period}"
                        );
                    }
                    expected += periods
                        .days(period)
                        .iter()
                        .filter(|day| **day > periods.first_day)
                        .count() as i64;
                }
            }
        }
    }

    #[test]
    fn rules_parse_the_way_javascript_reads_them_with_bounds() {
        for refused in [
            "{}",
            "null",
            "not json",
            r#"{"frequency":"hourly","interval":1}"#,
            r#"{"frequency":"daily","interval":"1"}"#,
            r#"{"frequency":"daily","interval":0}"#,
            r#"{"frequency":"daily","interval":1000}"#,
            r#"{"frequency":"daily","interval":1.5}"#,
            r#"{"frequency":"weekly","interval":1e300,"byWeekDay":[9]}"#,
            r#"{"frequency":"weekly","interval":1,"byWeekDay":[7]}"#,
            r#"{"frequency":"weekly","interval":1,"byWeekDay":["1"]}"#,
            r#"{"frequency":"weekly","interval":1,"byWeekDay":3}"#,
            r#"{"frequency":"monthly","interval":1,"byMonthDay":[0]}"#,
            r#"{"frequency":"yearly","interval":1,"byMonth":[13]}"#,
            r#"{"frequency":"daily","interval":1,"timezone":5}"#,
        ] {
            assert!(parse_rule(refused).is_none(), "{refused}");
        }
        let rule = parse_rule(
            r#"{"frequency":"daily","interval":2,"count":0,"until":"nope","byWeekDay":null,"byMonth":[]}"#,
        )
        .unwrap();
        assert_eq!((rule.interval, rule.count), (2, None));
        assert!(rule.until.is_some_and(f64::is_nan));
        assert!(rule.by_week_day.is_empty() && rule.by_month.is_empty());
    }

    #[test]
    fn rules_validate_like_typescript() {
        let errors = |json: &str| validate_rule(&parse_rule(json).unwrap());
        assert!(errors(r#"{"frequency":"weekly","interval":2,"byWeekDay":[1,5]}"#).is_empty());
        assert_eq!(
            errors(
                r#"{"frequency":"monthly","interval":1,"count":-1,"until":"2026-01-01","byWeekDay":[1]}"#
            ),
            [
                "Count must be greater than 0",
                "Cannot specify both count and until date",
                "byWeekDay can only be used with weekly or daily frequency"
            ]
        );
        assert_eq!(
            errors(r#"{"frequency":"weekly","interval":1,"byMonthDay":[1],"byMonth":[2]}"#),
            [
                "byMonthDay can only be used with monthly or yearly frequency",
                "byMonth can only be used with yearly frequency"
            ]
        );
    }

    #[test]
    fn exceptions_follow_their_occurrence_when_a_series_moves() {
        let follow = |old: (&str, &str), new: (&str, &str), dates: &[&str]| {
            let (old_rule, new_rule) = (parse_rule(old.0).unwrap(), parse_rule(new.0).unwrap());
            follow_occurrences(
                (&old_rule, ms(old.1)),
                (&new_rule, ms(new.1)),
                ms(old.1),
                &dates.iter().map(|date| ms(date)).collect::<Vec<_>>(),
            )
            .unwrap()
            .map(|dates| {
                dates
                    .into_iter()
                    .map(|date| date.map(iso))
                    .collect::<Vec<_>>()
            })
        };
        let some = |dates: &[&str]| {
            Some(
                dates
                    .iter()
                    .map(|date| Some((*date).to_owned()))
                    .collect::<Vec<_>>(),
            )
        };
        let weekly = r#"{"frequency":"weekly","interval":1}"#;
        assert_eq!(
            follow(
                (weekly, "2099-03-02T09:00:00Z"),
                (weekly, "2099-03-03T11:00:00Z"),
                &["2099-03-02T09:00:00Z", "2099-03-16T09:00:00Z"]
            ),
            some(&["2099-03-03T11:00:00.000Z", "2099-03-17T11:00:00.000Z"])
        );
        // Only the first occurrence leaves a rule that still names its weekday.
        let mondays = r#"{"frequency":"weekly","interval":1,"byWeekDay":[1]}"#;
        assert_eq!(
            follow(
                (mondays, "2099-03-02T09:00:00Z"),
                (mondays, "2099-03-03T09:00:00Z"),
                &["2099-03-02T09:00:00Z", "2099-03-16T09:00:00Z"]
            ),
            some(&["2099-03-03T09:00:00.000Z", "2099-03-16T09:00:00.000Z"])
        );
        // The last day of a short month stands for the 31st, so a move by one day is not one day everywhere.
        let monthly = r#"{"frequency":"monthly","interval":1}"#;
        assert_eq!(
            follow(
                (monthly, "2099-01-30T09:00:00Z"),
                (monthly, "2099-01-31T09:00:00Z"),
                &["2099-02-28T09:00:00Z", "2099-03-30T09:00:00Z"]
            ),
            some(&["2099-02-28T09:00:00.000Z", "2099-03-31T09:00:00.000Z"])
        );
        // The wall clock is kept across the change to summer time on 29 March.
        let zoned = r#"{"frequency":"weekly","interval":1,"timezone":"Europe/Amsterdam"}"#;
        assert_eq!(
            follow(
                (zoned, "2099-03-23T08:00:00Z"),
                (zoned, "2099-03-24T08:00:00Z"),
                &["2099-03-30T07:00:00Z", "2099-03-31T07:00:00Z"]
            ),
            Some(vec![Some("2099-03-31T07:00:00.000Z".into()), None]),
            "a day without an occurrence has nothing to follow"
        );
        let daily = r#"{"frequency":"daily","interval":1}"#;
        assert_eq!(
            follow(
                (weekly, "2099-03-02T09:00:00Z"),
                (daily, "2099-03-02T09:00:00Z"),
                &["2099-03-16T09:00:00Z"]
            ),
            None,
            "a new rule has other occurrences"
        );
    }

    #[test]
    fn following_a_rule_without_occurrences_ends() {
        let never = parse_rule(r#"{"frequency":"daily","interval":7,"byWeekDay":[2]}"#).unwrap();
        let start = ms("2099-03-02T09:00:00Z");
        let far = ms("2999-03-02T09:00:00Z");
        assert_eq!(
            follow_occurrences((&never, start), (&never, start + DAY_MS), start, &[far]).unwrap(),
            Some(vec![None])
        );
    }

    #[test]
    fn exceptions_follow_a_series_split_at_a_later_occurrence() {
        // The 31st of a shorter month is its last day, which the new half counts from.
        let monthly = parse_rule(r#"{"frequency":"monthly","interval":1}"#).unwrap();
        let follow = |from: &str| {
            follow_occurrences(
                (&monthly, ms("2099-01-31T09:00:00Z")),
                (&monthly, ms("2099-02-27T10:00:00Z")),
                ms(from),
                &[ms("2099-03-31T09:00:00Z")],
            )
            .unwrap()
        };
        assert_eq!(
            follow("2099-02-28T09:00:00Z"),
            Some(vec![Some(ms("2099-03-27T10:00:00Z"))])
        );
        assert_eq!(follow("2099-02-20T09:00:00Z"), None, "no occurrence");

        let named = parse_rule(r#"{"frequency":"monthly","interval":1,"byMonthDay":[31]}"#);
        let followed = follow_occurrences(
            (&monthly, ms("2099-01-31T09:00:00Z")),
            (&named.unwrap(), ms("2099-02-28T10:00:00Z")),
            ms("2099-02-28T09:00:00Z"),
            &[ms("2099-03-31T09:00:00Z")],
        );
        assert_eq!(
            followed.unwrap(),
            Some(vec![Some(ms("2099-03-31T10:00:00Z"))]),
            "a half that names the 31st repeats as before"
        );
    }

    #[test]
    fn an_unknown_time_zone_is_an_error() {
        let rule = r#"{"frequency":"daily","interval":1,"timezone":"Mars/Olympus"}"#;
        assert!(generate_instances(0, parse_rule(rule), 0, 1, &[]).is_err());
    }
}
