# notifications

Rust worker (`solace-notifications`, Zeabur OSS, always-on): claims due reminders and `notification_job` rows every 5s, sends noreply mail over Stalwart JMAP (the API crate's mailer) and APNs push, and serves `/health` and `/status`.

Production JMAP reaches the private Stalwart gate through the worker pod's local HAProxy sidecar on port 8081. The compatibility hostname `stalwart-gate.railway.internal` resolves locally inside the pod. See the [production mail paths](../stalwart/README.md#request-paths). `STALWART_GATE_KEY` references the API's gate key; the worker passes it through the shared origin-restricted `StalwartGate`.

```sh
cargo run -p solace-notifications                          # local run; reads ../backend/.env if no .env is set
cargo run -p solace-notifications -- --test --test-push --test-to you@example.com  # one test email and push
cargo test -p solace-notifications                         # needs `cargo xtask test-env up`
```

`run`, the production command, exits when the Stalwart mailer or APNs settings are missing or unreadable, because their jobs would be skipped for good. Without a command the worker starts and says what is off.

## Push and reminder mail content

The worker never sees reminder titles or mail sender/subject. `notification_job.payload` holds opaque refs only (`kind`, `eventId`, `minutesBefore`, `scheduleId`, `dueAt`, `emailFallback`, `inboundCount`, `emailId`, `accountId`); a payload with any other key is refused.

- Reminder email: generic ("You have an event at 3:04 PM. Open Solace to view the details."), no title/location/description/calendar names. It says how long is left when it is sent, in the account's time format, and names an all-day event's own date.
- Repeating events: claiming a reminder moves its row on to the next occurrence, past deleted and separately edited dates, and marks it sent once the series is over.
- Late reminders: one is dropped once its event is over (a shorter event counts as 15 minutes) and retried until the event starts. After 8 attempts, a mail whose send went unanswered is not sent again, because it may have gone out. A push with `emailFallback` stops after 8 attempts, so the email still arrives.
- A device APNs refuses for good (`Unregistered`, `DeviceTokenNotForTopic`, or `BadDeviceToken` from both environments) is deleted and does not hold up the job.
- No duplicate reminders: email is skipped when the reminder push goes out and the account email is the user's own Solace mailbox; that push carries `emailFallback`, so if it ends skipped (e.g. the device was unregistered) the email is queued instead. Reminder mail is sent from noreply with a `solace-reminder.…@<noreply domain>` Message-ID so the Stalwart webhook doesn't also send a `new_mail` push for it; both must match, since either header alone is forgeable (`REMINDER_MESSAGE_ID_PREFIX` in `apps/backend/src/mail/webhook.rs`, which the worker imports).
- APNs payloads are generic with `mutable-content: 1`; the iOS Notification Service Extension replaces the alert on-device. The tap body carries both the JMAP account and message IDs so a tap after an account switch opens only the inbox.

```jsonc
// event_reminder: generic alert; the extension opens enc and encl and adds the sealed lead to due (the start minus the lead); an all-day event sends neither
{ "aps": { "alert": { "title": "Event reminder", "body": "You have an upcoming event" }, "sound": "default", "mutable-content": 1, "thread-id": "event:<id>" },
  "type": "event_reminder", "eventId": "<id>", "enc": "v1.<iv>.<ciphertext>", "encl": "v1.<iv>.<sealedLead>", "due": 1797062400, "body": { "t": "event", "eid": "<id>" } }
// new_mail: the extension POSTs notificationJobId to /api/push/mail-preview with its scoped credential
{ "aps": { "alert": { "title": "New mail", "body": "You have a new message" }, "sound": "default", "mutable-content": 1, "thread-id": "mail:<emailId>" },
  "type": "new_mail", "notificationJobId": "<opaqueJobId>", "emailId": "<emailId>", "accountId": "<jmapAccountId>", "body": { "t": "mail", "mid": "<emailId>", "accountId": "<jmapAccountId>" } }
```

New-mail preview credentials are bound to a live session and enabled Mail push registration. APNs expiration and preview lookup both use the job creation time plus 24 hours, including retries. The extension never holds an app session cookie or chooses arbitrary mailbox/message IDs. Deploy the additive API and worker before runtime `1.0.8` native clients; older binaries keep generic/tap-compatible payloads.

`encrypted_display_title` is read via `to_jsonb(...)`, so this worker can be deployed before the backend migration that adds the column.

## Retention cleanup

Hourly (`:17`), the worker deletes ephemeral rows in batches of 500 (`DELETE ... WHERE id IN (SELECT ... LIMIT n FOR UPDATE SKIP LOCKED)`, at most 200 batches per rule per run). Windows are the rules in `src/retention.rs`; logs contain counts only.

| Table                                        | Deleted when                                                     |
| -------------------------------------------- | ---------------------------------------------------------------- |
| `session`, `verification`                    | `expires_at` older than 1 day                                    |
| `invite`                                     | pending past `expires_at` + 30d; revoked/abandoned claim after 30d; accepted invites are kept (inviter's history) |
| `notification_job`                           | `sent` after 7d; any other non-pending status after 30d (pending/leased never touched) |
| `notification_log`                           | `created_at` older than 30 days                                  |
| `list_share_invite`                          | past `expires_at` (shared-list invite links last 7 days)         |
| `push_device`                                | `last_seen_at` older than 180 days (app re-registers on launch)  |
| `event_trash`                                | `trashed_at` older than 30 days (deleted events' restore window) |
| `calendar_sync_log`                          | `started_at` older than 7 days                                   |

Account deletion is handled by the API (`apps/backend/src/account/`).

Reminder payloads use the API's shared typed parser, include the schedule id and due instant, and are rechecked before delivery or fallback. Replacing reminders cancels their pending jobs. Per-device acceptance receipts prevent retrying accepted pushes and suppress fallback after any success; receipts cascade with jobs (7 days after success, 30 days after skip). Delivery logs cascade with their account and are written only for surviving jobs.

For development databases, apply the new lifecycle migration and use the matching API and clients together. Pending reminder jobs from an earlier worker lack a schedule id and are skipped; re-save those reminders in Calendar to schedule them again. Existing encrypted account, Lists and feed data need no reset.
