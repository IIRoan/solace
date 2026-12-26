use sea_orm_migration::prelude::*;
use sea_orm_migration::sea_orm::{ConnectionTrait, Statement};

use crate::events::zone_repair::{Saved, repair};
use crate::instant;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        let backend = db.get_database_backend();
        // A subscribed or synced series repeats as its feed says.
        let series = db
            .query_all_raw(Statement::from_string(
                backend,
                r#"SELECT id, start, timezone, recurrence, created_at, updated_at, external_id FROM calendar_event
                   WHERE recurrence IS NOT NULL AND subscription_id IS NULL AND NOT is_synced"#,
            ))
            .await?;
        let mut repaired = 0;
        for row in series {
            let id: String = row.try_get("", "id")?;
            let rule: String = row.try_get("", "recurrence")?;
            let timezone: String = row.try_get("", "timezone")?;
            let start = instant::unix_millis(row.try_get("", "start")?);
            let saved = Saved::of(
                instant::unix_millis(row.try_get("", "created_at")?),
                instant::unix_millis(row.try_get("", "updated_at")?),
                row.try_get::<Option<String>>("", "external_id")?.as_deref(),
            );
            let mut exceptions = Vec::new();
            for row in db
                .query_all_raw(Statement::from_sql_and_values(
                    backend,
                    "SELECT id, exception_date FROM recurrence_exception WHERE parent_event_id = $1 ORDER BY exception_date",
                    [id.as_str().into()],
                ))
                .await?
            {
                let date = instant::unix_millis(row.try_get("", "exception_date")?);
                exceptions.push((row.try_get::<String>("", "id")?, date));
            }
            let dates: Vec<i64> = exceptions.iter().map(|(_, date)| *date).collect();
            // A series that cannot be read this way stays as it is.
            let Ok(Some((new, moved))) = repair(&rule, &timezone, start, &dates, saved) else {
                continue;
            };
            let stored = db
                .execute_raw(Statement::from_sql_and_values(
                    backend,
                    "UPDATE calendar_event SET recurrence = $1 WHERE id = $2 AND recurrence = $3",
                    [new.into(), id.into(), rule.into()],
                ))
                .await?;
            if stored.rows_affected() == 0 {
                continue;
            }
            repaired += 1;
            // Each day is freed before the next exception takes it: earlier ones first, and later ones last to first.
            let (earlier, later): (Vec<_>, Vec<_>) = exceptions
                .into_iter()
                .zip(moved)
                .filter(|((_, date), new)| date != new)
                .partition(|((_, date), new)| new < date);
            for ((id, _), date) in earlier.into_iter().chain(later.into_iter().rev()) {
                db.execute_raw(Statement::from_sql_and_values(
                    backend,
                    "UPDATE recurrence_exception x SET exception_date = $1 WHERE id = $2 AND NOT EXISTS
                     (SELECT 1 FROM recurrence_exception o WHERE o.parent_event_id = x.parent_event_id AND o.exception_date = $1)",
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
-- Mondays made all-day: moved by a client to the Sunday that is in UTC, or named Monday, which only an older one and one never saved again surely mean.
INSERT INTO calendar_event (id, title, start, "end", calendar_id, user_id, created_at, updated_at, external_id, timezone, recurrence, is_synced)
SELECT id, '', '2099-03-01 23:00', '2099-03-02 23:00', 'calendar', 'owner', made::timestamp, saved::timestamp, external, 'Europe/Amsterdam',
  '{{"frequency":"weekly","interval":1,"byWeekDay":[' || day || ']}}', false
FROM (VALUES ('moved', 0, '2026-12-01', '2026-12-24', 'x'), ('named', 1, '2026-11-01', '2026-12-01', 'x'), ('named-made', 1, '2026-12-24', '2026-12-24 00:00:02', 'x'),
  ('saved-late', 1, '2026-12-01', '2026-12-24', 'x'), ('split-half', 1, '2026-12-24', '2026-12-24', NULL)) AS series (id, day, made, saved, external);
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
        let days = db
            .query_all_raw(Statement::from_string(
                db.get_database_backend(),
                "SELECT recurrence FROM calendar_event WHERE recurrence LIKE '%byWeekDay%' ORDER BY id",
            ))
            .await
            .unwrap()
            .iter()
            .map(|row| row.try_get("", "recurrence").unwrap())
            .collect::<Vec<String>>();
        let monday = r#"{"frequency":"weekly","interval":1,"byWeekDay":[1]}"#;
        let in_zone = monday.replace('}', r#","timezone":"Europe/Amsterdam"}"#);
        let in_zone = in_zone.as_str();
        assert_eq!(days, [in_zone, in_zone, in_zone, monday, monday]);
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
