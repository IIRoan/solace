use sea_orm::sqlx::{self, PgPool};
use solace_server::db::scratch::ScratchDatabase;

use super::*;

#[tokio::test]
async fn mailer_uses_the_configured_private_gate() {
    let settings = Settings::from_pairs(&[
        (
            "STALWART_BASE_URL",
            "http://stalwart-gate.solace.internal:8081",
        ),
        ("STALWART_GATE_KEY", "solace-test-private-gate"),
        ("STALWART_JMAP_USERNAME", "noreply@solace.test"),
        ("STALWART_JMAP_PASSWORD", "test-password"),
        ("EMAIL_FROM", "noreply@solace.test"),
    ]);
    let db = sqlx::postgres::PgPoolOptions::new()
        .connect_lazy("postgresql://test:test@localhost/solace_test_unused")
        .unwrap();
    let worker = Worker::new(db, settings);
    let mailer = worker.mailer.as_ref().unwrap();
    assert!(!worker.can_deliver(), "APNs is not set up");
    assert_eq!(
        mailer
            .gate
            .key_for("http://stalwart-gate.solace.internal:8081/jmap/"),
        Some("solace-test-private-gate")
    );
}

/// A worker with neither mailer nor APNs, so every job ends skipped without leaving the machine.
async fn offline_worker() -> (ScratchDatabase, Worker) {
    let scratch = ScratchDatabase::create().await;
    let db = PgPool::connect(&scratch.url).await.unwrap();
    (scratch, Worker::new(db, Settings::from_pairs(&[])))
}

async fn exec(db: &PgPool, sql: &'static str) {
    sqlx::query(sql).execute(db).await.unwrap();
}

/// User `u1` (ann@solace.test) with event `e1` and its reminder `n1`, due a minute ago.
async fn due_reminder(db: &PgPool) {
    exec(db, r#"INSERT INTO "user" (id, name, email, updated_at) VALUES ('u1', 'Ann', 'ann@solace.test', NOW())"#).await;
    exec(db, "INSERT INTO calendar (id, name, color, user_id, updated_at) VALUES ('c1', 'x', '#000', 'u1', NOW())").await;
    exec(
        db,
        r#"INSERT INTO calendar_event (id, title, start, "end", user_id, calendar_id, updated_at)
           VALUES ('e1', 'x', timezone('UTC', NOW()) + interval '15 minutes', timezone('UTC', NOW()) + interval '75 minutes', 'u1', 'c1', NOW())"#,
    )
    .await;
    exec(
        db,
        "INSERT INTO event_notification (id, event_id, notification_type, minutes_before, notification_time, notification_date_local, created_at, updated_at)
         VALUES ('n1', 'e1', 'push', 15, timezone('UTC', NOW()) - interval '1 minute', '2026-01-01', timezone('UTC', NOW()) - interval '1 hour', NOW())",
    )
    .await;
}

async fn jobs_of(db: &PgPool) -> Vec<(String, String, String)> {
    sqlx::query_as(
        "SELECT channel, status, payload::text FROM notification_job ORDER BY created_at, channel",
    )
    .fetch_all(db)
    .await
    .unwrap()
}

#[tokio::test]
async fn due_reminders_become_one_job_per_channel_once() {
    let (_scratch, worker) = offline_worker().await;
    due_reminder(&worker.db).await;
    assert_eq!(schedule::claim_due(&worker.db, utc_now()).await.unwrap(), 1);
    assert_eq!(schedule::claim_due(&worker.db, utc_now()).await.unwrap(), 0);
    let jobs = jobs_of(&worker.db).await;
    assert_eq!(jobs.len(), 1);
    assert_eq!(
        (jobs[0].0.as_str(), jobs[0].1.as_str()),
        ("email", "pending")
    );
    let mut payload: Value = serde_json::from_str(&jobs[0].2).unwrap();
    let scheduled: i64 = sqlx::query_scalar(
        "SELECT FLOOR(EXTRACT(EPOCH FROM notification_time))::bigint FROM event_notification WHERE id = 'n1'",
    )
    .fetch_one(&worker.db)
    .await
    .unwrap();
    assert_eq!(
        payload["dueAt"].take(),
        json!(scheduled),
        "the job keeps when the reminder was due, so a late push still shows the right start"
    );
    payload.as_object_mut().unwrap().remove("dueAt");
    assert_eq!(
        payload,
        json!({"kind": "event_reminder", "eventId": "e1", "scheduleId": "n1", "minutesBefore": 15})
    );
    let sent: bool = sqlx::query_scalar("SELECT is_sent FROM event_notification WHERE id = 'n1'")
        .fetch_one(&worker.db)
        .await
        .unwrap();
    assert!(sent);
}

#[tokio::test]
async fn deleted_users_cannot_get_late_delivery_logs() {
    let (_scratch, worker) = offline_worker().await;
    due_reminder(&worker.db).await;
    schedule::claim_due(&worker.db, utc_now()).await.unwrap();
    let job = jobs::claim_pending(&worker.db, 1).await.unwrap().remove(0);
    exec(&worker.db, "DELETE FROM \"user\" WHERE id = 'u1'").await;
    jobs::mark_sent(&worker.db, &job.id).await.unwrap();
    jobs::insert_log(&worker.db, &job, "sent").await.unwrap();
    let logs: i64 = sqlx::query_scalar("SELECT count(*) FROM notification_log")
        .fetch_one(&worker.db)
        .await
        .unwrap();
    assert_eq!(logs, 0);
}

#[tokio::test]
async fn accepted_devices_are_not_retried_and_never_trigger_fallback() {
    use solace_server::integrations::stalwart::fake::Reply;
    let (_scratch, mut worker) = offline_worker().await;
    due_reminder(&worker.db).await;
    exec(&worker.db, "INSERT INTO push_device (id, user_id, platform, bundle_id, environment, token, token_hash, updated_at) VALUES ('d1','u1','ios','onl.solace.calendar','production','accepted','h1',NOW()), ('d2','u1','ios','onl.solace.calendar','production','rejected','h2',NOW())").await;
    exec(&worker.db, "INSERT INTO mail_directory_entry (id,user_id,email,local_part,domain,stalwart_account_id,stalwart_domain_id,public_key_armored,public_key_fingerprint,updated_at) VALUES ('m1','u1','ann@solace.test','ann','solace.test','a','d','k','f',NOW())").await;
    let (fake, apns) = crate::apns::tests::apns_answering(|path| {
        if path.ends_with("/accepted") {
            Reply::status(200)
        } else {
            Reply::status_json(503, json!({"reason":"ServiceUnavailable"}))
        }
    })
    .await;
    worker.apns = Some(apns);
    for _ in 0..jobs::MAX_ATTEMPTS {
        worker.tick().await;
        exec(
            &worker.db,
            "UPDATE notification_job SET available_at = NOW() WHERE status = 'pending'",
        )
        .await;
    }
    let accepted = fake
        .requests()
        .iter()
        .filter(|request| request.path.ends_with("/accepted"))
        .count();
    let rejected = fake
        .requests()
        .iter()
        .filter(|request| request.path.ends_with("/rejected"))
        .count();
    assert_eq!(accepted, 1);
    assert!(rejected > 1);
    assert_eq!(
        jobs_of(&worker.db)
            .await
            .iter()
            .filter(|job| job.0 == "email")
            .count(),
        0
    );
}

/// `delivered` for a mail server that never answers the send.
const SILENT: &str = "silent";

/// Gives `worker` a mailer whose server answers `reply` for the recipient.
async fn answer_mail(
    worker: &mut Worker,
    delivered: &'static str,
    reply: &'static str,
) -> solace_server::integrations::stalwart::fake::FakeStalwart {
    use solace_server::integrations::stalwart::fake::{FakeStalwart, Reply};
    let fake = FakeStalwart::start(move |request| {
        if request.path == "/jmap/session" {
            return Reply::json(json!({"primaryAccounts": {"urn:ietf:params:jmap:mail": "acc"}}));
        }
        if request.first_method() == "Mailbox/get" {
            return Reply::json(json!({"methodResponses": [
                ["Mailbox/get", {"list": [{"id": "d", "role": "drafts"}]}, "m"],
                ["Identity/get", {"list": [{"id": "i", "email": "noreply@solace.test"}]}, "i"],
            ]}));
        }
        assert_ne!(delivered, SILENT, "a panic drops the connection");
        Reply::json(json!({"methodResponses": [
            ["Email/set", {"created": {"draft1": {"id": "e1"}}}, "c1"],
            ["EmailSubmission/set", {"created": {"s1": {"id": "sub1", "undoStatus": "final"}}}, "c2"],
            ["Email/set", {"destroyed": ["e1"]}, "c2"],
            ["EmailSubmission/get", {"list": [{"id": "sub1", "deliveryStatus": {"ann@solace.test": {"delivered": delivered, "smtpReply": reply}}}]}, "c3"],
        ]}))
    })
    .await;
    worker.mailer = Some(Mailer {
        config: MailerConfig {
            base_url: fake.base_url.clone(),
            username: "noreply@solace.test".into(),
            password: "solace-test-noreply".into(),
            from: "noreply@solace.test".into(),
            from_name: "Solace".into(),
        },
        gate: fake.gate.clone(),
    });
    fake
}

/// One tick with a due reminder email whose recipient Stalwart refuses with `reply`: the job's status and attempts.
async fn refused_reminder_email(reply: &'static str) -> (String, i32) {
    let (_scratch, mut worker) = offline_worker().await;
    due_reminder(&worker.db).await;
    let _fake = answer_mail(&mut worker, "no", reply).await;
    worker.tick().await;
    sqlx::query_as("SELECT status, attempts FROM notification_job")
        .fetch_one(&worker.db)
        .await
        .unwrap()
}

#[tokio::test]
async fn a_reminder_email_is_retried_only_while_its_recipient_may_be_accepted() {
    let gone = refused_reminder_email("550 5.1.1 Mailbox does not exist.").await;
    assert_eq!(gone, ("skipped".into(), 1));
    let limited = refused_reminder_email("452 4.4.5 Rate limit exceeded, try again later.").await;
    assert_eq!(limited, ("pending".into(), 1));
}

/// The status of the due reminder's email job after its eighth attempt, once `event` changed its event.
async fn status_after_eight_attempts(
    event: &'static str,
    delivered: &'static str,
    reply: &'static str,
) -> String {
    let (_scratch, mut worker) = offline_worker().await;
    due_reminder(&worker.db).await;
    exec(&worker.db, event).await;
    schedule::claim_due(&worker.db, utc_now()).await.unwrap();
    exec(&worker.db, "UPDATE notification_job SET attempts = 7").await;
    let _fake = answer_mail(&mut worker, delivered, reply).await;
    worker.tick().await;
    sqlx::query_scalar("SELECT status FROM notification_job")
        .fetch_one(&worker.db)
        .await
        .unwrap()
}

#[tokio::test]
async fn after_eight_attempts_only_a_mail_that_was_not_sent_is_retried_until_the_start() {
    const LIMITED: &str = "452 4.4.5 Rate limit exceeded, try again later.";
    let upcoming = "SELECT 1";
    // Made ten minutes ago for an event that started since, so its one-day lead had already passed.
    let under_way = "WITH started AS (UPDATE calendar_event SET start = timezone('UTC', NOW()) - interval '5 minutes')
         UPDATE event_notification SET minutes_before = 1440";
    for (event, delivered, status) in [
        (upcoming, "no", "pending"),
        (upcoming, SILENT, "skipped"),
        (under_way, "no", "skipped"),
    ] {
        assert_eq!(
            status_after_eight_attempts(event, delivered, LIMITED).await,
            status,
            "{event} {delivered}"
        );
    }
}

/// What one tick mails for the due reminder once `event` changed its event.
async fn mailed_after(event: &'static str) -> String {
    let (_scratch, mut worker) = offline_worker().await;
    due_reminder(&worker.db).await;
    exec(&worker.db, event).await;
    let fake = answer_mail(&mut worker, "queued", "250 2.1.5 Queued").await;
    worker.tick().await;
    fake.requests()
        .iter()
        .map(|request| request.body.clone())
        .collect()
}

#[tokio::test]
async fn reminder_mail_says_how_long_is_left_and_stops_when_the_event_is_over() {
    let soon = mailed_after(
        "UPDATE calendar_event SET start = timezone('UTC', NOW()) + interval '9 minutes'",
    )
    .await;
    assert!(soon.contains("Your event starts in 9 minutes"), "{soon}");
    let under_way = mailed_after(
        "UPDATE calendar_event SET start = timezone('UTC', NOW()) - interval '20 minutes'",
    )
    .await;
    assert!(under_way.contains("Your event has started"), "{under_way}");
    let over = mailed_after(
        r#"UPDATE calendar_event SET start = timezone('UTC', NOW()) - interval '2 hours', "end" = timezone('UTC', NOW()) - interval '1 hour'"#,
    )
    .await;
    assert_eq!(over, "");
}

/// `n1` as (is_sent, whether it is due exactly a week after this minute), and how many jobs there are, once one tick mailed what is due.
async fn series_after(change: &'static str) -> (String, bool, bool, usize) {
    let (_scratch, mut worker) = offline_worker().await;
    due_reminder(&worker.db).await;
    // The third occurrence starts in 15 minutes.
    exec(
        &worker.db,
        r#"UPDATE calendar_event SET recurrence = '{"frequency":"weekly","interval":1}',
           start = date_trunc('minute', timezone('UTC', NOW())) + interval '15 minutes' - interval '14 days',
           "end" = date_trunc('minute', timezone('UTC', NOW())) + interval '75 minutes' - interval '14 days'"#,
    )
    .await;
    exec(
        &worker.db,
        "UPDATE event_notification SET notification_time = date_trunc('minute', timezone('UTC', NOW()))",
    )
    .await;
    exec(&worker.db, change).await;
    let fake = answer_mail(&mut worker, "queued", "250 2.1.5 Queued").await;
    worker.tick().await;
    let mails = fake
        .requests()
        .iter()
        .map(|request| request.body.clone())
        .collect();
    let (sent, moved_on) = sqlx::query_as(
        "SELECT en.is_sent, en.notification_time = ce.start + interval '21 days' - interval '15 minutes'
         FROM event_notification en JOIN calendar_event ce ON ce.id = en.event_id",
    )
    .fetch_one(&worker.db)
    .await
    .unwrap();
    (mails, sent, moved_on, jobs_of(&worker.db).await.len())
}

#[tokio::test]
async fn a_series_reminds_of_each_occurrence_until_it_ends() {
    let (mail, sent, moved_on, jobs) = series_after("SELECT 1").await;
    assert!(mail.contains("Your event starts in 1"), "{mail}");
    assert_eq!((sent, moved_on, jobs), (false, true, 1));

    let (mail, sent, moved_on, jobs) = series_after(
        "INSERT INTO recurrence_exception (id, parent_event_id, exception_date, type, updated_at)
         SELECT 'x1', id, start + interval '14 days', 'deleted', NOW() FROM calendar_event",
    )
    .await;
    assert_eq!(mail, "", "today's occurrence was deleted");
    assert_eq!((sent, moved_on, jobs), (false, true, 0));

    let (mail, sent, moved_on, jobs) = series_after(
        r#"UPDATE calendar_event SET recurrence = '{"frequency":"weekly","interval":1,"count":3}'"#,
    )
    .await;
    assert!(mail.contains("Your event starts in 1"), "{mail}");
    assert_eq!(
        (sent, moved_on, jobs),
        (true, false, 1),
        "that was the last"
    );
}

/// The push one tick sends for the due reminder, its lead sealed, once `event` changed its event.
async fn pushed_after(event: &'static str) -> Value {
    use solace_server::integrations::stalwart::fake::Reply;
    let (_scratch, mut worker) = offline_worker().await;
    due_reminder(&worker.db).await;
    exec(
        &worker.db,
        "UPDATE event_notification SET encrypted_lead = 'sealed'",
    )
    .await;
    exec(&worker.db, event).await;
    exec(&worker.db, "INSERT INTO push_device (id, user_id, platform, bundle_id, environment, token, token_hash, updated_at) VALUES ('d1','u1','ios','onl.solace.calendar','production','tok','h1',NOW())").await;
    let (fake, apns) = crate::apns::tests::apns_answering(|_| Reply::status(200)).await;
    worker.apns = Some(apns);
    worker.tick().await;
    fake.requests()[0].json()
}

#[tokio::test]
async fn a_push_counts_back_from_the_start_and_names_no_midnight() {
    let overdue = pushed_after(
        "UPDATE calendar_event SET start = to_timestamp(floor(extract(epoch FROM NOW())) + 540) AT TIME ZONE 'UTC'",
    )
    .await;
    assert_eq!(overdue["encl"], "sealed");
    let start = overdue["due"].as_i64().unwrap() + 15 * 60;
    let away = start - Timestamp::now().as_second();
    assert!((480..=540).contains(&away), "{away} s until the start");
    let all_day = pushed_after("UPDATE calendar_event SET all_day = TRUE").await;
    assert_eq!(all_day.get("encl"), None);
    assert_eq!(
        all_day["aps"]["alert"]["body"],
        "You have an upcoming event"
    );
}

#[tokio::test]
async fn a_device_apple_refuses_for_good_is_removed_and_the_email_goes_out_at_once() {
    use solace_server::integrations::stalwart::fake::Reply;
    for reason in ["BadDeviceToken", "DeviceTokenNotForTopic"] {
        let (_scratch, mut worker) = offline_worker().await;
        due_reminder(&worker.db).await;
        exec(&worker.db, "INSERT INTO push_device (id, user_id, platform, bundle_id, environment, token, token_hash, updated_at) VALUES ('d1','u1','ios','onl.solace.calendar','production','tok','h1',NOW())").await;
        exec(&worker.db, "INSERT INTO mail_directory_entry (id,user_id,email,local_part,domain,stalwart_account_id,stalwart_domain_id,public_key_armored,public_key_fingerprint,updated_at) VALUES ('m1','u1','ann@solace.test','ann','solace.test','a','d','k','f',NOW())").await;
        let (_fake, apns) = crate::apns::tests::apns_answering(move |_| {
            Reply::status_json(400, json!({"reason": reason}))
        })
        .await;
        worker.apns = Some(apns);
        let mail = answer_mail(&mut worker, "queued", "250 2.1.5 Queued").await;
        worker.tick().await;
        let devices: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM push_device")
            .fetch_one(&worker.db)
            .await
            .unwrap();
        assert_eq!(devices, 0, "{reason}");
        assert!(!mail.requests().is_empty(), "{reason}");
        let mut statuses: Vec<_> = jobs_of(&worker.db)
            .await
            .into_iter()
            .map(|job| (job.0, job.1))
            .collect();
        statuses.sort();
        assert_eq!(
            statuses,
            [
                ("email".into(), "sent".into()),
                ("push".into(), "skipped".into())
            ],
            "{reason}"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancellation_spends_no_attempts_on_work_not_started() {
    use solace_server::integrations::stalwart::fake::Reply;
    let (_scratch, mut worker) = offline_worker().await;
    due_reminder(&worker.db).await;
    exec(
        &worker.db,
        "UPDATE event_notification SET is_enabled = FALSE",
    )
    .await;
    exec(&worker.db, "INSERT INTO push_device (id,user_id,platform,bundle_id,environment,token,token_hash,updated_at) VALUES ('d1','u1','ios','onl.solace.mail','production','slow','h1',NOW())").await;
    exec(&worker.db, r#"INSERT INTO notification_job (id,user_id,kind,channel,payload,updated_at) VALUES ('first','u1','new_mail','push','{"kind":"new_mail","emailId":"m1"}',NOW()), ('tail','u1','new_mail','push','{"kind":"new_mail","emailId":"m2"}',NOW())"#).await;
    let started = std::sync::Arc::new(tokio::sync::Notify::new());
    let arrived = started.clone();
    let (release, held) = std::sync::mpsc::channel();
    let held = std::sync::Mutex::new(held);
    let (fake, apns) = crate::apns::tests::apns_answering(move |_| {
        arrived.notify_one();
        held.lock()
            .unwrap()
            .recv_timeout(Duration::from_secs(5))
            .unwrap();
        Reply::status(200)
    })
    .await;
    worker.apns = Some(apns);
    {
        let processing = worker.process();
        tokio::pin!(processing);
        tokio::time::timeout(Duration::from_secs(5), async {
            tokio::select! {
                _ = started.notified() => {},
                result = &mut processing => panic!("Processing ended before cancellation: {result:?}"),
            }
        }).await.unwrap();
    }
    release.send(()).unwrap();
    let attempts: Vec<i32> =
        sqlx::query_scalar("SELECT attempts FROM notification_job ORDER BY attempts")
            .fetch_all(&worker.db)
            .await
            .unwrap();
    assert_eq!(attempts, [0, 1]);
    assert!(fake.requests().len() <= 1);
}

#[tokio::test]
async fn a_removed_or_replaced_schedule_cancels_retries_and_fallback() {
    let (_scratch, worker) = offline_worker().await;
    due_reminder(&worker.db).await;
    schedule::claim_due(&worker.db, utc_now()).await.unwrap();
    let job = jobs::claim_pending(&worker.db, 1).await.unwrap().remove(0);
    assert_eq!(
        jobs::reminder_upcoming(&worker.db, &job).await.unwrap(),
        Some(true)
    );
    exec(
        &worker.db,
        "UPDATE event_notification SET notification_time = notification_time + interval '1 minute'",
    )
    .await;
    assert_eq!(
        jobs::reminder_upcoming(&worker.db, &job).await.unwrap(),
        None
    );
    assert!(matches!(
        worker.dispatch(&job).await,
        Err(Undelivered::Skipped)
    ));
    exec(&worker.db, "DELETE FROM event_notification").await;
    assert_eq!(
        jobs::reminder_upcoming(&worker.db, &job).await.unwrap(),
        None
    );
    assert_eq!(jobs_of(&worker.db).await.len(), 1);
}

#[tokio::test]
async fn a_skipped_push_that_stood_in_for_the_email_queues_it() {
    let (_scratch, worker) = offline_worker().await;
    due_reminder(&worker.db).await;
    exec(
        &worker.db,
        "INSERT INTO push_device (id, user_id, platform, bundle_id, environment, token, token_hash, updated_at)
         VALUES ('d1', 'u1', 'ios', 'onl.solace.calendar', 'production', 'tok', 'hash', NOW())",
    )
    .await;
    exec(
        &worker.db,
        "INSERT INTO mail_directory_entry (id, user_id, email, local_part, domain, stalwart_account_id, stalwart_domain_id, public_key_armored, public_key_fingerprint, updated_at)
         VALUES ('m1', 'u1', 'Ann@solace.test', 'ann', 'solace.test', 'a', 'd', 'k', 'f', NOW())",
    )
    .await;
    worker.tick().await;
    let jobs = jobs_of(&worker.db).await;
    let push = jobs.iter().find(|job| job.0 == "push").unwrap();
    assert_eq!(push.1, "skipped");
    let payload: Value = serde_json::from_str(&push.2).unwrap();
    assert_eq!(payload["emailFallback"], json!(true));
    let email = jobs.iter().find(|job| job.0 == "email").unwrap();
    assert!(!email.2.contains("emailFallback"));
    worker.tick().await;
    let statuses: Vec<String> = jobs_of(&worker.db)
        .await
        .into_iter()
        .map(|job| job.1)
        .collect();
    assert_eq!(statuses, ["skipped", "skipped"]);
}

#[tokio::test]
async fn claims_lease_valid_jobs_and_skip_invalid_payloads() {
    let (_scratch, worker) = offline_worker().await;
    exec(&worker.db, r#"INSERT INTO "user" (id, name, email, updated_at) VALUES ('u1', 'Ann', 'ann@solace.test', NOW())"#).await;
    exec(
        &worker.db,
        r#"INSERT INTO notification_job (id, user_id, kind, channel, payload, updated_at) VALUES
           ('ok', 'u1', 'new_mail', 'push', '{"kind":"new_mail","emailId":"m1"}', NOW()),
           ('bad', 'u1', 'new_mail', 'push', '{"kind":"new_mail","preview":"secret"}', NOW())"#,
    )
    .await;
    let claimed = jobs::claim_pending(&worker.db, 50).await.unwrap();
    assert_eq!(claimed.len(), 1);
    assert_eq!((claimed[0].id.as_str(), claimed[0].attempts), ("ok", 1));
    let rows: Vec<(String, String, Option<String>, bool)> = sqlx::query_as(
        "SELECT id, status, last_error, available_at > timezone('UTC', NOW()) FROM notification_job ORDER BY id",
    )
    .fetch_all(&worker.db)
    .await
    .unwrap();
    assert_eq!(
        rows,
        [
            (
                "bad".into(),
                "skipped".into(),
                Some("invalid payload".into()),
                true
            ),
            ("ok".into(), "pending".into(), None, true),
        ]
    );
}

#[tokio::test]
async fn jobs_past_the_attempt_limit_are_skipped() {
    let (_scratch, worker) = offline_worker().await;
    exec(&worker.db, r#"INSERT INTO "user" (id, name, email, updated_at) VALUES ('u1', 'Ann', 'ann@solace.test', NOW())"#).await;
    exec(
        &worker.db,
        r#"INSERT INTO notification_job (id, user_id, kind, channel, payload, attempts, updated_at)
           VALUES ('j1', 'u1', 'new_mail', 'push', '{"kind":"new_mail"}', 7, NOW())"#,
    )
    .await;
    worker.tick().await;
    let (status, attempts): (String, i32) =
        sqlx::query_as("SELECT status, attempts FROM notification_job WHERE id = 'j1'")
            .fetch_one(&worker.db)
            .await
            .unwrap();
    assert_eq!((status.as_str(), attempts), ("skipped", 8));
}

#[tokio::test]
async fn health_and_status_report_the_worker() {
    let (_scratch, worker) = offline_worker().await;
    let (code, Json(health)) = worker.health();
    assert_eq!(code, StatusCode::OK);
    assert_eq!(
        (
            &health["status"],
            &health["service"],
            &health["push"],
            &health["email"]
        ),
        (
            &json!("healthy"),
            &json!("notifications"),
            &json!(false),
            &json!(false)
        )
    );
    worker.record_error("boom");
    let Json(status) = worker.status_report().await;
    assert_eq!(status["isRunning"], json!(true));
    assert_eq!(status["pendingNotifications"], json!(0));
    assert_eq!(status["errors"][0]["error"], json!("boom"));
    assert_eq!(status.get("lastProcessedAt"), None);
    worker.stop();
    assert_eq!(worker.health().0, StatusCode::SERVICE_UNAVAILABLE);
}

#[tokio::test]
async fn status_keeps_the_newest_fifty_errors() {
    let (_scratch, worker) = offline_worker().await;
    for index in 0..60 {
        worker.record_error(&index.to_string());
    }
    let Json(status) = worker.status_report().await;
    let errors = status["errors"].as_array().unwrap();
    assert_eq!(errors.len(), KEPT_ERRORS);
    assert_eq!(errors[0]["error"], json!("10"));
}
