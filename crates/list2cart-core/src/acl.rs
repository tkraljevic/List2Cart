//! List2Cart's part of the trust checks: member roles, list grants and the old
//! `legacy_key` revocation scope. The general checks are in `control_acl.rs`;
//! the functions here bind them to List2Cart's control kinds.
use crate::control::ControlRecord;
use crate::control_acl::{self as general, ControlKinds};
use crate::models::AppControl;
use rusqlite::Connection;
use syncnet::trust::{Ovlast, Revocation};

pub(crate) use crate::control_acl::{ControlIdentity, atomic};

/// List2Cart's control kinds, as the general checks see them.
pub(crate) struct List2Cart;

impl ControlKinds for List2Cart {
    type App = AppControl;
    const KIND_PATH: &'static str = "$.control_kind";
    const SUBJECT_PATH: &'static str = "$.data.deviceKey";
    const ADMITTER_PATH: &'static str = "$.data.admitter.deviceKey";
    const BOUND_KINDS: &'static [&'static str] = &["member_role"];
    const IMMUTABLE_KINDS: &'static [&'static str] = &["list_grant"];
    const RECORD_SCOPES: &'static [&'static str] = &["list_grant"];
    /// Revocations stored before scopes were read as written. The scope
    /// migration gives this scope to every revocation it cannot read.
    const KEY_SCOPES: &'static [&'static str] = &["legacy_key"];

    fn decode(raw: &str) -> Result<ControlRecord<AppControl>, String> {
        serde_json::from_str::<crate::models::ControlPayload>(raw).map_err(|e| e.to_string())
    }

    fn bound_identity(record: &AppControl) -> Option<(i64, &str)> {
        match record {
            AppControl::MemberRole(r) => Some((r.issued_at, r.principal_id.as_str())),
            AppControl::ListGrant(_) => None,
        }
    }
}

pub(crate) fn revocation_scope(revocation: &Revocation) -> Option<&'static str> {
    general::revocation_scope::<List2Cart>(revocation)
}

pub(crate) fn historical_membership(
    conn: &Connection,
    network: &ed25519_dalek::VerifyingKey,
    key: &str,
    at: i64,
) -> Result<Option<syncnet::trust::Membership>, String> {
    general::historical_membership::<List2Cart>(conn, network, key, at)
}

pub(crate) fn historical_member_role(
    conn: &Connection,
    network: &ed25519_dalek::VerifyingKey,
    key: &str,
    at: i64,
) -> Result<Option<crate::acl_types::MemberRoleRecord>, String> {
    let mut newest: Option<crate::acl_types::MemberRoleRecord> = None;
    let mut seen_issued = std::collections::BTreeMap::<i64, Vec<u8>>::new();
    let mut seen_principal: Option<String> = None;
    for raw in general::control_history::<List2Cart>(conn, "member_role", key)? {
        let ControlRecord::App(AppControl::MemberRole(role_rec)) =
            List2Cart::decode(&raw).map_err(|e| format!("Neispravan povijesni dokaz: {e}"))?
        else {
            continue;
        };
        if role_rec.device_key != key {
            continue;
        }
        let signed = role_rec.signed_bytes();
        if let Some(prev) = seen_issued.get(&role_rec.issued_at) {
            if *prev != signed {
                return Err("Dvosmislena povijesna uloga članstva".into());
            }
        } else {
            seen_issued.insert(role_rec.issued_at, signed);
        }
        if let Some(ref principal) = seen_principal {
            if *principal != role_rec.principal_id {
                return Err("Povijesno članstvo ne smije promijeniti principal".into());
            }
        } else {
            seen_principal = Some(role_rec.principal_id.clone());
        }
        if role_rec.issued_at <= at
            && newest
                .as_ref()
                .is_none_or(|old| role_rec.issued_at > old.issued_at)
        {
            newest = Some(role_rec);
        }
    }
    let Some(role_rec) = newest else {
        return Ok(None);
    };
    let public = syncnet::identity::parse_public_key(key).map_err(|e| e.to_string())?;
    if role_rec.verify(network, &public, at).is_err()
        || check_delegation_at(
            conn,
            network,
            role_rec.admitter.as_ref(),
            role_rec.issued_at,
        )
        .is_err()
        || revoked(conn, "membership", key, &role_rec.device_id)?
    {
        return Ok(None);
    }
    Ok(Some(role_rec))
}

pub(crate) fn historical_admin(
    conn: &Connection,
    network: &ed25519_dalek::VerifyingKey,
    key: &str,
    at: i64,
) -> Result<bool, String> {
    general::historical_admin::<List2Cart>(conn, network, key, at)
}

pub(crate) fn may_store(conn: &Connection, value: ControlIdentity<'_>) -> Result<bool, String> {
    general::may_store::<List2Cart>(conn, value)
}

pub(crate) fn revoked(
    conn: &Connection,
    kind: &str,
    subject: &str,
    id: &str,
) -> Result<bool, String> {
    general::revoked::<List2Cart>(conn, kind, subject, id)
}

pub(crate) fn check_delegation_at(
    conn: &Connection,
    network: &ed25519_dalek::VerifyingKey,
    admitter: Option<&Ovlast>,
    issued: i64,
) -> Result<(), String> {
    general::check_delegation_at::<List2Cart>(conn, network, admitter, issued)
}

pub(crate) fn apply_revocation_flags(conn: &Connection, reset: bool) -> Result<(), String> {
    general::apply_revocation_flags::<List2Cart>(conn, reset)
}
