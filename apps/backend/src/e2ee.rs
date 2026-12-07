//! `/api/e2ee`: client-owned wrapping keys and the password envelope, stored as sent, plus raw records for re-encryption.

pub mod migration;
mod queries;
pub mod recovery;
pub mod retained;
pub mod routes;
pub mod service;
pub mod upgrades;

pub use routes::routes;
