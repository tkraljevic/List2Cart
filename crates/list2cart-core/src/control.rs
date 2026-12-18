//! Control records that are the same in every application on the network:
//! authority, membership and revocation. An application adds its own kinds
//! through `App`.
//!
//! This module does not know how records are written to disk or the wire.
//! List2Cart's `{"control_kind", "data"}` envelope is in `models.rs`.

use syncnet::trust::{Membership, Ovlast, Revocation};

#[derive(Debug, Clone)]
pub enum ControlRecord<A> {
    Ovlast(Ovlast),
    Membership(Membership),
    Revocation(Revocation),
    /// A control record only one application knows.
    App(A),
}
