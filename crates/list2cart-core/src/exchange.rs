//! Transport-independent authenticated request -> delta/recovery selection.
use crate::apply::{
    ApplyReport, ExportRequest, ProtectedSyncPayload, allowed_channels_for_recipient,
    export_protected_bundle_for_recipient, import_protected_bundle,
};
use crate::ledger::{
    ExchangeSettings, HoleRecord, get_confirmed_frontier, list_holes, serialized_json_len,
};
use crate::recovery::{self, RecoveryContext, SnapshotProgress};
use base64::{Engine, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signature, Signer};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use syncnet::identity::{parse_public_key, public_key_to_base64};
use syncnet::wire::bundle_v2::ProtectedBundleV2;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncRequest {
    pub format: u8,
    pub sender: String,
    pub recipient: String,
    pub created_at: i64,
    pub nonce: String,
    pub frontier: BTreeMap<String, String>,
    pub holes: Vec<HoleRecord>,
    pub recovery: Option<SnapshotProgress>,
    #[serde(default)]
    pub backfill_revisions: crate::backfill::BackfillRevisions,
    pub signature: String,
}

impl SyncRequest {
    pub(crate) fn signed_bytes(&self, settings: &ExchangeSettings) -> Result<Vec<u8>, String> {
        let protocol = settings.protocol;
        let mut bytes = if self.format == 3 {
            format!("{protocol}-family-request-v3|").into_bytes()
        } else {
            format!("{protocol}-request-v2|").into_bytes()
        };
        bytes.extend(
            serde_json::to_vec(&(
                self.format,
                &self.sender,
                &self.recipient,
                self.created_at,
                &self.nonce,
                &self.frontier,
                &self.holes,
                &self.recovery,
                &self.backfill_revisions,
            ))
            .map_err(|e| e.to_string())?,
        );
        Ok(bytes)
    }
    pub(crate) fn validate(&self, ctx: &RecoveryContext<'_>) -> Result<(), String> {
        if serialized_json_len(self)? > 65536
            || !matches!(self.format, 2 | 3)
            || (self.format == 3
                && (self
                    .frontier
                    .keys()
                    .any(|k| !crate::ledger::split_frontier_key(k).1.starts_with("list:"))
                    || self.holes.iter().any(|h| !h.channel.starts_with("list:"))
                    || self
                        .backfill_revisions
                        .keys()
                        .any(|ch| !ch.starts_with("list:"))))
            || !crate::backfill::validate(&self.backfill_revisions)
            || self.created_at.abs_diff(ctx.now) > 600
            || Uuid::parse_str(&self.nonce).is_err()
            || self.recipient != public_key_to_base64(ctx.key.verifying_key().as_bytes())
            || self.sender == self.recipient
            || self.frontier.len() > 4096
            || self.holes.len() > 4096
            || self
                .frontier
                .iter()
                .any(|(k, v)| k.len() > 256 || v.len() > 36)
            || self.holes.iter().any(|h| {
                h.author_node_id.len() > 44
                    || h.channel.len() > 256
                    || h.from_version_id.len() > 36
                    || h.to_version_id.len() > 36
            })
        {
            return Err("Neispravan, zastario ili prevelik zahtjev za razmjenu".into());
        }
        let key = parse_public_key(&self.sender).map_err(|e| e.to_string())?;
        if public_key_to_base64(key.as_bytes()) != self.sender {
            return Err("Nekanonski ključ zahtjeva".into());
        }
        let signature = STANDARD
            .decode(&self.signature)
            .map_err(|e| e.to_string())?;
        let signature = Signature::from_slice(&signature).map_err(|e| e.to_string())?;
        key.verify_strict(&self.signed_bytes(ctx.settings)?, &signature)
            .map_err(|_| "Neispravan potpis zahtjeva".to_owned())?;
        if self.format == 3 {
            recovery::family_peer(ctx, &self.sender)
        } else {
            recovery::own_peer(ctx, &self.sender)
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SyncReceiveOutcome {
    Delta { report: ApplyReport, has_more: bool },
    Snapshot { progress: SnapshotProgress },
}

pub(crate) fn request(ctx: RecoveryContext<'_>, peer: &str) -> Result<SyncRequest, String> {
    if recovery::own_peer(&ctx, peer).is_err() {
        return crate::family_exchange::request(ctx, peer);
    }
    recovery::own_peer(&ctx, peer)?;
    let local = public_key_to_base64(ctx.key.verifying_key().as_bytes());
    if peer == local {
        return Err("Uređaj se ne može sinkronizirati sam sa sobom".into());
    }
    let allowed =
        allowed_channels_for_recipient(ctx.conn, ctx.settings, ctx.network, peer, ctx.now)?;
    let local_allowed =
        allowed_channels_for_recipient(ctx.conn, ctx.settings, ctx.network, &local, ctx.now)?;
    let allowed: std::collections::BTreeSet<_> =
        allowed.intersection(&local_allowed).cloned().collect();
    let mut frontier = get_confirmed_frontier(ctx.conn, peer)?;
    frontier.retain(|key, _| allowed.contains(crate::ledger::split_frontier_key(key).1));
    let holes = list_holes(ctx.conn)?
        .into_iter()
        .filter(|h| allowed.contains(&h.channel))
        .collect();
    // The newest session wins even when complete: older abandoned sessions must
    // not regain priority after a replacement snapshot has finished.
    let latest:Option<String>=ctx.conn.query_row("SELECT snapshot_id FROM sync_snapshot_sessions WHERE direction='in' AND peer_key=?1 ORDER BY rowid DESC LIMIT 1",[peer],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
    let progress = latest
        .map(|id| recovery::progress(ctx.conn, peer, &id))
        .transpose()?
        .flatten();
    let mut revisions = crate::backfill::acknowledged(ctx.conn, peer)?;
    revisions.retain(|channel, _| allowed.contains(channel));
    let mut request = SyncRequest {
        format: 2,
        sender: local,
        recipient: peer.into(),
        created_at: ctx.now,
        nonce: Uuid::new_v4().to_string(),
        frontier,
        holes,
        recovery: progress,
        backfill_revisions: revisions,
        signature: String::new(),
    };
    request.signature = STANDARD.encode(
        ctx.key
            .sign(&request.signed_bytes(ctx.settings)?)
            .to_bytes(),
    );
    if serialized_json_len(&request)? > 65536 {
        return Err("Znanje za razmjenu prelazi 64 KiB".into());
    }
    Ok(request)
}

/// `floors` are the ledger's compaction floors, as the application keeps them.
pub(crate) fn reply(
    ctx: RecoveryContext<'_>,
    floors: &crate::ledger::CompactionFloors,
    request: &SyncRequest,
    max_bytes: usize,
) -> Result<ProtectedBundleV2, String> {
    request.validate(&ctx)?;
    if request.format == 3 {
        return crate::family_exchange::reply(ctx, floors, request, max_bytes);
    }
    let peer = &request.sender;
    let mut replace_lost_snapshot = false;
    if let Some(progress) = &request.recovery {
        if let Some((manifest, _, already_complete)) =
            recovery::load_session(ctx.conn, "out", &progress.snapshot_id, peer)?
        {
            if progress.total_versions != manifest.total_versions
                || progress.next_offset > manifest.total_versions
                || progress.complete != (progress.next_offset == manifest.total_versions)
            {
                return Err("Neispravna potvrda nastavka snapshota".into());
            }
            if progress.complete {
                let tx = ctx
                    .conn
                    .unchecked_transaction()
                    .map_err(|e| e.to_string())?;
                tx.execute("UPDATE sync_snapshot_sessions SET next_offset=?1,complete=1 WHERE direction='out' AND snapshot_id=?2 AND peer_key=?3",params![progress.next_offset as u32,progress.snapshot_id,peer]).map_err(|e|e.to_string())?;
                // Only a signed post-commit receipt permits releasing the frozen copy.
                tx.execute("DELETE FROM sync_snapshot_items WHERE direction='out' AND snapshot_id=?1 AND peer_key=?2",params![progress.snapshot_id,peer]).map_err(|e|e.to_string())?;
                tx.commit().map_err(|e| e.to_string())?;
            } else if !already_complete {
                ctx.conn.execute("UPDATE sync_snapshot_sessions SET next_offset=MAX(next_offset,?1) WHERE direction='out' AND snapshot_id=?2 AND peer_key=?3",params![progress.next_offset as u32,progress.snapshot_id,peer]).map_err(|e|e.to_string())?;
                match recovery::export_page(
                    ctx,
                    &progress.snapshot_id,
                    peer,
                    progress.next_offset,
                    max_bytes,
                ) {
                    Ok(bundle) => return Ok(bundle),
                    Err(err) if err.contains("ovlasti su promijenjene") => {
                        recovery::discard(ctx.conn, &progress.snapshot_id, peer, true)?;
                        replace_lost_snapshot = true;
                    }
                    Err(err) => return Err(err),
                }
            } else {
                replace_lost_snapshot = true;
            }
        } else if !progress.complete {
            replace_lost_snapshot = true;
        }
    }
    // Reuse an unacknowledged frozen copy after a lost first response/restart.
    let active:Option<String>=ctx.conn.query_row("SELECT snapshot_id FROM sync_snapshot_sessions WHERE direction='out' AND peer_key=?1 AND complete=0 ORDER BY rowid DESC LIMIT 1",[peer],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
    if let Some(id) = active {
        match recovery::export_page(ctx, &id, peer, 0, max_bytes) {
            Ok(bundle) => return Ok(bundle),
            Err(err) if err.contains("ovlasti su promijenjene") => {
                recovery::discard(ctx.conn, &id, peer, true)?;
                replace_lost_snapshot = true;
            }
            Err(err) => return Err(err),
        }
    }
    let allowed =
        allowed_channels_for_recipient(ctx.conn, ctx.settings, ctx.network, peer, ctx.now)?;
    let mut relayable_ids: std::collections::BTreeSet<String> =
        if allowed.contains(ctx.settings.control_channel) {
            crate::apply::relayable_control_versions(ctx.conn, ctx.settings, ctx.network, ctx.now)?
                .into_iter()
                .map(|v| v.version_id)
                .collect()
        } else {
            std::collections::BTreeSet::new()
        };
    relayable_ids.extend(
        crate::apply::relayable_domain_versions(
            ctx.conn,
            ctx.settings,
            ctx.network,
            &allowed,
            ctx.now,
        )?
        .into_iter()
        .map(|v| v.version_id),
    );
    if replace_lost_snapshot
        || !crate::ledger::recovery_keys_filtered(
            ctx.conn,
            floors,
            &request.frontier,
            &request.holes,
            &allowed,
            Some(&relayable_ids),
        )?
        .is_empty()
        || crate::backfill::needs_recovery(ctx.conn, &allowed, &request.backfill_revisions)?
    {
        let manifest = recovery::start(ctx, peer)?;
        return recovery::export_page(ctx, &manifest.snapshot_id, peer, 0, max_bytes);
    }
    let recipient = parse_public_key(peer).map_err(|e| e.to_string())?;
    export_protected_bundle_for_recipient(
        ctx.conn,
        ExportRequest {
            settings: ctx.settings,
            floors,
            local_node_id: &public_key_to_base64(ctx.key.verifying_key().as_bytes()),
            sender_sk: ctx.key,
            network_pub: ctx.network,
            recipient_pub: &recipient,
            peer_frontier: &request.frontier,
            requested_holes: &request.holes,
            max_bytes,
            now_unix: ctx.now,
        },
    )
}

pub(crate) fn receive(
    ctx: RecoveryContext<'_>,
    bundle: &ProtectedBundleV2,
) -> Result<SyncReceiveOutcome, String> {
    let (plaintext, sender) = bundle
        .open(ctx.settings.protocol, ctx.key)
        .map_err(|e| e.to_string())?;
    let sender = public_key_to_base64(&sender);
    if recovery::own_peer(&ctx, &sender).is_err() {
        recovery::family_peer(&ctx, &sender)?;
    }
    let value: serde_json::Value = serde_json::from_slice(&plaintext).map_err(|e| e.to_string())?;
    if value.get("snapshot_page").is_some() {
        Ok(SyncReceiveOutcome::Snapshot {
            progress: recovery::import_page(ctx, bundle)?,
        })
    } else {
        let payload: ProtectedSyncPayload =
            serde_json::from_value(value).map_err(|e| e.to_string())?;
        if !payload.batch.snapshot_reset_keys.is_empty()
            || !payload.batch.snapshot_versions.is_empty()
        {
            return Err("Automatski oporavak zahtijeva snapshot stranice s manifestom".into());
        }
        let has_more = payload.batch.has_more;
        let report = import_protected_bundle(
            ctx.conn,
            ctx.settings,
            ctx.key,
            ctx.network,
            ctx.principal,
            bundle,
            ctx.now,
        )?;
        Ok(SyncReceiveOutcome::Delta { report, has_more })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixed_request(format: u8) -> SyncRequest {
        SyncRequest {
            format,
            sender: "posiljatelj".into(),
            recipient: "primatelj".into(),
            created_at: 1_700_000_000,
            nonce: "00000000-0000-4000-8000-000000000000".into(),
            frontier: BTreeMap::from([("cvor|list:a".into(), "v1".into())]),
            holes: Vec::new(),
            recovery: None,
            backfill_revisions: BTreeMap::from([("list:a".into(), "r1".into())]),
            signature: String::new(),
        }
    }

    #[test]
    fn default_settings_sign_the_same_request_bytes() {
        let body = r#"1700000000,"00000000-0000-4000-8000-000000000000",{"cvor|list:a":"v1"},[],null,{"list:a":"r1"}]"#;
        assert_eq!(
            String::from_utf8(
                fixed_request(2)
                    .signed_bytes(&ExchangeSettings::default())
                    .unwrap()
            )
            .unwrap(),
            format!(r#"list2cart-request-v2|[2,"posiljatelj","primatelj",{body}"#)
        );
        assert_eq!(
            String::from_utf8(
                fixed_request(3)
                    .signed_bytes(&ExchangeSettings::default())
                    .unwrap()
            )
            .unwrap(),
            format!(r#"list2cart-family-request-v3|[3,"posiljatelj","primatelj",{body}"#)
        );
        let other = ExchangeSettings {
            protocol: "drugi",
            control_channel: "control",
        };
        assert!(
            fixed_request(2)
                .signed_bytes(&other)
                .unwrap()
                .starts_with(b"drugi-request-v2|[2,")
        );
    }
}
