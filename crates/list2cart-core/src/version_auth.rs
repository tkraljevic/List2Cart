//! The author's signature over a version, in either of the two shapes List2Cart reads.
//!
//! The old shape is List2Cart's own (`<protocol>-ver-v1|[...]`, see
//! [`SignedVersionEnvelope`]). List2Cart still writes only this shape, byte for byte as
//! before, and every version already in a ledger keeps it: nothing is signed again.
//!
//! The shared shape is the one goCOP and syncnet use (`<protocol>-verzija-v1|{...}`, see
//! [`syncnet::wire::version_signature`]). List2Cart takes it in, stores it, relays it and
//! checks it, but does not write it yet. Such a version is stored and sent with its
//! signature written as [`SHARED_SIGNATURE_TAG`] followed by the base64 signature. A
//! signature without the tag is the old shape. The tag cannot be confused with an old
//! signature: `:` and `-` are not in the base64 alphabet, and Go's base64 reader skips only
//! `\r` and `\n`. Moving a signature from one shape to the other does not help a forger
//! either, since the two shapes sign under different domain tags.
//!
//! The shared shape does not cover everything the old one covers. List2Cart therefore
//! takes it only when the fields it leaves out are fixed by the fields it covers, so that
//! no relay can change them and every node stores the same row:
//! - The payload must already be in the shape it has on the wire, the shape whose digest
//!   is signed (`go_raw_json_vec`: compact, with `<`, `>`, `&`, U+2028 and U+2029
//!   escaped). The signature covers only that shape, so `{"a": 1}` and `{"a":1}`, or `<`
//!   and `\u003c`, carry the same signature. Taking only the wire shape leaves one text per
//!   signature: a relay that adds a space or writes `<` instead of `\u003c` is refused, and
//!   it cannot leave honest nodes with two different rows under one `version_id`.
//! - `created_at` must be the whole second of `created_at_unix` in UTC, written with `Z`
//!   (`2025-10-09T08:53:20Z`): no part of a second and no other offset.
//! - `grant_ref` must be empty outside a `list:` channel. In a `list:` channel the payload
//!   must be a JSON object whose field [`SHARED_LIST_GRANT_FIELD`] holds the very same
//!   grant, so the signature over the payload covers it.
//! - The signature after the tag must be canonical base64 of 64 bytes.
//!
//! These rules are List2Cart's, stricter than Go, and they fix how release 2 has to write
//! the shared shape: the payload in the wire shape, `created_at` from
//! [`format_utc`], the grant in the payload of a `list:` version.
//!
//! `author_pub_key`, `node_id`, `supersedes`, `schema_version` and `created_at_unix` are
//! covered by the signature itself; `validate_version_metadata` binds the key to `node_id`.

use crate::ledger::Version;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use ed25519_dalek::VerifyingKey;
use serde::Deserialize;
use syncnet::identity::parse_public_key_bytes;
use syncnet::trust::SignedVersionEnvelope;
use syncnet::trust::rfc3339_unix::format_utc;
use syncnet::wire::go_json::go_raw_json_vec;
use syncnet::wire::version_signature::{VersionData, verify_version_signature};

/// Marks a signature in the shared shape, in the `signature` field and column.
pub const SHARED_SIGNATURE_TAG: &str = "verzija-v1:";

/// The payload field that carries `grant_ref` of a shared-shape version in a `list:`
/// channel.
pub const SHARED_LIST_GRANT_FIELD: &str = "grant_ref";

/// Which rule a version's signature is checked by.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SignatureForm {
    /// `<protocol>-ver-v1|`: List2Cart's own shape, the one it writes.
    Old,
    /// `<protocol>-verzija-v1|`: the shape shared with goCOP and syncnet.
    Shared,
}

impl SignatureForm {
    pub fn of(signature: &str) -> Self {
        if signature.starts_with(SHARED_SIGNATURE_TAG) {
            Self::Shared
        } else {
            Self::Old
        }
    }
}

/// Checks only the signature under the author's key that stands with the version, by the
/// rule its form names, and returns that key. The shared shape is read as Go reads it.
pub(crate) fn verify_author_signature(protocol: &str, v: &Version) -> Result<VerifyingKey, String> {
    let Some(signature) = v.signature.strip_prefix(SHARED_SIGNATURE_TAG) else {
        return old_envelope(v)
            .verify_signature(protocol)
            .map_err(|e| e.to_string());
    };
    let data = VersionData {
        version_id: &v.version_id,
        entity: &v.entity,
        entity_id: &v.entity_id,
        node_id: &v.node_id,
        supersedes: &v.supersedes,
        archived: v.archived,
        channel: &v.channel,
        schema_version: i64::from(v.schema_version),
        created_at_unix: v.created_at_unix,
        payload: v.payload.as_bytes(),
    };
    verify_version_signature(protocol, &data, signature, &v.author_pub_key)
        .map_err(|e| e.to_string())?;
    let key = parse_public_key_bytes(&v.author_pub_key).map_err(|e| e.to_string())?;
    VerifyingKey::from_bytes(&key).map_err(|e| e.to_string())
}

/// The author's signature by the rule of its form, and for the shared shape the fields it
/// leaves out bound to the ones it covers (see the module docs). Returns the author's key.
pub(crate) fn verify_version_author(protocol: &str, v: &Version) -> Result<VerifyingKey, String> {
    let key = verify_author_signature(protocol, v)?;
    if SignatureForm::of(&v.signature) == SignatureForm::Shared {
        check_shared_binding(v)?;
    }
    Ok(key)
}

fn check_shared_binding(v: &Version) -> Result<(), String> {
    let signature = &v.signature[SHARED_SIGNATURE_TAG.len()..];
    match STANDARD.decode(signature) {
        Ok(raw) if raw.len() == 64 && STANDARD.encode(&raw) == signature => {}
        _ => return Err("potpis nije zapisan kanonski".into()),
    }
    if go_raw_json_vec(v.payload.as_bytes()).as_deref() != Some(v.payload.as_bytes()) {
        return Err("sadrzaj nije zapisan u obliku sa zice".into());
    }
    if v.created_at != format_utc(v.created_at_unix) {
        return Err("created_at nije cijela sekunda u UTC-u sa Z".into());
    }
    if v.channel.starts_with("list:") {
        #[derive(Deserialize)]
        struct ListGrant {
            grant_ref: String,
        }
        let in_payload = serde_json::from_str::<ListGrant>(&v.payload)
            .map_err(|_| format!("sadrzaj ne nosi {SHARED_LIST_GRANT_FIELD}"))?;
        if in_payload.grant_ref.is_empty() || in_payload.grant_ref != v.grant_ref {
            return Err(format!(
                "grant_ref se ne podudara s {SHARED_LIST_GRANT_FIELD} u sadrzaju"
            ));
        }
    } else if !v.grant_ref.is_empty() {
        return Err("grant_ref mora biti prazan izvan kanala popisa".into());
    }
    Ok(())
}

fn old_envelope(v: &Version) -> SignedVersionEnvelope {
    SignedVersionEnvelope {
        version_id: v.version_id.clone(),
        entity: v.entity.clone(),
        entity_id: v.entity_id.clone(),
        node_id: v.node_id.clone(),
        supersedes: v.supersedes.clone(),
        archived: v.archived,
        channel: v.channel.clone(),
        created_at: v.created_at.clone(),
        created_at_unix: v.created_at_unix,
        schema_version: v.schema_version,
        author_pub_key: v.author_pub_key.clone(),
        grant_ref: v.grant_ref.clone(),
        payload: v.payload.clone(),
        signature: v.signature.clone(),
    }
}
