//! Outbound systems: Stalwart, safe fetches of user URLs, the avatar bucket, and the ICS format.

#[cfg(any(test, feature = "test-support"))]
pub mod client_hello;
pub mod ics;
pub mod safe_fetch;
pub mod stalwart;
pub mod storage;
