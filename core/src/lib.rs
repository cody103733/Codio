//! Codio's shared core: logic written once and used by all four apps (Windows, Android TV, Android phone, iPhone).
//!
//! Today every app loads it as WebAssembly (see `ffi` and `js/codio-core.js`). The functions take and return JSON so
//! that a native binding (JNI on Android, a static library on iPhone) can be added later without changing them.

pub mod account;
pub mod autoplay;
pub mod calendar;
pub mod dailymix;
pub mod download;
pub mod encoder;
pub mod episode;
pub mod foryou;
pub mod health;
pub mod ffi;
pub mod language;
pub mod library;
pub mod menus;
pub mod logclean;
pub mod music;
pub mod musicweb;
pub mod newep;
pub mod player;
pub mod podcast;
pub mod quality;
pub mod rank;
pub mod rating;
pub mod search;
pub mod sleep;
pub mod sources;
pub mod still;
pub mod station;
pub mod stats;
pub mod titles;
pub mod topic;
pub mod tracks;
pub mod trailer;
pub mod tunes;
pub mod vault;
pub mod watch;
pub mod watched;
mod scan;
mod util;
#[cfg(test)]
mod oracle;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
