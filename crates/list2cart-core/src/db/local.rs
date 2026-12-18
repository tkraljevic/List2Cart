//! Local changes and their signed snapshots share one SQLite transaction.
use super::*;
use crate::acl_types::{MemberRole, issue_member_role};
use crate::apply::{
    store_control_record, validate_payload_syntax_only, verify_domain_version_auth,
};
use crate::ledger::{Version, record_signed_version};
use crate::models::{AppControl, ControlPayload, qty_to_millis};
use ed25519_dalek::{SigningKey, VerifyingKey};
use syncnet::identity::{
    generate_signing_key, load_key, load_or_create_key, parse_public_key, principal_id_from_key,
    verifying_key_to_base64,
};
use syncnet::trust::{NetworkKey, TrustError, Validity};

const ID_NAMESPACE: Uuid = Uuid::from_u128(0x6c32632d_6c6f_4361_8c69_64656e746974);
const ENTITIES: [&str; 7] = [
    "stores",
    "products",
    "price_history",
    "receipts",
    "receipt_items",
    "shopping_lists",
    "planned_items",
];

#[derive(Debug, Clone, serde::Serialize)]
pub struct SyncIdentity {
    pub device_public_key: String,
    pub network_public_key: String,
    pub principal_id: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ActiveSyncPeer {
    pub device_id: String,
    pub public_key: [u8; 32],
    pub public_key_b64: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct IdentityConflict {
    pub entity: String,
    pub value: String,
    pub sync_ids: Vec<String>,
}

pub(super) struct LocalIdentity {
    key: SigningKey,
    network_public: VerifyingKey,
    network_key: Option<SigningKey>,
    principal: String,
    db_path: Option<std::path::PathBuf>,
}

fn setting(conn: &Connection, name: &str) -> Result<Option<String>, String> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='settings')",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !exists {
        return Ok(None);
    }
    conn.query_row("SELECT value FROM settings WHERE key=?1", [name], |r| {
        r.get(0)
    })
    .optional()
    .map_err(|e| e.to_string())
}

fn key_path(database: &Path, kind: &str) -> std::path::PathBuf {
    let mut name = database.as_os_str().to_os_string();
    name.push(format!(".{kind}.key"));
    name.into()
}

impl LocalIdentity {
    pub(super) fn ephemeral() -> Self {
        let root = generate_signing_key();
        Self {
            key: generate_signing_key(),
            network_public: root.verifying_key(),
            principal: principal_id_from_key(root.verifying_key().as_bytes()),
            network_key: Some(root),
            db_path: None,
        }
    }

    pub(super) fn load(conn: &Connection, path: &Path) -> Result<Self, String> {
        let device_path = key_path(path, "device");
        let bound = setting(conn, "device_key_fingerprint")?.is_some();
        let key = if bound {
            load_key(&device_path)
                .map_err(|e| e.to_string())?
                .ok_or("Nedostaje kljuc vezan uz bazu; potreban je oporavak identiteta")?
        } else {
            load_or_create_key(&device_path).map_err(|e| e.to_string())?
        };
        // Verify an existing binding before migrations or any data changes.
        if bound {
            crate::migrations::bind_or_verify_device_key_fingerprint(
                conn,
                Some(&verifying_key_to_base64(&key.verifying_key())),
            )?;
        }
        let root_path = key_path(path, "network");
        let (network_public, network_key) = match setting(conn, "sync_network_public")? {
            Some(public) => {
                let vk = parse_public_key(&public).map_err(|e| e.to_string())?;
                let root = load_key(&root_path).map_err(|e| e.to_string())?;
                if root.as_ref().is_some_and(|sk| sk.verifying_key() != vk) {
                    return Err("Kljuc mreze ne odgovara bazi".into());
                }
                (vk, root)
            }
            None => {
                let root = load_or_create_key(&root_path).map_err(|e| e.to_string())?;
                (root.verifying_key(), Some(root))
            }
        };
        let principal = setting(conn, "sync_principal")?
            .unwrap_or_else(|| principal_id_from_key(network_public.as_bytes()));
        if principal.is_empty() || principal.contains(['|', ':']) {
            return Err("Neispravan principal".into());
        }
        Ok(Self {
            key,
            network_public,
            network_key,
            principal,
            db_path: Some(path.to_path_buf()),
        })
    }
}

#[derive(Debug, Clone, Copy)]
pub enum LocalEntity {
    Store,
    Product,
    Price,
    Receipt,
    ReceiptItem,
    ShoppingList,
    PlannedItem,
}
impl LocalEntity {
    fn table(self) -> &'static str {
        match self {
            Self::Store => "stores",
            Self::Product => "products",
            Self::Price => "price_history",
            Self::Receipt => "receipts",
            Self::ReceiptItem => "receipt_items",
            Self::ShoppingList => "shopping_lists",
            Self::PlannedItem => "planned_items",
        }
    }
}

fn sql_error(e: rusqlite::Error) -> String {
    format!("Greska lokalne promjene: {e}")
}

/// The own membership and role are still checked when the database opens, but time
/// alone does not stop it opening: sync and signed writes refuse an expired record
/// themselves. A wrong signature, key or network is still an error.
fn unless_expired(checked: Result<(), TrustError>) -> Result<(), String> {
    match checked {
        Ok(()) | Err(TrustError::Expired) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// What a picture that fails its check does to a product write.
#[derive(Clone, Copy, PartialEq, Eq)]
enum BadImage {
    /// The catalog says why the picture cannot be kept.
    Reject,
    /// A receipt is saved anyway; the product keeps the picture it had.
    Skip,
}

/// Decodes a picture the person chose, with a plain reason when it cannot be kept.
fn chosen_image(data_url: &str) -> Result<(String, Vec<u8>), String> {
    crate::content::parse_image_data_url(data_url).map_err(|_| {
        let encoded = data_url.split_once(',').map_or("", |(_, p)| p.trim());
        let padding = encoded.bytes().rev().take_while(|b| *b == b'=').count();
        let decoded = (encoded.len() / 4 * 3).saturating_sub(padding);
        if decoded > crate::content::MAX_CONTENT_BYTES {
            "Slika je prevelika. Najveća dopuštena veličina je 1,5 MB.".to_owned()
        } else {
            "Slika nije spremljena. Odaberite sliku u obliku PNG, JPEG, WebP ili GIF.".to_owned()
        }
    })
}

fn stable_id(principal: &str, kind: &str, value: &str) -> String {
    // JSON tuple prevents ambiguous field boundaries in deterministic identities.
    let bytes = serde_json::to_vec(&(principal, kind, value)).expect("strings serialize");
    Uuid::new_v5(&ID_NAMESPACE, &bytes).to_string()
}

impl Database {
    /// Resolve an explicitly reviewed group without rewriting historical references.
    pub fn resolve_identity_conflict(
        &self,
        entity: &str,
        keep_id: &str,
        expected_ids: &[String],
    ) -> Result<(), String> {
        if !matches!(entity, "stores" | "products") {
            return Err("Nepodrzana vrsta sukoba".into());
        }
        let tx = self.conn.unchecked_transaction().map_err(sql_error)?;
        let expected: std::collections::BTreeSet<_> = expected_ids.iter().cloned().collect();
        let group = self
            .identity_conflicts()?
            .into_iter()
            .find(|g| g.entity == entity && g.sync_ids.iter().any(|id| id == keep_id))
            .ok_or("Sukob vise nije aktivan; osvjezite prikaz")?;
        if expected.len() != expected_ids.len()
            || expected.len() < 2
            || expected != group.sync_ids.iter().cloned().collect()
        {
            return Err("Sukob se promijenio; ponovno pregledajte zapise".into());
        }
        for id in &group.sync_ids {
            if id != keep_id {
                tx.execute(
                    &format!("UPDATE {entity} SET archived=1,updated_at=?1 WHERE sync_id=?2"),
                    params![Utc::now().to_rfc3339(), id],
                )
                .map_err(sql_error)?;
                self.record_snapshot(&tx, entity, id)?;
            }
        }
        tx.commit().map_err(sql_error)
    }

    /// Stable, arrival-order independent groups for an explicit merge chooser.
    pub fn identity_conflicts(&self) -> Result<Vec<IdentityConflict>, String> {
        let mut conflicts = Vec::new();
        for (entity, sql) in [
            (
                "stores",
                "SELECT LOWER(name),sync_id FROM stores WHERE archived=0 ORDER BY LOWER(name),sync_id",
            ),
            (
                "products",
                "SELECT barcode,sync_id FROM products WHERE archived=0 ORDER BY barcode,sync_id",
            ),
        ] {
            let mut groups: BTreeMap<String, Vec<String>> = BTreeMap::new();
            let mut stmt = self.conn.prepare(sql).map_err(sql_error)?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(sql_error)?;
            for row in rows {
                let (value, id) = row.map_err(sql_error)?;
                groups.entry(value).or_default().push(id);
            }
            conflicts.extend(groups.into_iter().filter(|(_, ids)| ids.len() > 1).map(
                |(value, sync_ids)| IdentityConflict {
                    entity: entity.into(),
                    value,
                    sync_ids,
                },
            ));
        }
        Ok(conflicts)
    }

    pub fn sync_identity(&self) -> SyncIdentity {
        SyncIdentity {
            device_public_key: verifying_key_to_base64(&self.identity.key.verifying_key()),
            network_public_key: verifying_key_to_base64(&self.identity.network_public),
            principal_id: self.identity.principal.clone(),
        }
    }

    pub fn clone_device_signing_key(&self) -> SigningKey {
        self.identity.key.clone()
    }

    fn pairing_context<'a>(
        &'a self,
        network_name: &'a str,
    ) -> crate::pairing_session::PairingContext<'a> {
        crate::pairing_session::PairingContext {
            conn: &self.conn,
            device_key: &self.identity.key,
            network_pub: &self.identity.network_public,
            network_key: self.identity.network_key.as_ref(),
            principal: &self.identity.principal,
            network_name,
        }
    }

    pub fn can_admit_members(&self) -> Result<bool, String> {
        let name = self.network_name()?;
        crate::pairing_session::can_admit(&self.pairing_context(&name))
    }

    pub fn tls_credentials(&self) -> Result<Option<Vec<u8>>, String> {
        let name = self.network_name()?;
        crate::pairing_session::build_tls_credentials(&self.pairing_context(&name))
    }

    pub fn prepare_welcome_pack(
        &self,
        peer_key: &[u8; 32],
        role: crate::ledger::PeerRole,
        shared_lists: &str,
        admit: bool,
    ) -> Result<crate::pairing_session::WelcomePack, String> {
        let name = self.network_name()?;
        crate::pairing_session::prepare_welcome_pack(
            &self.pairing_context(&name),
            peer_key,
            role,
            shared_lists,
            admit,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn finalize_pairing(
        &mut self,
        peer_hello: &syncnet::pairing::PairHello,
        peer_key: &[u8; 32],
        sas_code: &str,
        role: crate::ledger::PeerRole,
        shared_lists: &str,
        given: Option<&crate::pairing_session::WelcomePack>,
        received: Option<&crate::pairing_session::WelcomePack>,
    ) -> Result<crate::pairing_session::PairOutcomeView, String> {
        let name = self.network_name()?;
        let (outcome, joined_update) = crate::pairing_session::finalize_pairing_in_db(
            &self.pairing_context(&name),
            peer_hello,
            peer_key,
            sas_code,
            role,
            shared_lists,
            given,
            received,
        )?;
        if let Some(update) = joined_update {
            if let Some(ref db_path) = self.identity.db_path {
                let _ = std::fs::remove_file(key_path(db_path, "network"));
            }
            self.identity.network_public = update.network_public;
            self.identity.network_key = None;
            self.identity.principal = update.principal;
        }
        Ok(outcome)
    }

    pub fn verify_or_recover_peer_access(
        &self,
        peer_key: &[u8; 32],
        credentials: Option<&[u8]>,
    ) -> Result<bool, String> {
        let name = self.network_name()?;
        crate::pairing_session::verify_or_recover_peer_access(
            &self.pairing_context(&name),
            peer_key,
            credentials,
        )
    }

    /// Lists all active non-revoked members in the sync network except the local device itself.
    pub fn list_active_sync_peers(&self) -> Result<Vec<ActiveSyncPeer>, String> {
        let own_b64 = verifying_key_to_base64(&self.identity.key.verifying_key());
        let now = Utc::now().timestamp();
        let mut stmt = self
            .conn
            .prepare(
                "SELECT DISTINCT subject_key FROM sync_trust_records
                 WHERE kind = 'membership' AND revoked = 0 AND subject_key != ?1",
            )
            .map_err(sql_error)?;
        let rows = stmt
            .query_map([&own_b64], |r| r.get::<_, String>(0))
            .map_err(sql_error)?;

        let mut peers = Vec::new();
        for row in rows {
            let subject_b64 = row.map_err(sql_error)?;
            let Ok(vk) = parse_public_key(&subject_b64) else {
                continue;
            };
            let pk_bytes = vk.to_bytes();
            if self
                .verify_or_recover_peer_access(&pk_bytes, None)
                .unwrap_or(false)
            {
                let device_id = self
                    .conn
                    .query_row(
                        "SELECT target_id FROM sync_trust_records
                         WHERE kind = 'membership' AND subject_key = ?1 AND revoked = 0
                           AND issued_at <= ?2 AND (expires_at = 0 OR expires_at >= ?2)
                         ORDER BY issued_at DESC LIMIT 1",
                        params![subject_b64, now],
                        |r| r.get::<_, String>(0),
                    )
                    .optional()
                    .map_err(sql_error)?
                    .unwrap_or_else(|| subject_b64.clone());
                peers.push(ActiveSyncPeer {
                    device_id,
                    public_key: pk_bytes,
                    public_key_b64: subject_b64,
                });
            }
        }
        Ok(peers)
    }

    #[must_use]
    pub fn blobs_dir(&self) -> Option<std::path::PathBuf> {
        crate::content::blobs_dir_for_db(self.identity.db_path.as_deref())
    }

    pub fn pending_content_wants(&self, limit: usize) -> Result<Vec<String>, String> {
        crate::content::pending_wants(&self.conn, limit)
    }

    pub fn fulfill_content_wants(
        &self,
        peer_key: &[u8; 32],
        requested_hashes: &[String],
    ) -> Result<Vec<syncnet::wire::conversation::ContentBlobItem>, String> {
        crate::content::fulfill_wants_for_peer(
            &self.conn,
            &self.exchange,
            self.blobs_dir().as_deref(),
            &self.identity.network_public,
            peer_key,
            requested_hashes,
            Utc::now().timestamp(),
        )
    }

    pub fn receive_wanted_content(
        &self,
        items: &[syncnet::wire::conversation::ContentBlobItem],
    ) -> Result<crate::content::ContentReceiveReport, String> {
        crate::content::receive_wanted_content(&self.conn, self.blobs_dir().as_deref(), items)
    }

    pub fn gc_unreferenced_content(&self) -> Result<crate::content::ContentGcReport, String> {
        crate::content::gc_unreferenced_content(&self.conn, self.blobs_dir().as_deref())
    }

    /// Encrypts a delta for one admitted recipient using this database's device key.
    pub fn export_protected_bundle(
        &self,
        recipient_public_key: &str,
        frontier: &BTreeMap<String, String>,
        holes: &[crate::ledger::HoleRecord],
        max_bytes: usize,
    ) -> Result<syncnet::wire::bundle_v2::ProtectedBundleV2, String> {
        let recipient = parse_public_key(recipient_public_key).map_err(|e| e.to_string())?;
        crate::apply::export_protected_bundle_for_recipient(
            &self.conn,
            crate::apply::ExportRequest {
                settings: &self.exchange,
                floors: &super::compaction_floors(&self.conn)?,
                local_node_id: &self.node_id()?,
                sender_sk: &self.identity.key,
                network_pub: &self.identity.network_public,
                recipient_pub: &recipient,
                peer_frontier: frontier,
                requested_holes: holes,
                max_bytes,
                now_unix: Utc::now().timestamp(),
            },
        )
    }

    /// Opens and admits a protected package without exposing private key material.
    pub fn import_protected_bundle(
        &self,
        bundle: &syncnet::wire::bundle_v2::ProtectedBundleV2,
    ) -> Result<crate::apply::ApplyReport, String> {
        crate::apply::import_protected_bundle(
            &self.conn,
            &self.exchange,
            &self.identity.key,
            &self.identity.network_public,
            &self.identity.principal,
            bundle,
            Utc::now().timestamp(),
        )
    }

    fn recovery_context(&self) -> crate::recovery::RecoveryContext<'_> {
        crate::recovery::RecoveryContext {
            conn: &self.conn,
            settings: &self.exchange,
            key: &self.identity.key,
            network: &self.identity.network_public,
            principal: &self.identity.principal,
            now: Utc::now().timestamp(),
        }
    }

    /// Signed, recipient-bound knowledge and a durable snapshot continuation.
    pub fn sync_request(&self, peer: &str) -> Result<crate::exchange::SyncRequest, String> {
        crate::exchange::request(self.recovery_context(), peer)
    }

    /// Chooses an ordinary delta or starts/resumes recovery without a UI decision.
    pub fn sync_reply(
        &self,
        request: &crate::exchange::SyncRequest,
        max_bytes: usize,
    ) -> Result<syncnet::wire::bundle_v2::ProtectedBundleV2, String> {
        let floors = super::compaction_floors(&self.conn)?;
        crate::exchange::reply(self.recovery_context(), &floors, request, max_bytes)
    }

    pub fn import_sync_page(
        &self,
        bundle: &syncnet::wire::bundle_v2::ProtectedBundleV2,
    ) -> Result<crate::exchange::SyncReceiveOutcome, String> {
        crate::exchange::receive(self.recovery_context(), bundle)
    }

    pub fn start_snapshot_recovery(
        &self,
        recipient: &str,
    ) -> Result<crate::recovery::SnapshotManifest, String> {
        crate::recovery::start(self.recovery_context(), recipient)
    }

    /// Explicit durable, scoped transfer; automatic request/reply remains separate.
    pub fn start_family_snapshot_recovery(
        &self,
        recipient: &str,
    ) -> Result<crate::recovery::SnapshotManifest, String> {
        crate::recovery::start_family(self.recovery_context(), recipient)
    }

    pub fn export_snapshot_page(
        &self,
        snapshot_id: &str,
        recipient: &str,
        offset: usize,
        max_bytes: usize,
    ) -> Result<syncnet::wire::bundle_v2::ProtectedBundleV2, String> {
        crate::recovery::export_page(
            self.recovery_context(),
            snapshot_id,
            recipient,
            offset,
            max_bytes,
        )
    }

    pub fn import_snapshot_page(
        &self,
        bundle: &syncnet::wire::bundle_v2::ProtectedBundleV2,
    ) -> Result<crate::recovery::SnapshotProgress, String> {
        crate::recovery::import_page(self.recovery_context(), bundle)
    }

    pub fn snapshot_progress(
        &self,
        sender: &str,
        snapshot_id: &str,
    ) -> Result<Option<crate::recovery::SnapshotProgress>, String> {
        crate::recovery::progress(&self.conn, sender, snapshot_id)
    }

    /// Discards only derived transfer state; admitted domain records are retained.
    pub fn discard_snapshot_transfer(
        &self,
        snapshot_id: &str,
        peer: &str,
        outgoing: bool,
    ) -> Result<(), String> {
        crate::recovery::discard(&self.conn, snapshot_id, peer, outgoing)
    }

    /// Admits an encrypted/signed v2 package (delta or snapshot page) or falls
    /// back to explicit local legacy v1 snapshot import. Unknown versions are rejected.
    pub fn import_sync_package_json(
        &self,
        json_str: &str,
    ) -> Result<(usize, usize, usize), String> {
        let value: serde_json::Value = serde_json::from_str(json_str)
            .map_err(|e| format!("Neispravna .list2cart datoteka: {e}"))?;
        if let Some(format_version) = value.get("format_version") {
            if format_version.as_u64() != Some(2) {
                return Err("Nepodržana inačica zaštićenog paketa".into());
            }
            let bundle: syncnet::wire::bundle_v2::ProtectedBundleV2 = serde_json::from_value(value)
                .map_err(|e| format!("Neispravan zaštićeni v2 paket: {e}"))?;
            let before_stores = self.list_stores()?.len();
            let before_products = self.list_products(None)?.len();
            let before_lists = self.list_shopping_lists()?.len();
            match self.import_sync_page(&bundle)? {
                crate::exchange::SyncReceiveOutcome::Delta { report, .. } => {
                    if report.applied_versions == 0 && !report.rejected.is_empty() {
                        return Err(format!(
                            "Zaštićeni paket je odbijen: {}",
                            report.rejected[0].reason
                        ));
                    }
                    let mut stores = 0usize;
                    let mut products = 0usize;
                    let mut lists = 0usize;
                    for vid in &report.applied_ids {
                        let entity: Option<String> = self
                            .conn
                            .query_row(
                                "SELECT entity FROM record_versions WHERE version_id=?1",
                                [vid],
                                |r| r.get(0),
                            )
                            .optional()
                            .map_err(sql_error)?;
                        match entity.as_deref() {
                            Some("stores") => stores += 1,
                            Some("products") => products += 1,
                            Some("shopping_lists" | "planned_items") => lists += 1,
                            _ => {}
                        }
                    }
                    Ok((stores, products, lists))
                }
                crate::exchange::SyncReceiveOutcome::Snapshot { progress } => {
                    if !progress.complete {
                        return Ok((0, 0, 0));
                    }
                    let after_stores = self.list_stores()?.len().saturating_sub(before_stores);
                    let after_products = self
                        .list_products(None)?
                        .len()
                        .saturating_sub(before_products);
                    let after_lists = self
                        .list_shopping_lists()?
                        .len()
                        .saturating_sub(before_lists);
                    Ok((after_stores, after_products, after_lists))
                }
            }
        } else {
            let bundle: SyncBundle = serde_json::from_value(value)
                .map_err(|e| format!("Neispravna .list2cart datoteka: {e}"))?;
            self.import_sync_bundle(&bundle)
        }
    }

    pub(super) fn initialize_local_identity(&self) -> Result<(), String> {
        let tx = self.conn.unchecked_transaction().map_err(sql_error)?;
        let public = self.sync_identity();
        crate::migrations::bind_or_verify_device_key_fingerprint(
            &tx,
            Some(&public.device_public_key),
        )?;
        for (key, value) in [
            ("sync_network_public", &public.network_public_key),
            ("sync_principal", &public.principal_id),
            ("node_id", &public.device_public_key),
        ] {
            tx.execute("INSERT INTO settings(key,value) VALUES (?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![key,value]).map_err(sql_error)?;
        }
        let existing: Option<String> = tx.query_row("SELECT raw_json FROM sync_trust_records WHERE kind='membership' AND subject_key=?1", [&public.device_public_key], |r| r.get(0)).optional().map_err(sql_error)?;
        let now = Utc::now().timestamp();
        if let Some(json) = existing {
            let ControlPayload::Membership(m) = serde_json::from_str(&json)
                .map_err(|e| format!("Neispravno lokalno clanstvo: {e}"))?
            else {
                return Err("Neispravan tip clanstva".into());
            };
            unless_expired(m.verify(
                &self.identity.network_public,
                &self.identity.key.verifying_key(),
                now,
            ))?;
            let existing_role: Option<String> = tx.query_row("SELECT raw_json FROM sync_trust_records WHERE kind='member_role' AND subject_key=?1", [&public.device_public_key], |r| r.get(0)).optional().map_err(sql_error)?;
            if let Some(role_json) = existing_role {
                let ControlPayload::App(AppControl::MemberRole(r)) =
                    serde_json::from_str(&role_json)
                        .map_err(|e| format!("Neispravna lokalna uloga clanstva: {e}"))?
                else {
                    return Err("Neispravan tip uloge clanstva".into());
                };
                unless_expired(r.verify(
                    &self.identity.network_public,
                    &self.identity.key.verifying_key(),
                    now,
                ))?;
                if r.principal_id != self.identity.principal {
                    return Err("Clanstvo je vezano uz drugu osobu".into());
                }
            } else if let Some(root) = &self.identity.network_key {
                let network = NetworkKey::from_signing_key("List2Cart", root.clone());
                let role_rec = issue_member_role(
                    &network,
                    &public.device_public_key,
                    &self.identity.key.verifying_key(),
                    MemberRole::OwnDevice,
                    &public.principal_id,
                    "root",
                    Validity {
                        issued_at: now,
                        valid_for_secs: 10 * 365 * 86400,
                    },
                )
                .map_err(|e| e.to_string())?;
                let role_ctrl = ControlPayload::App(AppControl::MemberRole(role_rec));
                store_control_record(&tx, &network.public, &role_ctrl, now)?;
                let role_payload = serde_json::to_string(&role_ctrl).map_err(|e| e.to_string())?;
                record_signed_version(
                    &tx,
                    &self.exchange,
                    &public.network_public_key,
                    root,
                    "member_role",
                    &format!("member_role:{}", public.device_public_key),
                    false,
                    &role_payload,
                    self.exchange.control_channel,
                    "",
                )?;
            } else {
                return Err("Nedostaje uloga clanstva uredjaja".into());
            }
        } else if let Some(root) = &self.identity.network_key {
            let network = NetworkKey::from_signing_key("List2Cart", root.clone());
            let validity = Validity {
                issued_at: now,
                valid_for_secs: 10 * 365 * 86400,
            };
            let m = network
                .admit_member(
                    &public.device_public_key,
                    &self.identity.key.verifying_key(),
                    "root",
                    validity,
                )
                .map_err(|e| e.to_string())?;
            let ctrl = ControlPayload::Membership(m);
            store_control_record(&tx, &network.public, &ctrl, now)?;
            let payload = serde_json::to_string(&ctrl).map_err(|e| e.to_string())?;
            record_signed_version(
                &tx,
                &self.exchange,
                &public.network_public_key,
                root,
                "membership",
                &format!("membership:{}", public.device_public_key),
                false,
                &payload,
                self.exchange.control_channel,
                "",
            )?;
            let role_rec = issue_member_role(
                &network,
                &public.device_public_key,
                &self.identity.key.verifying_key(),
                MemberRole::OwnDevice,
                &public.principal_id,
                "root",
                validity,
            )
            .map_err(|e| e.to_string())?;
            let role_ctrl = ControlPayload::App(AppControl::MemberRole(role_rec));
            store_control_record(&tx, &network.public, &role_ctrl, now)?;
            let role_payload = serde_json::to_string(&role_ctrl).map_err(|e| e.to_string())?;
            record_signed_version(
                &tx,
                &self.exchange,
                &public.network_public_key,
                root,
                "member_role",
                &format!("member_role:{}", public.device_public_key),
                false,
                &role_payload,
                self.exchange.control_channel,
                "",
            )?;
        } else {
            return Err("Nedostaje potvrdeno clanstvo uredjaja".into());
        }
        tx.commit().map_err(sql_error)?;
        let tx = self.conn.unchecked_transaction().map_err(sql_error)?;
        if setting(&tx, "local_snapshot_bootstrap_v1")?.is_none() {
            self.capture_existing(&tx)?;
            tx.execute(
                "INSERT INTO settings(key,value) VALUES ('local_snapshot_bootstrap_v1','done')",
                [],
            )
            .map_err(sql_error)?;
        }
        // Only the original local author may attest the complete legacy item set.
        let old_receipts = {
            let mut stmt = tx.prepare("SELECT r.sync_id FROM receipts r JOIN record_versions v ON v.version_id=(SELECT MAX(version_id) FROM record_versions WHERE entity='receipts' AND entity_id=r.sync_id AND signature!='' AND legacy_imported=0) WHERE v.author_pub_key=?1 AND json_type(v.payload,'$.item_ids') IS NULL").map_err(sql_error)?;
            stmt.query_map([&public.device_public_key], |r| r.get::<_, String>(0))
                .map_err(sql_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(sql_error)?
        };
        for id in old_receipts {
            self.record_snapshot(&tx, "receipts", &id)?;
        }
        tx.commit().map_err(sql_error)
    }

    pub(super) fn local_add_store(
        &self,
        name: &str,
        location: &str,
        color: &str,
    ) -> Result<Store, String> {
        if let Some(existing) = self.active_store_named(name)? {
            return Ok(existing);
        }
        self.insert_store(name, location, color)
    }

    /// A store pulled from PocketBase: an active store with the name is returned, and a
    /// name the user archived stays archived (None, nothing written).
    pub(super) fn local_add_pulled_store(
        &self,
        name: &str,
        location: &str,
        color: &str,
    ) -> Result<Option<Store>, String> {
        if let Some(existing) = self.active_store_named(name)? {
            return Ok(Some(existing));
        }
        let wanted = store_name_key(name)?;
        let archived = string_rows(&self.conn, "SELECT name FROM stores WHERE archived=1")?;
        if archived.iter().any(|n| n.trim().to_lowercase() == wanted) {
            return Ok(None);
        }
        self.insert_store(name, location, color).map(Some)
    }

    /// One active store per name; Rust lowercases what SQLite's LOWER leaves (č, Đ).
    fn active_store_named(&self, name: &str) -> Result<Option<Store>, String> {
        let wanted = store_name_key(name)?;
        Ok(self
            .list_stores()?
            .into_iter()
            .find(|s| s.name.trim().to_lowercase() == wanted))
    }

    fn insert_store(&self, name: &str, location: &str, color: &str) -> Result<Store, String> {
        let id = Uuid::new_v4().to_string();
        let tx = self.conn.unchecked_transaction().map_err(sql_error)?;
        tx.execute(
            "INSERT INTO stores(sync_id,name,location,color,updated_at) VALUES (?1,?2,?3,?4,?5)",
            params![
                id,
                name.trim(),
                location.trim(),
                color.trim(),
                Utc::now().to_rfc3339()
            ],
        )
        .map_err(sql_error)?;
        self.record_snapshot(&tx, "stores", &id)?;
        tx.commit().map_err(sql_error)?;
        self.list_stores()?
            .into_iter()
            .find(|s| s.sync_id == id)
            .ok_or("Trgovina nije pronadjena nakon upisa".into())
    }

    /// Writes a product and, for a price with a store, one row of its price history.
    /// `now` is that row's time: a receipt passes its own, so deleting the receipt
    /// finds the prices it wrote. `store_sync_id` is the store the price was seen in (a
    /// receipt knows it); without it the store is found by name, an active one first.
    fn write_product(
        &self,
        tx: &Connection,
        input: &UpsertProductInput<'_>,
        bad_image: BadImage,
        now: &str,
        store_sync_id: Option<&str>,
    ) -> Result<(), String> {
        if input.barcode.trim().is_empty()
            || input.name.trim().is_empty()
            || !(0..=crate::calc::MAX_SAFE_CENTS).contains(&input.price_cents)
        {
            return Err("Neispravan naziv, barkod ili cijena".into());
        }
        // Two active rows with one barcode (an identity conflict) take the newest, as
        // get_product reads it; the conflict card still offers to merge them.
        let existing: Option<(String, bool)> = tx
            .query_row(
                "SELECT sync_id,archived FROM products WHERE barcode=?1
                 ORDER BY archived, updated_at DESC, sync_id DESC LIMIT 1",
                [input.barcode.trim()],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(sql_error)?;
        if existing.as_ref().is_some_and(|(_, archived)| *archived) {
            return Err("Artikl je arhiviran; prvo ga izricito obnovite".into());
        }
        let id = existing.map(|(id, _)| id).unwrap_or_else(|| {
            stable_id(&self.identity.principal, "product", input.barcode.trim())
        });
        let new_image_hash = match input
            .image_data_url
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            // The picture is checked before anything is stored, so skipping it is clean.
            Some(raw_url) => match chosen_image(raw_url) {
                Ok((mime, bytes)) => {
                    let channel = format!("private:{}", self.identity.principal);
                    crate::content::store_verified_blob(
                        tx,
                        self.blobs_dir().as_deref(),
                        None,
                        &mime,
                        &bytes,
                        "local",
                        Some(("products", &id, &channel)),
                    )?
                }
                Err(_) if bad_image == BadImage::Skip => String::new(),
                Err(reason) => return Err(reason),
            },
            None => String::new(),
        };
        // A price of 0 changes neither the last price nor its store, and an empty
        // store name keeps the store the last price was seen in.
        tx.execute(
            "INSERT INTO products(barcode,sync_id,name,category,default_unit,last_price_cents,last_store_name,image_data_url,image_hash,updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,NULL,?8,?9)
             ON CONFLICT(sync_id) DO UPDATE SET
                name=excluded.name,
                category=excluded.category,
                default_unit=excluded.default_unit,
                last_price_cents=CASE WHEN excluded.last_price_cents > 0
                    THEN excluded.last_price_cents ELSE products.last_price_cents END,
                last_store_name=CASE WHEN excluded.last_price_cents > 0 AND excluded.last_store_name != ''
                    THEN excluded.last_store_name ELSE products.last_store_name END,
                image_data_url=CASE WHEN excluded.image_hash != '' THEN NULL ELSE products.image_data_url END,
                image_hash=CASE WHEN excluded.image_hash != '' THEN excluded.image_hash ELSE products.image_hash END,
                updated_at=excluded.updated_at",
            params![
                input.barcode.trim(),
                id,
                input.name.trim(),
                input.category.trim(),
                input.default_unit.as_str(),
                input.price_cents,
                input.store_name.trim(),
                new_image_hash,
                now
            ],
        )
        .map_err(sql_error)?;
        self.record_snapshot(tx, "products", &id)?;
        if input.price_cents > 0 && !input.store_name.trim().is_empty() {
            let store_sync_id = match store_sync_id {
                Some(store) => store.to_owned(),
                None => tx
                    .query_row(
                        "SELECT sync_id FROM stores WHERE name=?1 ORDER BY archived, id LIMIT 1",
                        [input.store_name.trim()],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(sql_error)?
                    .unwrap_or_default(),
            };
            let price_id = Uuid::new_v4().to_string();
            tx.execute("INSERT INTO price_history(sync_id,barcode,store_name,price_cents,recorded_at,updated_at,product_sync_id,store_sync_id)
                VALUES (?1,?2,?3,?4,?5,?5,?6,?7)",
                params![price_id,input.barcode.trim(),input.store_name.trim(),input.price_cents,now,id,store_sync_id]).map_err(sql_error)?;
            self.record_snapshot(tx, "price_history", &price_id)?;
        }
        Ok(())
    }

    pub(super) fn local_upsert_product(
        &self,
        input: &UpsertProductInput<'_>,
    ) -> Result<Product, String> {
        let tx = self.conn.unchecked_transaction().map_err(sql_error)?;
        self.write_product(&tx, input, BadImage::Reject, &Utc::now().to_rfc3339(), None)?;
        tx.commit().map_err(sql_error)?;
        self.get_product(input.barcode)?
            .ok_or("Artikl nije pronadjen nakon upisa".into())
    }

    pub(super) fn local_save_receipt(
        &self,
        store_id: i64,
        store_name: &str,
        items: &[CartItem],
        receipt_total: i64,
    ) -> Result<ReceiptSummary, String> {
        if !(0..=crate::calc::MAX_SAFE_CENTS).contains(&receipt_total) {
            return Err("Iznos racuna je izvan podrzanog raspona".into());
        }
        let tx = self.conn.unchecked_transaction().map_err(sql_error)?;
        let store: Option<(String, String)> = tx
            .query_row(
                "SELECT sync_id,name FROM stores WHERE id=?1 AND archived=0",
                [store_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(sql_error)?;
        let Some((store_sync, actual_name)) = store else {
            return Err(removed_store_message(&tx, store_id, store_name));
        };
        if actual_name != store_name.trim() {
            return Err("Naziv trgovine ne odgovara odabranom identitetu".into());
        }
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().to_rfc3339();
        let mut normalized = Vec::with_capacity(items.len());
        let mut total = 0i64;
        for item in items {
            validate_quantity(item.quantity)?;
            if item.name.trim().is_empty() || item.unit_price_cents < 0 {
                return Err("Neispravna stavka racuna".into());
            }
            let line = crate::calc::checked_line_total_cents(
                item.quantity,
                item.unit,
                item.unit_price_cents,
            )?;
            total = total
                .checked_add(line)
                .ok_or("Zbroj racuna prelazi raspon")?;
            if total > crate::calc::MAX_SAFE_CENTS {
                return Err("Zbroj racuna prelazi podrzani raspon".into());
            }
            normalized.push(CartItem {
                total_cents: line,
                quantity: crate::models::millis_to_qty(qty_to_millis(item.quantity)?),
                ..item.clone()
            });
        }
        tx.execute("INSERT INTO receipts(sync_id,store_id,store_sync_id,store_name,created_at,cart_total_cents,receipt_total_cents,difference_cents)
            VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",params![id,store_id,store_sync,actual_name,now,total,receipt_total,total-receipt_total]).map_err(sql_error)?;
        let row_id = tx.last_insert_rowid();
        for item in &mut normalized {
            let item_id = Uuid::new_v4().to_string();
            tx.execute("INSERT INTO receipt_items(sync_id,receipt_id,receipt_sync_id,barcode,name,quantity,unit,unit_price_cents,total_cents,updated_at)
                VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",params![item_id,row_id,id,item.barcode.trim(),item.name.trim(),item.quantity,item.unit.as_str(),item.unit_price_cents,item.total_cents,now]).map_err(sql_error)?;
            item.id = tx.last_insert_rowid().to_string();
            self.record_snapshot(&tx, "receipt_items", &item_id)?;
            if !item.barcode.trim().is_empty() {
                self.write_product(
                    &tx,
                    &UpsertProductInput {
                        barcode: &item.barcode,
                        name: &item.name,
                        category: "Opce",
                        default_unit: item.unit,
                        price_cents: item.unit_price_cents,
                        store_name: &actual_name,
                        image_data_url: item.image_data_url.as_deref(),
                    },
                    BadImage::Skip,
                    &now,
                    Some(&store_sync),
                )?;
            }
        }
        self.record_snapshot(&tx, "receipts", &id)?;
        tx.commit().map_err(sql_error)?;
        Ok(ReceiptSummary {
            id: row_id,
            sync_id: id,
            store_id,
            store_name: actual_name,
            created_at: now,
            items: normalized,
            cart_total_cents: total,
            receipt_total_cents: receipt_total,
            difference_cents: total - receipt_total,
        })
    }

    /// A shared list lives on its own `list:<id>` channel, open to every member of the
    /// network (family members included); a private one on this person's channel.
    pub(super) fn local_create_list(
        &self,
        name: &str,
        store_id: Option<i64>,
        shared: bool,
    ) -> Result<ShoppingList, String> {
        let tx = self.conn.unchecked_transaction().map_err(sql_error)?;
        let (_, id) = self.insert_list_in(&tx, name, store_id, shared)?;
        tx.commit().map_err(sql_error)?;
        self.find_list(&id)
    }

    fn find_list(&self, sync_id: &str) -> Result<ShoppingList, String> {
        self.list_shopping_lists()?
            .into_iter()
            .find(|l| l.sync_id == sync_id)
            .ok_or("Popis nije pronadjen nakon upisa".into())
    }

    /// Inserts and signs a new list in the caller's transaction; returns its row and sync ID.
    fn insert_list_in(
        &self,
        tx: &Connection,
        name: &str,
        store_id: Option<i64>,
        shared: bool,
    ) -> Result<(i64, String), String> {
        if name.trim().is_empty() {
            return Err("Naziv popisa je prazan".into());
        }
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().to_rfc3339();
        tx.execute("INSERT INTO shopping_lists(sync_id,name,store_id,store_sync_id,updated_at) VALUES (?1,?2,?3,(SELECT sync_id FROM stores WHERE id=?3 AND archived=0),?4)",params![id,name.trim(),store_id,now]).map_err(sql_error)?;
        let row = tx.last_insert_rowid();
        if let Some(sid) = store_id {
            ensure_active(tx, "stores", sid)?;
        }
        if shared {
            // The grants share this transaction: no list without them, nor the reverse.
            let network_name = self.network_name()?;
            crate::pairing_session::grant_shared_list(&self.pairing_context(&network_name), &id)?;
            self.record_snapshot_on(tx, "shopping_lists", &id, Some(&format!("list:{id}")))?;
        } else {
            self.record_snapshot(tx, "shopping_lists", &id)?;
        }
        Ok((row, id))
    }

    /// Shares a private list or stops sharing a shared one. A record cannot move
    /// between a person's private part and a shared list (ADR-002), so the list is
    /// copied with its items and "bought" marks, and the old one is archived.
    /// Sharing remembers the private original on this device; stopping writes the
    /// shared list's items over that original and brings it back from the archive.
    pub(super) fn local_set_list_shared(
        &self,
        list_id: i64,
        shared: bool,
    ) -> Result<ShoppingList, String> {
        if !self.can_admit_members()? {
            return Err("Dijeliti popise moze samo uredjaj koji upravlja mrezom".into());
        }
        let tx = self.conn.unchecked_transaction().map_err(sql_error)?;
        let (sync_id, name, store_id, archived): (String, String, Option<i64>, bool) = tx
            .query_row(
                "SELECT sync_id,name,store_id,archived FROM shopping_lists WHERE id=?1",
                [list_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .map_err(sql_error)?;
        if archived {
            return Err("Popis je arhiviran".into());
        }
        // A store removed since the list was made does not stop the copy; the copy
        // just has no store.
        let store_id = match store_id {
            Some(sid) => {
                let active: bool = tx
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM stores WHERE id=?1 AND archived=0)",
                        [sid],
                        |r| r.get(0),
                    )
                    .map_err(sql_error)?;
                active.then_some(sid)
            }
            None => None,
        };
        let is_shared = self
            .channel_for(&tx, "shopping_lists", &sync_id)?
            .starts_with("list:");
        if is_shared == shared {
            return Err(if shared {
                "Popis je vec zajednicki"
            } else {
                "Popis nije zajednicki"
            }
            .into());
        }
        let items = list_items_for_copy(&tx, list_id)?;
        let (target, target_sync) = if shared {
            let (row, new_id) = self.insert_list_in(&tx, &name, store_id, true)?;
            tx.execute(
                "INSERT INTO settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                params![origin_key(&new_id), sync_id],
            )
            .map_err(sql_error)?;
            (row, new_id)
        } else {
            let origin: Option<(i64, String)> = tx
                .query_row(
                    "SELECT sl.id, sl.sync_id FROM settings s JOIN shopping_lists sl ON sl.sync_id = s.value
                     WHERE s.key = ?1",
                    [origin_key(&sync_id)],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(sql_error)?;
            match origin {
                Some((row, origin_id))
                    if !self
                        .channel_for(&tx, "shopping_lists", &origin_id)?
                        .starts_with("list:") =>
                {
                    let old_items = string_rows(
                        &tx,
                        &format!(
                            "SELECT sync_id FROM planned_items WHERE list_id={row} AND archived=0"
                        ),
                    )?;
                    for item in old_items {
                        self.set_archived_in(&tx, "planned_items", &item, true)?;
                    }
                    tx.execute(
                        "UPDATE shopping_lists SET name=?1, store_id=?2,
                         store_sync_id=(SELECT sync_id FROM stores WHERE id=?2 AND archived=0),
                         archived=0, updated_at=?3 WHERE id=?4",
                        params![name, store_id, Utc::now().to_rfc3339(), row],
                    )
                    .map_err(sql_error)?;
                    self.record_snapshot(&tx, "shopping_lists", &origin_id)?;
                    (row, origin_id)
                }
                _ => self.insert_list_in(&tx, &name, store_id, false)?,
            }
        };
        self.insert_item_copies(&tx, target, &target_sync, &items)?;
        self.set_archived_in(&tx, "shopping_lists", &sync_id, true)?;
        if !shared {
            tx.execute("DELETE FROM settings WHERE key=?1", [origin_key(&sync_id)])
                .map_err(sql_error)?;
        }
        tx.commit().map_err(sql_error)?;
        self.find_list(&target_sync)
    }

    /// Deletes a list for every device that has it. A shared list disappears for
    /// the whole family, so only a device that manages the network may delete it.
    /// Like every deletion that has to reach other devices, it is an archive.
    pub(super) fn local_delete_list(&self, list_id: i64) -> Result<(), String> {
        let tx = self.conn.unchecked_transaction().map_err(sql_error)?;
        let (sync_id, archived): (String, bool) = tx
            .query_row(
                "SELECT sync_id,archived FROM shopping_lists WHERE id=?1",
                [list_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(sql_error)?;
        if archived {
            return Err("Popis je vec obrisan".into());
        }
        let shared = self
            .channel_for(&tx, "shopping_lists", &sync_id)?
            .starts_with("list:");
        if shared && !self.can_admit_members()? {
            return Err("Zajednicki popis moze obrisati samo uredjaj koji upravlja mrezom".into());
        }
        self.set_archived_in(&tx, "shopping_lists", &sync_id, true)?;
        tx.execute("DELETE FROM settings WHERE key=?1", [origin_key(&sync_id)])
            .map_err(sql_error)?;
        tx.commit().map_err(sql_error)
    }

    fn insert_item_copies(
        &self,
        tx: &Connection,
        list_id: i64,
        list_sync_id: &str,
        items: &[ItemCopy],
    ) -> Result<(), String> {
        let now = Utc::now().to_rfc3339();
        for item in items {
            let id = Uuid::new_v4().to_string();
            tx.execute("INSERT INTO planned_items(sync_id,list_id,list_sync_id,barcode,name,quantity,unit,estimated_price_cents,checked,updated_at,store_name)
                VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",params![id,list_id,list_sync_id,item.barcode,item.name,item.quantity,item.unit,item.price,item.checked,now,item.store_name]).map_err(sql_error)?;
            self.record_snapshot(tx, "planned_items", &id)?;
        }
        self.touch_list(tx, list_id, &now)
    }

    /// Archives or restores one record in the caller's transaction.
    fn set_archived_in(
        &self,
        tx: &Connection,
        table: &str,
        sync_id: &str,
        archived: bool,
    ) -> Result<(), String> {
        let n = tx
            .execute(
                &format!("UPDATE {table} SET archived=?1, updated_at=?2 WHERE sync_id=?3"),
                params![archived, Utc::now().to_rfc3339(), sync_id],
            )
            .map_err(sql_error)?;
        if n != 1 {
            return Err("Zapis za arhiviranje nije pronadjen".into());
        }
        self.record_snapshot(tx, table, sync_id)?;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)] // Existing domain command: caller supplies a complete planned item.
    pub(super) fn local_add_item(
        &self,
        list_id: i64,
        barcode: Option<&str>,
        name: &str,
        quantity: f64,
        unit: Unit,
        price: i64,
        store_name: &str,
    ) -> Result<PlannedItem, String> {
        validate_quantity(quantity)?;
        let store_name = store_name.trim();
        if store_name.chars().count() > MAX_STORE_NAME_CHARS {
            return Err("Naziv trgovine je predug".into());
        }
        crate::calc::checked_line_total_cents(quantity, unit, price)?;
        if name.trim().is_empty() || price < 0 {
            return Err("Neispravna stavka popisa".into());
        }
        let quantity = crate::models::millis_to_qty(qty_to_millis(quantity)?);
        let tx = self.conn.unchecked_transaction().map_err(sql_error)?;
        ensure_active(&tx, "shopping_lists", list_id)?;
        let parent: String = tx
            .query_row(
                "SELECT sync_id FROM shopping_lists WHERE id=?1",
                [list_id],
                |r| r.get(0),
            )
            .map_err(sql_error)?;
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().to_rfc3339();
        let barcode = barcode.map(str::trim).filter(|b| !b.is_empty());
        tx.execute("INSERT INTO planned_items(sync_id,list_id,list_sync_id,barcode,name,quantity,unit,estimated_price_cents,checked,updated_at,store_name)
            VALUES (?1,?2,?3,?4,?5,?6,?7,?8,0,?9,?10)",params![id,list_id,parent,barcode,name.trim(),quantity,unit.as_str(),price,now,store_name]).map_err(sql_error)?;
        let row_id = tx.last_insert_rowid();
        self.touch_list(&tx, list_id, &now)?;
        self.record_snapshot(&tx, "planned_items", &id)?;
        tx.commit().map_err(sql_error)?;
        Ok(PlannedItem {
            id: row_id,
            sync_id: id,
            list_id,
            barcode: barcode.map(ToOwned::to_owned),
            name: name.trim().into(),
            quantity,
            unit,
            estimated_price_cents: price,
            checked: false,
            updated_at: now,
            store_name: store_name.into(),
        })
    }

    /// Changes what an item says about itself; its name, list and bought mark stay.
    pub(super) fn local_update_item(
        &self,
        item_id: i64,
        quantity: f64,
        unit: Unit,
        price: i64,
        store_name: &str,
    ) -> Result<(), String> {
        validate_quantity(quantity)?;
        crate::calc::checked_line_total_cents(quantity, unit, price)?;
        let store_name = store_name.trim();
        if price < 0 || store_name.chars().count() > MAX_STORE_NAME_CHARS {
            return Err("Neispravna stavka popisa".into());
        }
        let quantity = crate::models::millis_to_qty(qty_to_millis(quantity)?);
        let tx = self.conn.unchecked_transaction().map_err(sql_error)?;
        ensure_active(&tx, "planned_items", item_id)?;
        let (id, list_id): (String, i64) = tx
            .query_row(
                "SELECT sync_id,list_id FROM planned_items WHERE id=?1",
                [item_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(sql_error)?;
        ensure_active(&tx, "shopping_lists", list_id)?;
        let now = Utc::now().to_rfc3339();
        tx.execute(
            "UPDATE planned_items SET quantity=?1,unit=?2,estimated_price_cents=?3,store_name=?4,updated_at=?5 WHERE id=?6",
            params![quantity, unit.as_str(), price, store_name, now, item_id],
        )
        .map_err(sql_error)?;
        self.touch_list(&tx, list_id, &now)?;
        self.record_snapshot(&tx, "planned_items", &id)?;
        tx.commit().map_err(sql_error)
    }

    pub(super) fn local_toggle_item(&self, item_id: i64, checked: bool) -> Result<(), String> {
        let tx = self.conn.unchecked_transaction().map_err(sql_error)?;
        ensure_active(&tx, "planned_items", item_id)?;
        let (id, list_id): (String, i64) = tx
            .query_row(
                "SELECT sync_id,list_id FROM planned_items WHERE id=?1",
                [item_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(sql_error)?;
        ensure_active(&tx, "shopping_lists", list_id)?;
        let now = Utc::now().to_rfc3339();
        tx.execute(
            "UPDATE planned_items SET checked=?1,updated_at=?2 WHERE id=?3",
            params![checked, now, item_id],
        )
        .map_err(sql_error)?;
        self.touch_list(&tx, list_id, &now)?;
        self.record_snapshot(&tx, "planned_items", &id)?;
        tx.commit().map_err(sql_error)
    }

    fn touch_list(&self, tx: &Connection, id: i64, now: &str) -> Result<(), String> {
        Self::checked_list_total(tx, id)?;
        tx.execute(
            "UPDATE shopping_lists SET updated_at=?1 WHERE id=?2",
            params![now, id],
        )
        .map_err(sql_error)?;
        let sync: String = tx
            .query_row(
                "SELECT sync_id FROM shopping_lists WHERE id=?1",
                [id],
                |r| r.get(0),
            )
            .map_err(sql_error)?;
        self.record_snapshot(tx, "shopping_lists", &sync)?;
        Ok(())
    }

    pub(super) fn checked_list_total(conn: &Connection, id: i64) -> Result<i64, String> {
        let mut stmt=conn.prepare("SELECT quantity,unit,estimated_price_cents FROM planned_items WHERE list_id=?1 AND archived=0").map_err(sql_error)?;
        let rows = stmt
            .query_map([id], |r| {
                Ok((
                    r.get::<_, f64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            })
            .map_err(sql_error)?;
        let mut total = 0i64;
        for row in rows {
            let (q, u, p) = row.map_err(sql_error)?;
            let line = crate::calc::checked_line_total_cents(q, Unit::parse(&u)?, p)?;
            total = total
                .checked_add(line)
                .ok_or("Zbroj popisa prelazi dopusteni raspon")?;
            if total > crate::calc::MAX_SAFE_CENTS {
                return Err("Zbroj popisa prelazi podrzani raspon".into());
            }
        }
        Ok(total)
    }

    /// Archives a record that is still active; `missing` says otherwise.
    pub(super) fn archive_active(
        &self,
        entity: LocalEntity,
        sync_id: &str,
        missing: &str,
    ) -> Result<(), String> {
        let active: bool = self
            .conn
            .query_row(
                &format!(
                    "SELECT EXISTS(SELECT 1 FROM {} WHERE sync_id=?1 AND archived=0)",
                    entity.table()
                ),
                [sync_id],
                |r| r.get(0),
            )
            .map_err(sql_error)?;
        if !active {
            return Err(missing.into());
        }
        self.set_record_archived(entity, sync_id, true)
    }

    /// Archives a receipt together with the prices it wrote, in one transaction.
    /// A receipt writes each price at its own time and in its own store
    /// (`write_product`), so those rows are found by time, store, barcode and price.
    /// A receipt saved before prices carried the receipt's time matches nothing and
    /// keeps its prices. A product whose last price came from this receipt gets the
    /// newest price left in its active history, or none.
    pub(super) fn local_archive_receipt(&self, sync_id: &str) -> Result<(), String> {
        let tx = self.conn.unchecked_transaction().map_err(sql_error)?;
        let receipt: Option<(i64, String, String)> = tx
            .query_row(
                "SELECT id,created_at,store_name FROM receipts WHERE sync_id=?1 AND archived=0",
                [sync_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(sql_error)?;
        let Some((receipt_id, created_at, store_name)) = receipt else {
            return Err("Račun nije pronađen ili je već obrisan".into());
        };
        // The price rows carry the store name trimmed.
        let store_name = store_name.trim();
        tx.execute("UPDATE receipts SET archived=1 WHERE id=?1", [receipt_id])
            .map_err(sql_error)?;
        self.record_snapshot(&tx, "receipts", sync_id)?;

        let prices: Vec<(String, String, i64)> = {
            let mut stmt = tx
                .prepare(
                    "SELECT ph.sync_id,ph.product_sync_id,ph.price_cents FROM price_history ph
                     WHERE ph.archived=0 AND ph.recorded_at=?1 AND ph.store_name=?2
                       AND EXISTS(SELECT 1 FROM receipt_items ri WHERE ri.receipt_id=?3
                                  AND ri.barcode=ph.barcode AND ri.unit_price_cents=ph.price_cents)
                     ORDER BY ph.id",
                )
                .map_err(sql_error)?;
            stmt.query_map(params![created_at, store_name, receipt_id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .map_err(sql_error)?
            .collect::<Result<_, _>>()
            .map_err(sql_error)?
        };
        let mut removed: BTreeMap<String, Vec<i64>> = BTreeMap::new();
        for (price_id, product_id, cents) in &prices {
            self.set_archived_in(&tx, "price_history", price_id, true)?;
            if !product_id.is_empty() {
                removed.entry(product_id.clone()).or_default().push(*cents);
            }
        }
        for (product_id, cents) in removed {
            let current: Option<(String, i64, String)> = tx
                .query_row(
                    "SELECT barcode,last_price_cents,last_store_name FROM products WHERE sync_id=?1",
                    [&product_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()
                .map_err(sql_error)?;
            let Some((barcode, last_price, last_store)) = current else {
                continue;
            };
            // A later price (one typed in by hand, say) is not this receipt's to undo.
            if last_store != store_name || !cents.contains(&last_price) {
                continue;
            }
            let (price, store): (i64, String) = tx
                .query_row(
                    "SELECT price_cents,store_name FROM price_history
                     WHERE archived=0 AND (product_sync_id=?1 OR (product_sync_id='' AND barcode=?2))
                     ORDER BY recorded_at DESC, id DESC LIMIT 1",
                    params![product_id, barcode],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(sql_error)?
                .unwrap_or_default();
            if price == last_price && store == last_store {
                continue;
            }
            tx.execute(
                "UPDATE products SET last_price_cents=?1,last_store_name=?2,updated_at=?3 WHERE sync_id=?4",
                params![price, store, Utc::now().to_rfc3339(), product_id],
            )
            .map_err(sql_error)?;
            self.record_snapshot(&tx, "products", &product_id)?;
        }
        tx.commit().map_err(sql_error)
    }

    /// Explicit archive/restore: no physical DELETE, so offline peers retain tombstones.
    pub fn set_record_archived(
        &self,
        entity: LocalEntity,
        sync_id: &str,
        archived: bool,
    ) -> Result<(), String> {
        let table = entity.table();
        let tx = self.conn.unchecked_transaction().map_err(sql_error)?;
        let assignment = if matches!(entity, LocalEntity::Receipt) {
            "archived=?1"
        } else {
            "archived=?1,updated_at=?3"
        };
        let now = Utc::now().to_rfc3339();
        let sql = format!("UPDATE {table} SET {assignment} WHERE sync_id=?2");
        let n = if matches!(entity, LocalEntity::Receipt) {
            tx.execute(&sql, params![archived, sync_id])
        } else {
            tx.execute(&sql, params![archived, sync_id, now])
        }
        .map_err(sql_error)?;
        if n != 1 {
            return Err("Zapis za arhiviranje nije pronadjen".into());
        }
        self.record_snapshot(&tx, table, sync_id)?;
        if matches!(entity, LocalEntity::PlannedItem) {
            let parent = tx
                .query_row(
                    "SELECT list_id FROM planned_items WHERE sync_id=?1",
                    [sync_id],
                    |r| r.get(0),
                )
                .map_err(sql_error)?;
            self.touch_list(&tx, parent, &now)?;
        }
        if matches!(entity, LocalEntity::ReceiptItem) {
            let rid: i64 = tx
                .query_row(
                    "SELECT receipt_id FROM receipt_items WHERE sync_id=?1",
                    [sync_id],
                    |r| r.get(0),
                )
                .map_err(sql_error)?;
            let sum:i64=tx.query_row("SELECT COALESCE(SUM(total_cents),0) FROM receipt_items WHERE receipt_id=?1 AND archived=0",[rid],|r|r.get(0)).map_err(sql_error)?;
            tx.execute("UPDATE receipts SET cart_total_cents=?1,difference_cents=?1-receipt_total_cents WHERE id=?2",params![sum,rid]).map_err(sql_error)?;
            let parent: String = tx
                .query_row("SELECT sync_id FROM receipts WHERE id=?1", [rid], |r| {
                    r.get(0)
                })
                .map_err(sql_error)?;
            self.record_snapshot(&tx, "receipts", &parent)?;
        }
        tx.commit().map_err(sql_error)
    }

    fn record_snapshot(
        &self,
        conn: &Connection,
        entity: &str,
        id: &str,
    ) -> Result<Version, String> {
        self.record_snapshot_on(conn, entity, id, None)
    }

    /// Records a signed version; `channel` places a new record, otherwise the
    /// record keeps the channel of its earlier versions (or its parent list's).
    fn record_snapshot_on(
        &self,
        conn: &Connection,
        entity: &str,
        id: &str,
        channel: Option<&str>,
    ) -> Result<Version, String> {
        let (payload, archived) = snapshot(conn, entity, id)?;
        let channel = if let Some(channel) = channel {
            channel.to_owned()
        } else if entity == "planned_items" {
            let parent:String=conn.query_row("SELECT sl.sync_id FROM planned_items pi JOIN shopping_lists sl ON sl.id=pi.list_id WHERE pi.sync_id=?1",[id],|r|r.get(0)).map_err(sql_error)?;
            self.channel_for(conn, "shopping_lists", &parent)?
        } else {
            self.channel_for(conn, entity, id)?
        };
        let grant = if let Some(list_id) = channel.strip_prefix("list:") {
            conn.query_row("SELECT record_id FROM sync_trust_records WHERE kind='list_grant' AND subject_key=?1 AND target_id=?2 AND permission='write' AND revoked=0
                AND issued_at<=?3 AND (expires_at=0 OR expires_at>=?3) ORDER BY issued_at DESC LIMIT 1",
                params![self.sync_identity().device_public_key,list_id,Utc::now().timestamp()],|r|r.get::<_,String>(0)).optional().map_err(sql_error)?.ok_or("Uredjaj nema write ovlast za popis")?
        } else {
            String::new()
        };
        let version = record_signed_version(
            conn,
            &self.exchange,
            &self.sync_identity().device_public_key,
            &self.identity.key,
            entity,
            id,
            archived,
            &payload,
            &channel,
            &grant,
        )?;
        verify_domain_version_auth(
            conn,
            &self.exchange,
            &self.identity.network_public,
            &version,
            Utc::now().timestamp(),
        )?;
        validate_payload_syntax_only(&version)?;
        Ok(version)
    }

    fn channel_for(&self, conn: &Connection, entity: &str, id: &str) -> Result<String, String> {
        let channel:Option<String>=conn.query_row("SELECT channel FROM record_versions WHERE entity=?1 AND entity_id=?2 AND signature!='' ORDER BY version_id DESC LIMIT 1",params![entity,id],|r|r.get(0)).optional().map_err(sql_error)?;
        Ok(channel.unwrap_or_else(|| format!("private:{}", self.identity.principal)))
    }

    /// Adopts legacy local snapshots as new local versions; never re-signs old author claims.
    pub(super) fn capture_existing(&self, conn: &Connection) -> Result<(), String> {
        for table in ["receipt_items", "price_history"] {
            let ids = string_rows(
                conn,
                &format!(
                    "SELECT CAST(id AS TEXT) FROM {table} WHERE sync_id IS NULL OR sync_id=''"
                ),
            )?;
            for id in ids {
                let stable = stable_id(&self.identity.principal, table, &id);
                conn.execute(
                    &format!("UPDATE {table} SET sync_id=?1 WHERE id=?2"),
                    params![stable, id],
                )
                .map_err(sql_error)?;
            }
        }
        for table in ENTITIES {
            for id in string_rows(conn, &format!("SELECT sync_id FROM {table}"))? {
                let (payload, archived) = snapshot(conn, table, &id)?;
                let latest:Option<(String,bool)>=conn.query_row("SELECT payload,archived FROM record_versions WHERE entity=?1 AND entity_id=?2 AND signature!='' ORDER BY version_id DESC LIMIT 1",params![table,id],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(sql_error)?;
                let unchanged = latest.as_ref().is_some_and(|(old, flag)| {
                    *flag == archived
                        && serde_json::from_str::<serde_json::Value>(old).ok()
                            == serde_json::from_str::<serde_json::Value>(&payload).ok()
                });
                if !unchanged {
                    self.record_snapshot(conn, table, &id)?;
                }
            }
        }
        Ok(())
    }
}

/// Longest store name an item may carry; a guard against pasted text, not a rule of naming.
const MAX_STORE_NAME_CHARS: usize = 80;

fn validate_quantity(quantity: f64) -> Result<(), String> {
    let millis = qty_to_millis(quantity)?;
    if (crate::models::millis_to_qty(millis) - quantity).abs() > 0.0000001 {
        return Err("Kolicina smije imati najvise tri decimale".into());
    }
    Ok(())
}

fn ensure_active(conn: &Connection, table: &str, id: i64) -> Result<(), String> {
    let exists: bool = conn
        .query_row(
            &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE id=?1 AND archived=0)"),
            [id],
            |r| r.get(0),
        )
        .map_err(sql_error)?;
    if !exists {
        return Err("Zapis ne postoji ili je arhiviran".into());
    }
    Ok(())
}

/// What saving a receipt says when its store was removed or never existed. The name
/// the person chose comes first, then the name the removed store still has.
fn removed_store_message(conn: &Connection, store_id: i64, store_name: &str) -> String {
    let name = Some(store_name.trim().to_owned())
        .filter(|n| !n.is_empty())
        .or_else(|| {
            conn.query_row("SELECT name FROM stores WHERE id=?1", [store_id], |r| {
                r.get::<_, String>(0)
            })
            .optional()
            .ok()
            .flatten()
            .map(|n| n.trim().to_owned())
            .filter(|n| !n.is_empty())
        });
    match name {
        Some(name) => format!(
            "Trgovina {name} više nije među tvojim trgovinama. Odaberi drugu trgovinu kupnje."
        ),
        None => "Ta trgovina više nije među tvojim trgovinama. Odaberi drugu trgovinu kupnje."
            .to_owned(),
    }
}

/// The form two store names are compared in.
fn store_name_key(name: &str) -> Result<String, String> {
    if name.trim().is_empty() {
        return Err("Naziv trgovine je prazan".into());
    }
    Ok(name.trim().to_lowercase())
}

fn string_rows(conn: &Connection, sql: &str) -> Result<Vec<String>, String> {
    let mut stmt = conn.prepare(sql).map_err(sql_error)?;
    stmt.query_map([], |r| r.get(0))
        .map_err(sql_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(sql_error)
}

pub(crate) fn local_snapshot_for_pairing(
    conn: &Connection,
    entity: &str,
    id: &str,
) -> Result<(String, bool), String> {
    snapshot(conn, entity, id)
}

fn snapshot(conn: &Connection, entity: &str, id: &str) -> Result<(String, bool), String> {
    // SQLite JSON emits bools explicitly; integer millis and cents have a stable wire representation.
    let sql = match entity {
        "stores" => {
            "SELECT json_object('sync_id',sync_id,'name',name,'location',location,'color',color,'updated_at',updated_at,'archived',json(CASE archived WHEN 0 THEN 'false' ELSE 'true' END)),archived FROM stores WHERE sync_id=?1"
        }
        "products" => {
            "SELECT json_object('sync_id',p.sync_id,'barcode',p.barcode,'name',p.name,'category',p.category,'default_unit',p.default_unit,'last_price_cents',p.last_price_cents,'last_store_name',p.last_store_name,'image_data_url',NULL,'image_hash',NULLIF(p.image_hash,''),'image_mime',(SELECT b.mime FROM content_blobs b WHERE b.hash=p.image_hash),'image_bytes',COALESCE((SELECT b.size_bytes FROM content_blobs b WHERE b.hash=p.image_hash),0),'updated_at',p.updated_at,'archived',json(CASE p.archived WHEN 0 THEN 'false' ELSE 'true' END)),p.archived FROM products p WHERE p.sync_id=?1"
        }
        // A price's store never changes once signed (peers refuse a version that moves
        // it), so the signed store comes first, then the row's own, and only a row never
        // bound to a store looks one up by name.
        "price_history" => {
            "SELECT json_object('sync_id',ph.sync_id,'barcode',ph.barcode,'product_sync_id',COALESCE(NULLIF(ph.product_sync_id,''),p.sync_id),'store_sync_id',COALESCE((SELECT json_extract(v.payload,'$.store_sync_id') FROM record_versions v WHERE v.entity='price_history' AND v.entity_id=ph.sync_id AND v.signature!='' AND v.legacy_imported=0 ORDER BY v.version_id DESC LIMIT 1),NULLIF(ph.store_sync_id,''),(SELECT s.sync_id FROM stores s WHERE s.name=ph.store_name ORDER BY s.id LIMIT 1),''),'store_name',ph.store_name,'price_cents',ph.price_cents,'recorded_at',ph.recorded_at,'updated_at',CASE ph.updated_at WHEN '' THEN ph.recorded_at ELSE ph.updated_at END,'archived',json(CASE ph.archived WHEN 0 THEN 'false' ELSE 'true' END)),ph.archived FROM price_history ph JOIN products p ON p.barcode=ph.barcode WHERE ph.sync_id=?1"
        }
        "receipts" => {
            "SELECT json_object('sync_id',r.sync_id,'store_sync_id',s.sync_id,'store_name',r.store_name,'created_at',r.created_at,'cart_total_cents',r.cart_total_cents,'receipt_total_cents',r.receipt_total_cents,'difference_cents',r.difference_cents,'archived',json(CASE r.archived WHEN 0 THEN 'false' ELSE 'true' END)),r.archived FROM receipts r JOIN stores s ON s.id=r.store_id WHERE r.sync_id=?1"
        }
        "receipt_items" => {
            "SELECT json_object('sync_id',ri.sync_id,'receipt_sync_id',r.sync_id,'barcode',ri.barcode,'name',ri.name,'qty_millis',CAST(ROUND(ri.quantity*1000) AS INTEGER),'unit',ri.unit,'unit_price_cents',ri.unit_price_cents,'total_cents',ri.total_cents,'updated_at',CASE ri.updated_at WHEN '' THEN r.created_at ELSE ri.updated_at END,'archived',json(CASE ri.archived WHEN 0 THEN 'false' ELSE 'true' END)),ri.archived FROM receipt_items ri JOIN receipts r ON r.id=ri.receipt_id WHERE ri.sync_id=?1"
        }
        "shopping_lists" => {
            "SELECT json_object('sync_id',sl.sync_id,'name',sl.name,'store_sync_id',s.sync_id,'store_name',s.name,'updated_at',sl.updated_at,'archived',json(CASE sl.archived WHEN 0 THEN 'false' ELSE 'true' END)),sl.archived FROM shopping_lists sl LEFT JOIN stores s ON s.id=sl.store_id WHERE sl.sync_id=?1"
        }
        "planned_items" => {
            "SELECT json_object('sync_id',pi.sync_id,'list_sync_id',sl.sync_id,'barcode',pi.barcode,'name',pi.name,'qty_millis',CAST(ROUND(pi.quantity*1000) AS INTEGER),'unit',pi.unit,'estimated_price_cents',pi.estimated_price_cents,'checked',json(CASE pi.checked WHEN 0 THEN 'false' ELSE 'true' END),'updated_at',pi.updated_at,'archived',json(CASE pi.archived WHEN 0 THEN 'false' ELSE 'true' END),'store_name',pi.store_name),pi.archived FROM planned_items pi JOIN shopping_lists sl ON sl.id=pi.list_id WHERE pi.sync_id=?1"
        }
        _ => return Err("Nepoznat entitet lokalnog zapisa".into()),
    };
    let (payload, archived): (String, bool) = conn
        .query_row(sql, [id], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(sql_error)?;
    if entity == "receipts" {
        let mut stmt = conn.prepare("SELECT sync_id FROM receipt_items WHERE receipt_id=(SELECT id FROM receipts WHERE sync_id=?1) AND archived=0 ORDER BY sync_id").map_err(sql_error)?;
        let ids = stmt
            .query_map([id], |r| r.get::<_, String>(0))
            .map_err(sql_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(sql_error)?;
        let mut payload: serde_json::Value =
            serde_json::from_str(&payload).map_err(|e| e.to_string())?;
        payload["item_ids"] = serde_json::to_value(ids).map_err(|e| e.to_string())?;
        return Ok((payload.to_string(), archived));
    }
    Ok((payload, archived))
}

#[cfg(test)]
mod tests;

/// An item as it is copied when a list is shared or stops being shared.
struct ItemCopy {
    barcode: Option<String>,
    name: String,
    quantity: f64,
    unit: String,
    price: i64,
    checked: bool,
    store_name: String,
}

fn list_items_for_copy(conn: &Connection, list_id: i64) -> Result<Vec<ItemCopy>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT barcode,name,quantity,unit,estimated_price_cents,checked,store_name FROM planned_items
             WHERE list_id=?1 AND archived=0 ORDER BY id",
        )
        .map_err(sql_error)?;
    let rows = stmt
        .query_map([list_id], |r| {
            Ok(ItemCopy {
                barcode: r.get(0)?,
                name: r.get(1)?,
                quantity: r.get(2)?,
                unit: r.get(3)?,
                price: r.get(4)?,
                checked: r.get(5)?,
                store_name: r.get(6)?,
            })
        })
        .map_err(sql_error)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(sql_error)
}

/// Local setting that remembers which private list a shared list was copied from.
fn origin_key(shared_list_sync_id: &str) -> String {
    format!("shared_list_origin:{shared_list_sync_id}")
}
