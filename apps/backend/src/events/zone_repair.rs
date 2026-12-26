//! Gives a rule stored before rules named their event's zone that zone, without moving what people see today to another day.

use std::collections::HashSet;

use super::recurrence::{
    RecurrenceError, Rule, at_series_time, day_of, follow_occurrences, names_first_day, occurs_at,
    parse_rule, rezoned,
};

/// From this day on, 23 December 2026, clients could move a series and name its new days in UTC, so a rule saved later no longer tells which days it means.
const MOVED_RULES_SINCE: i64 = 1_797_984_000_000;

/// A client saves the reminders of a new event right after it, which counts as a change of the event.
const MADE_WITHIN_MS: i64 = 10_000;

/// How a series was last saved, which tells what the days its rule names can mean.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Saved {
    /// Before clients could move a rule, so it names the days people picked.
    BeforeMoves,
    /// Only when it was made; the form can have started from a copy of a moved rule, which names the first day in UTC.
    WhenMade,
    /// Any other way.
    Since,
}

impl Saved {
    /// The half a split made is a new row too, but one without an `external_id`, and its rule can have moved.
    pub fn of(created_at: i64, updated_at: i64, external_id: Option<&str>) -> Self {
        if updated_at < MOVED_RULES_SINCE {
            Self::BeforeMoves
        } else if external_id.is_some() && updated_at - created_at < MADE_WITHIN_MS {
            Self::WhenMade
        } else {
            Self::Since
        }
    }
}

/// The rule in the event's zone and its exceptions, in their order, on the occurrences they were made for; `None` leaves the series as it is, as when `saved` does not settle what its days mean.
pub fn repair(
    rule: &str,
    timezone: &str,
    start: i64,
    exceptions: &[i64],
    saved: Saved,
) -> Result<Option<(String, Vec<i64>)>, RecurrenceError> {
    let Some(old) = parse_rule(rule).filter(|rule| rule.timezone.is_none()) else {
        return Ok(None);
    };
    let mut named = old.clone();
    named.timezone = Some(timezone.to_owned());
    named.raw["timezone"] = timezone.into();
    let same_day = day_of(&old, start)? == day_of(&named, start)?;
    let names_none =
        old.by_week_day.is_empty() && old.by_month_day.is_empty() && old.by_month.is_empty();
    let names = names_first_day(&old, start, timezone)?;
    if same_day || names_none || names == (true, false) {
        let Some(new) = rezoned(&old, start, timezone) else {
            return Ok(None);
        };
        let followed = follow_occurrences((&old, start), (&new, start), start, exceptions)?;
        let moved = exceptions
            .iter()
            .zip(followed.unwrap_or_else(|| vec![None; exceptions.len()]))
            .map(|(date, followed)| followed.unwrap_or(*date));
        return Ok(Some((new.raw.to_string(), moved.collect())));
    }
    let picked = match saved {
        Saved::BeforeMoves => true,
        Saved::WhenMade => names == (false, true),
        Saved::Since => false,
    };
    if !picked || !ends_alike(&old, &named, start)? {
        return Ok(None);
    }
    let moved = named_occurrences(&old, &named, start, exceptions)?;
    Ok(moved.map(|moved| (named.raw.to_string(), moved)))
}

/// The instant of a named day in the event's zone, given one of the old rule on it.
fn on_named_day(old: &Rule, named: &Rule, start: i64, date: i64) -> Result<i64, RecurrenceError> {
    at_series_time(
        named,
        start,
        date,
        day_of(old, date)? - day_of(named, date)?,
    )
}

/// The occurrences the exceptions hide, each another one: the one on the day people saw, else the nearest one left from the day the rule names on. A first day that was listed twice needs only its first one.
fn named_occurrences(
    old: &Rule,
    named: &Rule,
    start: i64,
    dates: &[i64],
) -> Result<Option<Vec<i64>>, RecurrenceError> {
    let hides = |date: i64| Ok(date > start && occurs_at(start, named.clone(), date)?);
    let mut moved = dates.to_vec();
    let mut taken = HashSet::from([start]);
    let mut others = Vec::new();
    for (new, date) in moved
        .iter_mut()
        .zip(dates)
        .filter(|(_, date)| **date != start)
    {
        let same_day = at_series_time(named, start, *date, 0)?;
        if hides(same_day)? {
            taken.insert(same_day);
            *new = same_day;
        } else {
            others.push((new, *date));
        }
    }
    for (new, date) in others {
        let step = day_of(old, date)? - day_of(named, date)?;
        let mut days = step;
        let mut free = at_series_time(named, start, date, days)?;
        while free > start && taken.contains(&free) {
            days += step;
            free = at_series_time(named, start, date, days)?;
        }
        if hides(free)? {
            taken.insert(free);
            *new = free;
        } else if free > start {
            return Ok(None);
        }
    }
    Ok(Some(moved))
}

/// Whether the end leaves out the same named days in both zones; an end between the two readings of a day does not say which was meant.
fn ends_alike(old: &Rule, named: &Rule, start: i64) -> Result<bool, RecurrenceError> {
    let Some(until) = old.until.filter(|until| until.is_finite()) else {
        return Ok(true);
    };
    let until = until as i64;
    for days in -1..=1 {
        let old_at = at_series_time(old, start, until, days)?;
        if (old_at <= until) != (on_named_day(old, named, start, old_at)? <= until) {
            return Ok(false);
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use serde_json::json;

    use super::*;
    use crate::events::recurrence::generate_instances;
    use crate::instant;

    const DAY_MS: i64 = 86_400_000;
    const AMSTERDAM: &str = "Europe/Amsterdam";

    fn ms(iso: &str) -> i64 {
        instant::parse_js_date(iso).unwrap()
    }

    fn iso(ms: i64) -> String {
        instant::iso(instant::from_unix_millis(ms).unwrap()).0
    }

    fn local(ms: i64, zone: &str) -> jiff::Zoned {
        jiff::Timestamp::from_millisecond(ms)
            .unwrap()
            .to_zoned(instant::time_zone(zone).unwrap())
    }

    /// What people see of a series in the year after it starts, over both clock changes.
    fn shown(rule: &str, start: i64, exceptions: &[i64]) -> Vec<i64> {
        // The half day keeps the last occurrence in view on either side of a clock change.
        let end = start + 400 * DAY_MS + DAY_MS / 2;
        generate_instances(start, parse_rule(rule), start, end, exceptions)
            .unwrap()
            .iter()
            .map(|instance| instance.date_ms)
            .collect()
    }

    /// The repaired rule and the local days, as `MM-DD HH:MM`, the first five occurrences are then shown on.
    fn first_days(rule: &str, start: &str, exceptions: &[&str], saved: Saved) -> Vec<String> {
        let dates: Vec<i64> = exceptions.iter().map(|date| ms(date)).collect();
        let (rule, dates) = repair(rule, AMSTERDAM, ms(start), &dates, saved)
            .unwrap()
            .unwrap_or_else(|| (rule.to_owned(), dates.clone()));
        shown(&rule, ms(start), &dates)
            .iter()
            .take(5)
            .map(|at| local(*at, AMSTERDAM).strftime("%m-%d %H:%M").to_string())
            .collect()
    }

    #[test]
    fn a_moved_series_keeps_the_days_it_shows_today() {
        // Monday made all-day or moved to 00:30: the client named the Sunday that is in UTC.
        for (start, time) in [
            ("2027-01-03T23:00:00.000Z", "00:00"),
            ("2027-01-03T23:30:00.000Z", "00:30"),
        ] {
            assert_eq!(
                first_days(
                    r#"{"frequency":"weekly","interval":1,"byWeekDay":[0]}"#,
                    start,
                    &[&start.replace("01-03", "01-10")],
                    Saved::Since,
                ),
                ["01-04", "01-18", "01-25", "02-01", "02-08"].map(|day| format!("{day} {time}"))
            );
        }
        assert_eq!(
            first_days(
                r#"{"frequency":"monthly","interval":1,"byMonthDay":[3],"until":"2027-04-10T23:00:00.000Z"}"#,
                "2027-01-03T23:00:00.000Z",
                &["2027-02-03T23:00:00.000Z"],
                Saved::Since,
            ),
            ["01-04 00:00", "03-04 00:00", "04-04 00:00"]
        );
    }

    #[test]
    fn a_rule_from_the_editor_gets_the_days_it_names() {
        // Monday from midnight on is Sunday evening in UTC, so the rule showed its Mondays on Tuesday.
        let monday = r#"{"frequency":"weekly","interval":1,"byWeekDay":[1]}"#;
        let start = "2027-01-03T23:00:00.000Z";
        let deleted = ["2027-01-11T23:00:00.000Z"];
        for saved in [Saved::BeforeMoves, Saved::WhenMade] {
            assert_eq!(
                first_days(monday, start, &deleted, saved),
                ["01-04", "01-18", "01-25", "02-01", "02-08"].map(|day| format!("{day} 00:00"))
            );
        }
        // Saved again since clients can move a rule, nothing tells a Monday from a moved Tuesday.
        assert_eq!(
            repair(monday, AMSTERDAM, ms(start), &[], Saved::Since).unwrap(),
            None
        );
        // Made as Monday to Friday, or a copy of a Tuesday to Saturday that a client moved.
        let weekdays = monday.replace("[1]", "[1,2,3,4,5]");
        assert_eq!(
            repair(
                &weekdays,
                AMSTERDAM,
                ms("2027-01-04T23:00:00.000Z"),
                &[],
                Saved::WhenMade
            )
            .unwrap(),
            None
        );
        // This end is the end of Monday 18 January as well as the start of a deleted Tuesday.
        let ended = monday.replace('}', r#","until":"2027-01-18T22:59:59.999Z"}"#);
        assert_eq!(
            repair(&ended, AMSTERDAM, ms(start), &[], Saved::BeforeMoves).unwrap(),
            None
        );
    }

    #[test]
    fn neighbouring_deleted_days_stay_as_many() {
        // Monday to Friday, shown from Tuesday to Saturday after its first day.
        let weekdays = r#"{"frequency":"weekly","interval":1,"byWeekDay":[1,2,3,4,5]}"#;
        let start = ms("2027-01-03T23:00:00.000Z");
        let on = |days: &[&str]| -> Vec<i64> {
            days.iter()
                .map(|day| ms(&format!("2027-01-{day}T23:00:00.000Z")))
                .collect()
        };
        // Local days are one later: Friday and Saturday, a whole week in another order, and all of the first one.
        for (deleted, hidden) in [
            (&["14", "15"][..], &["14", "13"][..]),
            (
                &["15", "11", "12", "13", "14"],
                &["10", "11", "12", "13", "14"],
            ),
            (
                &["04", "05", "06", "07", "08"],
                &["04", "05", "06", "07", "08"],
            ),
        ] {
            let (_, moved) = repair(weekdays, AMSTERDAM, start, &on(deleted), Saved::BeforeMoves)
                .unwrap()
                .unwrap();
            assert_eq!(moved, on(hidden));
        }
    }

    #[test]
    fn a_rule_that_names_no_day_keeps_its_exceptions_and_end_across_a_clock_change() {
        // All-day from Monday 6 July; in winter, UTC repeated it from Sunday 23:00.
        let start = "2026-07-05T22:00:00.000Z";
        let (rule, moved) = repair(
            r#"{"frequency":"weekly","interval":1,"until":"2026-11-01T22:00:00.000Z"}"#,
            AMSTERDAM,
            ms(start),
            &[
                ms("2026-10-18T22:00:00.000Z"),
                ms("2026-10-25T22:00:00.000Z"),
            ],
            Saved::Since,
        )
        .unwrap()
        .unwrap();
        assert_eq!(
            moved.iter().map(|date| iso(*date)).collect::<Vec<_>>(),
            ["2026-10-18T22:00:00.000Z", "2026-10-25T23:00:00.000Z"]
        );
        assert_eq!(
            rule,
            r#"{"frequency":"weekly","interval":1,"until":"2026-11-01T23:00:00.000Z","timezone":"Europe/Amsterdam"}"#
        );
        let zoned = r#"{"frequency":"daily","interval":1,"timezone":"UTC"}"#;
        assert_eq!(
            repair(zoned, AMSTERDAM, 0, &[], Saved::BeforeMoves).unwrap(),
            None
        );
    }

    /// The rules the editors offer for a first day, and the same as a client stored them after moving the series there.
    fn rules(first: &jiff::Zoned, in_utc: &jiff::Zoned, moved: bool) -> Vec<serde_json::Value> {
        let weekday = |zoned: &jiff::Zoned| i64::from(zoned.weekday().to_sunday_zero_offset());
        let day = if moved { in_utc } else { first };
        let days = weekday(in_utc) - weekday(first);
        let named = |list: &[i64]| -> Vec<i64> {
            let shift = if moved { days } else { 0 };
            list.iter().map(|day| (day + shift).rem_euclid(7)).collect()
        };
        let own = weekday(first);
        let mut rules = vec![
            json!({"frequency": "weekly", "interval": 1, "byWeekDay": named(&[own])}),
            json!({"frequency": "weekly", "interval": 2, "byWeekDay": named(&[own])}),
            json!({"frequency": "weekly", "interval": 1, "byWeekDay": named(&[own, (own + 2) % 7])}),
            json!({"frequency": "weekly", "interval": 2, "byWeekDay": named(&[own, (own + 3) % 7])}),
            json!({"frequency": "weekly", "interval": 1, "byWeekDay": named(&[1, 2, 3, 4, 5])}),
            json!({"frequency": "monthly", "interval": 1, "byMonthDay": [day.day()]}),
            json!({"frequency": "yearly", "interval": 1, "byMonth": [day.month()], "byMonthDay": [day.day()]}),
        ];
        if !moved {
            for (frequency, interval) in [
                ("daily", 1),
                ("daily", 2),
                ("weekly", 1),
                ("weekly", 2),
                ("monthly", 1),
                ("yearly", 1),
            ] {
                rules.push(json!({"frequency": frequency, "interval": interval}));
            }
        }
        rules
    }

    #[test]
    fn generated_series_change_only_where_a_wrong_day_or_time_was_shown() {
        let mut problems = Vec::new();
        let (mut series, mut kept, mut same, mut clock, mut wrong_days) = (0, 0, 0, 0, 0);
        let zones = [AMSTERDAM, "America/New_York", "Pacific/Auckland"];
        let first_days = [
            "2026-01-04",
            "2026-01-31",
            "2026-03-01",
            "2026-07-01",
            "2026-10-31",
            "2026-12-31",
        ];
        for zone in zones {
            for (first_day, time) in first_days
                .iter()
                .flat_map(|day| ["00:00", "09:00", "23:30"].map(|time| (day, time)))
            {
                let first = format!("{first_day}T{time}:00[{zone}]")
                    .parse::<jiff::Zoned>()
                    .unwrap();
                let start = first.timestamp().as_millisecond();
                for moved in [false, true] {
                    for bare in rules(&first, &local(start, "UTC"), moved) {
                        let all = shown(&bare.to_string(), start, &[]);
                        let mut ends = vec![json!({}), json!({"count": 5})];
                        // Ended by deleting what follows, and by the last day picked in the editor.
                        if let Some(next) = all.get(6) {
                            let day_end = local(*next, zone).end_of_day().unwrap();
                            ends.push(json!({"until": iso(next - 1)}));
                            ends.push(json!({"until": iso(day_end.timestamp().as_millisecond())}));
                        }
                        for end in ends {
                            let mut rule = bare.clone();
                            rule.as_object_mut()
                                .unwrap()
                                .extend(end.as_object().unwrap().clone());
                            let rule = rule.to_string();
                            let before = shown(&rule, start, &[]);
                            let exceptions: Vec<i64> =
                                before.iter().skip(1).step_by(3).copied().collect();
                            // The first two are neighbours, which can want the same day.
                            let exceptions: Vec<i64> = before
                                .get(2)
                                .into_iter()
                                .chain(&exceptions)
                                .copied()
                                .collect();
                            let before = shown(&rule, start, &exceptions);
                            for saved in [Saved::BeforeMoves, Saved::WhenMade, Saved::Since] {
                                // Only clients of the last days stored moved rules, which a new event can copy.
                                if moved && saved == Saved::BeforeMoves {
                                    continue;
                                }
                                series += 1;
                                let Some((new, dates)) =
                                    repair(&rule, zone, start, &exceptions, saved).unwrap()
                                else {
                                    kept += 1;
                                    continue;
                                };
                                let after = shown(&new, start, &dates);
                                let case = format!("{zone} {first_day} {time} {rule} became {new}");
                                let offset = |at: i64| local(at, zone).offset();
                                let mut wrong = false;
                                let mut other_time = false;
                                for (old, new) in before.iter().zip(&after) {
                                    wrong |= (old - new).abs() > 2 * 3_600_000;
                                    other_time |= old != new;
                                    if !wrong && old != new && offset(*old) == offset(start) {
                                        problems.push(format!("{case}: at another time"));
                                    }
                                }
                                if wrong || before.len() != after.len() {
                                    // Days may change only to the ones the rule names, or the one it starts on.
                                    let named = parse_rule(&new).unwrap();
                                    let is_named = |at: i64| {
                                        // A series always shows the day it starts on.
                                        if at == start {
                                            return true;
                                        }
                                        let day = local(at, zone);
                                        let fits = |list: &[i64], own: i64, first: i64| match list {
                                            [] => own == first,
                                            days => days.contains(&own),
                                        };
                                        let last = i64::from(day.days_in_month());
                                        let date = |day: i64| day.min(last);
                                        match named.frequency {
                                            crate::integrations::ics::Frequency::Daily => true,
                                            crate::integrations::ics::Frequency::Weekly => fits(
                                                &named.by_week_day,
                                                day.weekday().to_sunday_zero_offset().into(),
                                                first.weekday().to_sunday_zero_offset().into(),
                                            ),
                                            _ => fits(
                                                &named
                                                    .by_month_day
                                                    .iter()
                                                    .map(|day| date(*day))
                                                    .collect::<Vec<_>>(),
                                                day.day().into(),
                                                date(first.day().into()),
                                            ),
                                        }
                                    };
                                    if !after.iter().all(|at| is_named(*at)) {
                                        problems.push(format!("{case}: not on its days"));
                                    }
                                    // Deleted dates and an end can hide the wrong days, so the series is compared without them.
                                    let mut endless: serde_json::Value =
                                        serde_json::from_str(&new).unwrap();
                                    let fields = endless.as_object_mut().unwrap();
                                    fields.retain(|key, _| key != "count" && key != "until");
                                    let right = shown(&endless.to_string(), start, &[]);
                                    let same_days = right.len() == all.len()
                                        && right
                                            .iter()
                                            .zip(&all)
                                            .all(|(new, old)| (new - old).abs() <= 2 * 3_600_000);
                                    if same_days {
                                        problems.push(format!("{case}: was right"));
                                    }
                                    wrong_days += 1;
                                } else if other_time {
                                    clock += 1;
                                } else {
                                    same += 1;
                                }
                            }
                        }
                    }
                }
            }
        }
        assert!(
            problems.is_empty(),
            "{}: {:#?}",
            problems.len(),
            &problems[..problems.len().min(20)]
        );
        assert!(
            [series, same, clock, wrong_days, kept]
                .iter()
                .all(|count| *count > 0)
        );
    }
}
