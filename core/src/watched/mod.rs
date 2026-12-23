//! Which episodes of a show were watched, in Stremio's own format ("anchorVideoId:anchorLength:base64 zlib bits"),
//! so marks made in Codio and in Stremio stay the same. Vendored from stremio-core (MIT).

mod bitfield8;
pub use bitfield8::BitField8;

mod error;
pub use error::*;

mod watched_bitfield;
pub use watched_bitfield::*;
