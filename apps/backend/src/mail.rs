//! Mail: accounts, provisioning and per-user tokens, the JMAP proxy, sync and realtime, and the signed Stalwart webhook with the opaque `new_mail` pushes it queues.

pub mod bridge;
pub mod maintenance;
pub mod masked;
pub mod proxy;
pub mod push;
pub(crate) mod queries;
pub mod realtime;
mod rotation;
pub mod routes;
pub mod sender_logo;
pub mod service;
pub mod sync;
pub mod trust;
pub mod webhook;

pub use routes::routes;
