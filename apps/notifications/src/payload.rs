pub use solace_server::notifications::payload::{Payload, parse};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn content_fields_are_rejected() {
        for raw in [
            r#"{"kind":"event_reminder","eventId":"e1","description":"x"}"#,
            r#"{"kind":"event_reminder","location":"x"}"#,
            r#"{"kind":"new_mail","preview":"x"}"#,
            r#"{"kind":"birthday"}"#,
            r#"{"kind":"event_reminder","minutesBefore":"5"}"#,
            "not json",
            "[]",
            "5",
        ] {
            assert_eq!(parse(raw), None, "{raw}");
        }
    }

    #[test]
    fn a_null_payload_reads_as_empty() {
        assert_eq!(parse("null"), Some(Payload::default()));
    }

    #[test]
    fn metadata_and_mail_refs_are_allowed() {
        assert_eq!(
            parse(r#"{"kind":"event_reminder","eventId":" e1 ","minutesBefore":15}"#),
            Some(Payload {
                kind: "event_reminder".into(),
                event_id: "e1".into(),
                minutes_before: Some(15),
                ..Payload::default()
            })
        );
        let mail = parse(r#"{"kind":"new_mail","emailId":"m1","accountId":"a1","inboundCount":3}"#)
            .unwrap();
        assert_eq!(
            (
                mail.email_id.as_str(),
                mail.account_id.as_str(),
                mail.inbound_count
            ),
            ("m1", "a1", Some(3))
        );
    }

    #[test]
    fn plaintext_keys_are_refused() {
        for key in ["subject", "title", "fromName"] {
            let raw = format!(r#"{{"kind":"new_mail","emailId":"m1","{key}":"Secret"}}"#);
            assert_eq!(parse(&raw), None, "{key}");
        }
    }

    #[test]
    fn refs_must_match_the_kind() {
        assert_eq!(parse(r#"{"kind":"event_reminder","emailId":"m1"}"#), None);
        assert_eq!(parse(r#"{"kind":"event_reminder","accountId":"a1"}"#), None);
        assert_eq!(parse(r#"{"kind":"new_mail","eventId":"e1"}"#), None);
        assert_eq!(parse(r#"{"kind":"new_mail","emailFallback":true}"#), None);
        assert!(
            parse(r#"{"kind":"event_reminder","eventId":"e1","emailFallback":true}"#)
                .unwrap()
                .email_fallback
        );
    }

    #[test]
    fn opaque_ids_are_bounded() {
        let long = "x".repeat(129);
        assert_eq!(parse(&format!(r#"{{"eventId":"{long}"}}"#)), None);
        assert!(parse(&format!(r#"{{"eventId":"{}"}}"#, &long[1..])).is_some());
    }
}
