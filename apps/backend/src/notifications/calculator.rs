//! `NotificationCalculator` from `lib/notification-calculator.ts`: when a reminder fires, and its wall-clock time in the event's zone.

use time::PrimitiveDateTime;

use crate::events::recurrence::{Rule, generate_instances, parse_rule};
use crate::instant::{resolve_timezone, unix_millis};

/// JavaScript's `Date` range: anything beyond it is an invalid date.
const MAX_TIME_MS: i64 = 8_640_000_000_000_000;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum CalculatorError {
    #[error("Invalid event start time")]
    InvalidStart,
    #[error("Minutes before must be a non-negative integer")]
    InvalidMinutes,
    #[error("Invalid date provided")]
    InvalidDate,
    #[error("Invalid time zone")]
    InvalidTimeZone,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Schedule {
    pub notification_time_ms: i64,
    /// `YYYY-MM-DDTHH:mm:ss` in `notification_timezone`.
    pub notification_date_local: String,
    pub notification_timezone: String,
}

fn valid(ms: i64) -> bool {
    ms.abs() <= MAX_TIME_MS
}

/// `roundToMinute`: seconds and milliseconds dropped (the servers run in UTC, so local and UTC minutes agree).
pub fn round_to_minute(ms: i64) -> Result<i64, CalculatorError> {
    if !valid(ms) {
        return Err(CalculatorError::InvalidDate);
    }
    Ok(ms - ms.rem_euclid(60_000))
}

pub fn calculate_notification_time(
    start_ms: i64,
    minutes_before: f64,
) -> Result<i64, CalculatorError> {
    if !valid(start_ms) {
        return Err(CalculatorError::InvalidStart);
    }
    if minutes_before.fract() != 0.0 || !minutes_before.is_finite() || minutes_before < 0.0 {
        return Err(CalculatorError::InvalidMinutes);
    }
    // Lead times are capped at 30 days upstream, so the product fits easily.
    round_to_minute(start_ms - (minutes_before as i64) * 60_000)
}

/// `formatLocalDateTime` with the `sv-SE` formatter: an ISO-like local date-time without offset.
pub fn format_local_datetime(ms: i64, timezone: &str) -> Result<String, CalculatorError> {
    if !valid(ms) {
        return Err(CalculatorError::InvalidDate);
    }
    let zone = crate::instant::time_zone(&resolve_timezone(Some(timezone)))
        .ok_or(CalculatorError::InvalidTimeZone)?;
    let timestamp =
        jiff::Timestamp::from_millisecond(ms).map_err(|_| CalculatorError::InvalidDate)?;
    Ok(zone
        .to_datetime(timestamp)
        .strftime("%Y-%m-%dT%H:%M:%S")
        .to_string())
}

pub fn build_schedule(
    start_ms: i64,
    minutes_before: f64,
    timezone: Option<&str>,
) -> Result<Schedule, CalculatorError> {
    let notification_time_ms = calculate_notification_time(start_ms, minutes_before)?;
    let notification_timezone = resolve_timezone(timezone);
    Ok(Schedule {
        notification_date_local: format_local_datetime(
            notification_time_ms,
            &notification_timezone,
        )?,
        notification_time_ms,
        notification_timezone,
    })
}

pub fn is_event_in_future(start_ms: i64, now_ms: i64) -> bool {
    valid(start_ms) && valid(now_ms) && start_ms > now_ms
}

/// `scheduleUpcomingReminder`: none for a past event; a lead time already past fires on the next minute, the first one `chk_notification_time_future` accepts.
pub fn schedule_upcoming_reminder(
    start_ms: i64,
    minutes_before: f64,
    timezone: Option<&str>,
    now_ms: i64,
) -> Result<Option<Schedule>, CalculatorError> {
    if !is_event_in_future(start_ms, now_ms) {
        return Ok(None);
    }
    let schedule = build_schedule(start_ms, minutes_before, timezone)?;
    if schedule.notification_time_ms > now_ms {
        return Ok(Some(schedule));
    }
    let notification_time_ms = round_to_minute(now_ms)? + 60_000;
    Ok(Some(Schedule {
        notification_date_local: format_local_datetime(
            notification_time_ms,
            &schedule.notification_timezone,
        )?,
        notification_time_ms,
        notification_timezone: schedule.notification_timezone,
    }))
}

/// The starts an event's reminders count back from: its own, or that of every occurrence of a series.
pub struct Occurrences {
    start: i64,
    rule: Option<Rule>,
    exceptions: Vec<i64>,
}

impl Occurrences {
    pub fn new(
        start: PrimitiveDateTime,
        recurrence: Option<&str>,
        exceptions: impl IntoIterator<Item = PrimitiveDateTime>,
    ) -> Self {
        Self {
            start: unix_millis(start),
            rule: recurrence.and_then(parse_rule),
            exceptions: exceptions.into_iter().map(unix_millis).collect(),
        }
    }

    fn between(&self, from: i64, to: i64) -> Vec<i64> {
        generate_instances(self.start, self.rule.clone(), from, to, &self.exceptions)
            .unwrap_or_default()
            .into_iter()
            .map(|instance| instance.date_ms)
            .collect()
    }

    /// The first start at or after `from`.
    pub fn first_from(&self, from: i64) -> Option<i64> {
        if self.rule.is_none() {
            return (self.start >= from).then_some(self.start);
        }
        // Looks far ahead only when nothing is near, so a daily series is not listed for years.
        [32, 400, 40_000].into_iter().find_map(|days| {
            self.between(from, from + days * 86_400_000)
                .first()
                .copied()
        })
    }

    /// The start a reminder due at `due` is for; none once a series has no such occurrence any more.
    pub fn reminded_at(&self, due: i64, minutes_before: i32) -> Option<i64> {
        if self.rule.is_none() {
            return Some(self.start);
        }
        let start = due + i64::from(minutes_before) * 60_000;
        let near = self.between(due, start + 59_999);
        // One set later than its lead before the start is due at once, nearer to that start.
        let exact = near.last().filter(|last| **last >= start);
        exact.or(near.first()).copied()
    }

    /// The first schedule after `now` that keeps the whole lead.
    pub fn next_schedule(
        &self,
        minutes_before: i32,
        timezone: &str,
        now: i64,
    ) -> Result<Option<Schedule>, CalculatorError> {
        let from = round_to_minute(now)? + (i64::from(minutes_before) + 1) * 60_000;
        self.first_from(from)
            .map(|start| build_schedule(start, f64::from(minutes_before), Some(timezone)))
            .transpose()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_series_reminds_of_every_occurrence_it_still_has() {
        let at = |iso: &str| crate::instant::from_unix_millis(ms(iso)).unwrap();
        let weekly = Occurrences::new(
            at("2026-03-16T09:00:00Z"),
            Some(r#"{"frequency":"weekly","interval":1,"timezone":"Europe/Amsterdam"}"#),
            [at("2026-04-06T08:00:00Z")],
        );
        let next = |now| {
            let schedule = weekly.next_schedule(15, "Europe/Amsterdam", ms(now));
            schedule.unwrap().unwrap().notification_date_local
        };
        assert_eq!(next("2026-03-16T08:45:20Z"), "2026-03-23T09:45:00");
        assert_eq!(
            next("2026-03-23T08:45:00Z"),
            "2026-03-30T09:45:00",
            "the clocks went forward in between"
        );
        assert_eq!(
            next("2026-03-30T07:45:00Z"),
            "2026-04-13T09:45:00",
            "the date in between was deleted"
        );
        let reminded = |due, minutes| weekly.reminded_at(ms(due), minutes);
        assert_eq!(
            reminded("2026-03-30T07:45:00Z", 15),
            Some(ms("2026-03-30T08:00:00Z"))
        );
        assert_eq!(reminded("2026-04-06T07:45:00Z", 15), None);
        assert_eq!(
            reminded("2026-03-30T07:50:00Z", 60),
            Some(ms("2026-03-30T08:00:00Z")),
            "set ten minutes before the start"
        );
        let ended = Occurrences::new(
            at("2026-03-16T09:00:00Z"),
            Some(r#"{"frequency":"weekly","interval":1,"count":2}"#),
            [],
        );
        let after = |now| ended.next_schedule(15, "UTC", ms(now)).unwrap();
        assert!(after("2026-03-16T08:45:00Z").is_some());
        assert_eq!(after("2026-03-23T08:45:00Z"), None);
    }

    fn ms(iso: &str) -> i64 {
        iso.parse::<jiff::Timestamp>().unwrap().as_millisecond()
    }

    #[test]
    fn notification_time_is_start_minus_lead_rounded_to_the_minute() {
        assert_eq!(
            calculate_notification_time(ms("2026-03-01T10:15:42.123Z"), 15.0),
            Ok(ms("2026-03-01T10:00:00Z"))
        );
    }

    #[test]
    fn calculation_rejects_an_invalid_start() {
        assert_eq!(
            calculate_notification_time(MAX_TIME_MS + 1, 15.0),
            Err(CalculatorError::InvalidStart)
        );
    }

    #[test]
    fn calculation_rejects_negative_or_fractional_minutes() {
        let start = ms("2026-03-01T10:00:00Z");
        for minutes in [-1.0, 1.5, f64::NAN] {
            assert_eq!(
                calculate_notification_time(start, minutes),
                Err(CalculatorError::InvalidMinutes),
                "{minutes}"
            );
        }
    }

    #[test]
    fn rounding_drops_seconds_and_milliseconds() {
        assert_eq!(
            round_to_minute(ms("2026-03-01T10:15:59.999Z")),
            Ok(ms("2026-03-01T10:15:00Z"))
        );
        assert_eq!(
            round_to_minute(ms("1969-12-31T23:59:30Z")),
            Ok(ms("1969-12-31T23:59:00Z"))
        );
    }

    #[test]
    fn rounding_rejects_invalid_instants() {
        assert_eq!(
            round_to_minute(-MAX_TIME_MS - 1),
            Err(CalculatorError::InvalidDate)
        );
    }

    #[test]
    fn local_datetime_formats_in_the_zone() {
        let at = ms("2026-01-15T09:05:07Z");
        assert_eq!(
            format_local_datetime(at, "UTC").unwrap(),
            "2026-01-15T09:05:07"
        );
        assert_eq!(
            format_local_datetime(at, "Europe/Amsterdam").unwrap(),
            "2026-01-15T10:05:07"
        );
    }

    #[test]
    fn local_formatting_rejects_invalid_instants() {
        assert_eq!(
            format_local_datetime(MAX_TIME_MS + 1, "UTC"),
            Err(CalculatorError::InvalidDate)
        );
    }

    #[test]
    fn schedule_trims_the_timezone() {
        let schedule = build_schedule(ms("2026-01-15T09:30:00Z"), 30.0, Some("  UTC  ")).unwrap();
        assert_eq!(schedule.notification_timezone, "UTC");
        assert_eq!(schedule.notification_date_local, "2026-01-15T09:00:00");
    }

    #[test]
    fn blank_timezone_falls_back_to_amsterdam() {
        let schedule = build_schedule(ms("2026-01-15T09:30:00Z"), 0.0, Some("   ")).unwrap();
        assert_eq!(schedule.notification_timezone, "Europe/Amsterdam");
        assert_eq!(schedule.notification_date_local, "2026-01-15T10:30:00");
    }

    #[test]
    fn future_check_is_strict() {
        let now = ms("2026-01-15T09:30:00Z");
        assert!(is_event_in_future(now + 1, now));
        assert!(!is_event_in_future(now, now));
    }

    #[test]
    fn future_check_is_false_for_invalid_instants() {
        assert!(!is_event_in_future(MAX_TIME_MS + 1, 0));
        assert!(!is_event_in_future(1, MAX_TIME_MS + 1));
    }

    #[test]
    fn an_overdue_lead_time_fires_on_the_next_minute() {
        for now in [ms("2026-01-15T09:30:42Z"), ms("2026-01-15T09:30:00Z")] {
            let schedule =
                schedule_upcoming_reminder(ms("2026-01-15T09:40:00Z"), 30.0, Some("UTC"), now)
                    .unwrap()
                    .unwrap();
            assert_eq!(schedule.notification_time_ms, ms("2026-01-15T09:31:00Z"));
            assert!(
                schedule.notification_time_ms > now,
                "after the row's created_at"
            );
            assert_eq!(schedule.notification_date_local, "2026-01-15T09:31:00");
        }
        let now = ms("2026-01-15T09:30:42Z");
        assert_eq!(
            schedule_upcoming_reminder(now - 1, 5.0, None, now),
            Ok(None)
        );
    }
}
