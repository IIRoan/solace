use std::collections::HashSet;

use sea_orm_migration::prelude::*;
use sea_orm_migration::sea_orm::{ConnectionTrait, Statement};

use crate::events::recurrence::{
    RecurrenceError, at_series_time, day_of, occurs_at, parse_rule, zoned_rule,
};
use crate::instant;

#[derive(DeriveMigrationName)]
pub struct Migration;

/// A rule repeating in its event's zone, and the new instant of each exception that has another one there.
struct Repaired {
    rule: String,
    moved: Vec<(String, i64)>,
}

fn repair(
    rule: &str,
    timezone: &str,
    start: i64,
    exceptions: &[(String, i64)],
) -> Result<Option<Repaired>, RecurrenceError> {
    let Some(utc) = parse_rule(rule) else {
        return Ok(None);
    };
    let text = zoned_rule(rule.to_owned(), timezone);
    let Some(mut zoned) = parse_rule(&text).filter(|_| text != rule) else {
        return Ok(None);
    };
    if let Some(until) = utc.until.filter(|until| until.is_finite()) {
        let until = until as i64;
        // The last day still counts when its occurrence now comes an hour later than the end that was stored.
        let last = at_series_time(&utc, start, until, 0)?;
        let end = at_series_time(&zoned, start, last, 0)?;
        if last <= until
            && end > until
            && let Some(at) = instant::from_unix_millis(end)
        {
            zoned.raw["until"] = instant::iso(at).0.into();
            zoned.until = Some(end as f64);
        }
    }
    let mut taken: HashSet<i64> = exceptions.iter().map(|(_, date)| *date).collect();
    let mut moved = Vec::new();
    for (id, date) in exceptions {
        // The day people saw the occurrence on, else the day of its UTC date, which is the one the rule names.
        let named = day_of(&utc, *date)? - day_of(&zoned, *date)?;
        for days in [0, named] {
            let new = at_series_time(&zoned, start, *date, days)?;
            if !occurs_at(start, zoned.clone(), new)? {
                continue;
            }
            if new != *date && taken.insert(new) {
                moved.push((id.clone(), new));
            }
            break;
        }
    }
    Ok(Some(Repaired {
        rule: zoned.raw.to_string(),
        moved,
    }))
}

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        let backend = db.get_database_backend();
        // A subscribed or synced series repeats as its feed says.
        let series = db
            .query_all_raw(Statement::from_string(
                backend,
                r#"SELECT id, start, timezone, recurrence FROM calendar_event
                   WHERE recurrence IS NOT NULL AND subscription_id IS NULL AND NOT is_synced"#,
            ))
            .await?;
        let mut repaired = 0;
        for row in series {
            let id: String = row.try_get("", "id")?;
            let rule: String = row.try_get("", "recurrence")?;
            let timezone: String = row.try_get("", "timezone")?;
            let start = instant::unix_millis(row.try_get("", "start")?);
            let exceptions = db
                .query_all_raw(Statement::from_sql_and_values(
                    backend,
                    "SELECT id, exception_date FROM recurrence_exception WHERE parent_event_id = $1 ORDER BY exception_date",
                    [id.as_str().into()],
                ))
                .await?
                .iter()
                .map(|row| {
                    let date = instant::unix_millis(row.try_get("", "exception_date")?);
                    Ok((row.try_get("", "id")?, date))
                })
                .collect::<Result<Vec<_>, DbErr>>()?;
            // A series that cannot be read this way stays as it is.
            let Ok(Some(new)) = repair(&rule, &timezone, start, &exceptions) else {
                continue;
            };
            let stored = db
                .execute_raw(Statement::from_sql_and_values(
                    backend,
                    "UPDATE calendar_event SET recurrence = $1 WHERE id = $2 AND recurrence = $3",
                    [new.rule.into(), id.into(), rule.into()],
                ))
                .await?;
            if stored.rows_affected() == 0 {
                continue;
            }
            repaired += 1;
            for (id, date) in new.moved {
                db.execute_raw(Statement::from_sql_and_values(
                    backend,
                    "UPDATE recurrence_exception SET exception_date = $1 WHERE id = $2",
                    [instant::from_unix_millis(date).into(), id.into()],
                ))
                .await?;
            }
        }
        tracing::info!(
            repaired,
            "Recurring rules repeat in their event's time zone"
        );
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;

    fn ms(iso: &str) -> i64 {
        instant::parse_js_date(iso).unwrap()
    }

    fn repaired(rule: &str, start: &str, exceptions: &[&str]) -> (String, Vec<(String, String)>) {
        let dates: Vec<(String, i64)> = exceptions
            .iter()
            .map(|date| ((*date).to_owned(), ms(date)))
            .collect();
        let new = repair(rule, "Europe/Amsterdam", ms(start), &dates)
            .unwrap()
            .unwrap();
        let moved = new.moved.into_iter().map(|(id, date)| {
            let date = instant::from_unix_millis(date).unwrap();
            (id, instant::iso(date).0)
        });
        (new.rule, moved.collect())
    }

    #[test]
    fn deleted_occurrences_stay_deleted_across_a_clock_change() {
        let (rule, moved) = repaired(
            r#"{"frequency":"weekly","interval":1}"#,
            "2099-03-02T09:00:00.000Z",
            &["2099-03-09T09:00:00.000Z", "2099-04-06T09:00:00.000Z"],
        );
        assert_eq!(
            rule,
            r#"{"frequency":"weekly","interval":1,"timezone":"Europe/Amsterdam"}"#
        );
        assert_eq!(
            moved,
            [(
                "2099-04-06T09:00:00.000Z".into(),
                "2099-04-06T08:00:00.000Z".into()
            )]
        );
    }

    #[test]
    fn a_rule_that_names_a_weekday_hides_that_weekday() {
        // Monday 00:30 in Amsterdam is Sunday evening in UTC, so the old rule showed its Mondays on Tuesday.
        let (_, moved) = repaired(
            r#"{"frequency":"weekly","interval":1,"byWeekDay":[1]}"#,
            "2099-03-01T23:30:00.000Z",
            &["2099-03-09T23:30:00.000Z"],
        );
        assert_eq!(
            moved,
            [(
                "2099-03-09T23:30:00.000Z".into(),
                "2099-03-08T23:30:00.000Z".into()
            )]
        );
    }

    #[test]
    fn the_last_occurrence_stays_when_the_clocks_go_back() {
        let (rule, _) = repaired(
            r#"{"frequency":"daily","interval":1,"until":"2099-10-26T08:00:00.000Z"}"#,
            "2099-10-20T08:00:00.000Z",
            &[],
        );
        assert_eq!(
            rule,
            r#"{"frequency":"daily","interval":1,"until":"2099-10-26T09:00:00.000Z","timezone":"Europe/Amsterdam"}"#
        );
    }

    #[test]
    fn a_rule_with_a_zone_is_left_alone() {
        let rule = r#"{"frequency":"daily","interval":1,"timezone":"UTC"}"#;
        assert!(repair(rule, "Europe/Amsterdam", 0, &[]).unwrap().is_none());
    }

    #[tokio::test]
    async fn stored_series_are_repaired_and_feeds_are_not() {
        let scratch = crate::db::scratch::ScratchDatabase::create().await;
        let db = &scratch.db;
        let rule = r#"{"frequency":"weekly","interval":1}"#;
        db.execute_unprepared(&format!(
            r#"
INSERT INTO "user" (id, name, email, updated_at) VALUES ('owner', 'Test', 'owner@solace.test', now());
INSERT INTO calendar (id, name, color, user_id, updated_at) VALUES ('calendar', '', 'blue', 'owner', now());
INSERT INTO calendar_event (id, title, start, "end", calendar_id, user_id, updated_at, timezone, recurrence, is_synced, subscription_id)
SELECT id, '', '2099-03-02 09:00', '2099-03-02 10:00', 'calendar', 'owner', now(), 'Europe/Amsterdam', '{rule}', feed IS NOT NULL, feed
FROM (VALUES ('own', NULL), ('feed', 'subscription')) AS series (id, feed);
INSERT INTO recurrence_exception (id, parent_event_id, exception_date, type, updated_at)
SELECT 'x-' || id, id, '2099-04-06 09:00', 'deleted', now() FROM calendar_event;
"#
        ))
        .await
        .unwrap();
        // Run twice, as a second run finds nothing left to repair.
        for _ in 0..2 {
            Migration.up(&SchemaManager::new(db)).await.unwrap();
        }
        let rows = db
            .query_all_raw(Statement::from_string(
                db.get_database_backend(),
                "SELECT e.recurrence, x.exception_date::text AS date FROM calendar_event e
                 JOIN recurrence_exception x ON x.parent_event_id = e.id ORDER BY e.id",
            ))
            .await
            .unwrap();
        let stored: Vec<(String, String)> = rows
            .iter()
            .map(|row| {
                (
                    row.try_get("", "recurrence").unwrap(),
                    row.try_get("", "date").unwrap(),
                )
            })
            .collect();
        let zoned = r#"{"frequency":"weekly","interval":1,"timezone":"Europe/Amsterdam"}"#;
        assert_eq!(
            stored,
            [
                (rule.to_owned(), "2099-04-06 09:00:00".to_owned()),
                (zoned.to_owned(), "2099-04-06 08:00:00".to_owned()),
            ]
        );
    }
}
