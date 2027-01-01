//! One C function pair over every operation: `call` runs one and keeps its answer for this thread, `take` copies it out.

mod openpgp;
mod avatar;
mod collation;
mod mark;
mod passkey;
mod signing;

use critical_section as _;
use std::cell::RefCell;
use std::panic::{AssertUnwindSafe, catch_unwind};

use unicode_normalization::UnicodeNormalization;

/// Why an operation refused; the text names a reason, never the input.
pub type Outcome = Result<Vec<u8>, String>;

thread_local! {
    static ANSWER: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

fn operation(name: &str, input: &[u8]) -> Outcome {
    match name {
        "echo" => Ok(input.to_vec()),
        "collation.key" => collation::key(input),
        "avatar.variants" => avatar::variants(input),
        "mark.logo" => mark::logo(input),
        "mark.txt" => mark::txt(input),
        "picture.shrink" => avatar::shrink(input),
        "es256.sign" => signing::es256(input),
        // Blood's own lowercasing leaves a final sigma as it is in the middle of a word.
        "text.nfkc_lower" => Ok(String::from_utf8_lossy(input).nfkc().collect::<String>().to_lowercase().into_bytes()),
        "openpgp.describe" => openpgp::describe(input),
        "openpgp.usable" => openpgp::usable(input),
        "openpgp.certifies" => openpgp::certifies(input),
        "passkey.authenticate" => passkey::authenticate(input),
        "passkey.register" => passkey::register(input),
        _ => Err("unknown operation".into()),
    }
}

/// Runs `name` over `input`; the length of the answer, or `-1 - length` of the reason it refused.
///
/// # Safety
/// Both pointers must be readable for their lengths.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn solace_native_call(name: *const u8, name_len: usize, input: *const u8, input_len: usize) -> i64 {
    // SAFETY: Blood passes slices as a pointer and a length, and a null pointer only for an empty one.
    let (name, input) = unsafe { (bytes(name, name_len), bytes(input, input_len)) };
    let outcome = catch_unwind(AssertUnwindSafe(|| operation(std::str::from_utf8(name).unwrap_or_default(), input)))
        .unwrap_or_else(|_| Err("panicked".into()));
    let (answer, failed) = match outcome {
        Ok(answer) => (answer, false),
        Err(reason) => (reason.into_bytes(), true),
    };
    let length = i64::try_from(answer.len()).unwrap_or(i64::MAX - 1);
    ANSWER.with_borrow_mut(|slot| *slot = answer);
    if failed { -1 - length } else { length }
}

/// Copies this thread's last answer into `out` and drops it.
///
/// # Safety
/// `out` must be writable for `out_len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn solace_native_take(out: *mut u8, out_len: usize) {
    let answer = ANSWER.take();
    let count = answer.len().min(out_len);
    if count > 0 {
        // SAFETY: `count` fits both buffers, which cannot overlap.
        unsafe { std::ptr::copy_nonoverlapping(answer.as_ptr(), out, count) };
    }
}

unsafe fn bytes<'a>(data: *const u8, len: usize) -> &'a [u8] {
    if data.is_null() || len == 0 {
        return &[];
    }
    // SAFETY: the caller promises `len` readable bytes.
    unsafe { std::slice::from_raw_parts(data, len) }
}
