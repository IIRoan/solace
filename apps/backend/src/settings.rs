//! `/api/settings`: per-user calendar preferences, created with defaults on first read.

pub(crate) mod queries;
pub mod routes;
pub mod service;

pub use routes::routes;
