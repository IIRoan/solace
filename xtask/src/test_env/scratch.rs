pub(super) fn is_scratch(name: &str) -> bool {
    let hex = |s: &str, len| {
        s.len() == len
            && s.bytes()
                .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
    };
    name.strip_prefix("solace_test_run_")
        .is_some_and(|s| hex(s, 16))
        || name
            .strip_prefix("solace_test_unit_")
            .is_some_and(|s| hex(s, 32))
        || name.strip_prefix("solace_test_mem_").is_some_and(|s| {
            s.parse::<u32>()
                .is_ok_and(|pid| pid != 0 && pid.to_string() == s)
        })
}

#[cfg(test)]
mod tests {
    use super::is_scratch;

    #[test]
    fn only_generated_scratch_names_are_eligible() {
        for name in [
            "solace_test_run_0123456789abcdef",
            "solace_test_unit_0123456789abcdef0123456789abcdef",
            "solace_test_mem_559338",
        ] {
            assert!(is_scratch(name), "{name}");
        }
        for name in [
            "solace_test_dev",
            "solace_test_template",
            "solace_test_run_backup",
            "solace_test_run_0123456789abcdef_extra",
            "solace_test_unit_0123456789abcdef",
            "solace_test_mem_",
            "solace_test_mem_0",
            "solace_test_mem_1;DROP",
        ] {
            assert!(!is_scratch(name), "{name}");
        }
    }
}
