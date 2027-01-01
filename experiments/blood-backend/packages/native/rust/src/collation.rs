//! ICU's root collation, as `localeCompare(…, { sensitivity: "base" })` orders names.

use std::sync::LazyLock;

use icu_collator::options::{CollatorOptions, Strength};
use icu_collator::{Collator, CollatorBorrowed};

use crate::Outcome;

static BASE: LazyLock<Option<CollatorBorrowed<'static>>> = LazyLock::new(|| {
    let mut options = CollatorOptions::default();
    options.strength = Some(Strength::Primary);
    Collator::try_new(Default::default(), options).ok()
});

/// The UTF-8 text's primary sort key: keys compare bytewise like the texts do.
pub fn key(input: &[u8]) -> Outcome {
    let collator = BASE.as_ref().ok_or("no collation data")?;
    let mut key = Vec::new();
    let Ok(()) = collator.write_sort_key_utf8_to(input, &mut key);
    Ok(key)
}
