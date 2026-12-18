//! Tables of the exchange: the version ledger, the trust cache, peer state,
//! holes, children waiting for a parent, snapshots, backfill marks and the
//! content store. List2Cart's domain tables are not here.
//!
//! The steps keep List2Cart's schema versions, so an existing database runs
//! the same statements as before and new and upgraded databases end with the
//! same schema. Step 1 is the base the ledger creates on every start. The
//! numbered migrations run the other steps in their own transaction, after
//! their domain part.

use crate::migrations::add_column_if_missing;
use rusqlite::{Connection, params};
use uuid::Uuid;

/// The exchange part of schema `version`. Versions without one do nothing.
pub(crate) fn migrate_exchange_schema(conn: &Connection, version: i64) -> Result<(), String> {
    match version {
        1 => conn
            .execute_batch(
                "
        CREATE TABLE IF NOT EXISTS record_versions (
            version_id TEXT PRIMARY KEY,
            entity TEXT NOT NULL,
            entity_id TEXT NOT NULL,
            node_id TEXT NOT NULL,
            supersedes TEXT NOT NULL DEFAULT '',
            archived INTEGER NOT NULL DEFAULT 0,
            payload TEXT NOT NULL,
            created_at TEXT NOT NULL,
            schema_version INTEGER NOT NULL DEFAULT 1,
            channel TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_versions_entity
            ON record_versions(entity, entity_id, version_id);
        CREATE INDEX IF NOT EXISTS idx_versions_node
            ON record_versions(node_id, channel, version_id);
        ",
            )
            .map_err(|e| format!("Greska inicijalizacije knjige verzija: {e}")),
        2 => signed_ledger(conn),
        4 => conn
            .execute_batch("
            CREATE TABLE sync_snapshot_sessions (
                direction TEXT NOT NULL CHECK(direction IN ('in','out')),
                snapshot_id TEXT NOT NULL, peer_key TEXT NOT NULL, manifest TEXT NOT NULL,
                next_offset INTEGER NOT NULL DEFAULT 0, complete INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY(direction,snapshot_id,peer_key));
            CREATE TABLE sync_snapshot_items (
                direction TEXT NOT NULL, snapshot_id TEXT NOT NULL, peer_key TEXT NOT NULL,
                ordinal INTEGER NOT NULL, version_json TEXT NOT NULL,
                PRIMARY KEY(direction,snapshot_id,peer_key,ordinal),
                FOREIGN KEY(direction,snapshot_id,peer_key) REFERENCES sync_snapshot_sessions(direction,snapshot_id,peer_key) ON DELETE CASCADE);
        ")
            .map_err(|e| format!("Greska migracije snapshot oporavka: {e}")),
        5 => backfill_marks(conn),
        6 => {
            conn.execute_batch("UPDATE sync_trust_records SET permission=CASE WHEN json_valid(raw_json) THEN CASE COALESCE(json_extract(raw_json,'$.data.vrsta'),json_extract(raw_json,'$.data.kind')) WHEN 'list_grant' THEN 'list_grant' WHEN 'ovlast' THEN 'ovlast' WHEN 'membership' THEN 'membership' WHEN 'clanstvo' THEN 'membership' ELSE 'legacy_key' END ELSE 'legacy_key' END WHERE kind='revocation';").map_err(|e|e.to_string())?;
            conn.execute_batch("UPDATE sync_trust_records AS r SET permission='legacy_key' WHERE r.kind='revocation' AND r.permission='list_grant' AND EXISTS(SELECT 1 FROM sync_trust_records t WHERE t.record_id=r.target_id AND (t.kind!='list_grant' OR t.subject_key!=r.subject_key));").map_err(|e|e.to_string())?;
            crate::acl::apply_revocation_flags(conn, true)
        }
        7 => conn
            .execute_batch(
                "
            CREATE TABLE IF NOT EXISTS content_blobs (
                hash TEXT PRIMARY KEY,
                mime TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                data BLOB,
                source TEXT NOT NULL DEFAULT 'local',
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS content_refs (
                hash TEXT NOT NULL,
                entity TEXT NOT NULL,
                entity_id TEXT NOT NULL,
                channel TEXT NOT NULL DEFAULT '',
                PRIMARY KEY (hash, entity, entity_id)
            );
            CREATE INDEX IF NOT EXISTS idx_content_refs_entity ON content_refs(entity, entity_id);
            CREATE TABLE IF NOT EXISTS content_wants (
                hash TEXT PRIMARY KEY,
                mime TEXT NOT NULL,
                expected_bytes INTEGER NOT NULL DEFAULT 0,
                channel TEXT NOT NULL DEFAULT '',
                requested_at TEXT NOT NULL DEFAULT ''
            );
            ",
            )
            .map_err(|e| format!("Greska migracije spremista sadrzaja: {e}")),
        _ => Ok(()),
    }
}

/// Version 2: signed versions, the trust cache, peer state, holes and
/// children waiting for a parent.
fn signed_ledger(conn: &Connection) -> Result<(), String> {
    add_column_if_missing(
        conn,
        "record_versions",
        "author_pub_key",
        "TEXT NOT NULL DEFAULT ''",
    )?;
    add_column_if_missing(
        conn,
        "record_versions",
        "grant_ref",
        "TEXT NOT NULL DEFAULT ''",
    )?;
    add_column_if_missing(
        conn,
        "record_versions",
        "signature",
        "TEXT NOT NULL DEFAULT ''",
    )?;
    add_column_if_missing(
        conn,
        "record_versions",
        "created_at_unix",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    add_column_if_missing(
        conn,
        "record_versions",
        "applied_at",
        "TEXT NOT NULL DEFAULT ''",
    )?;
    add_column_if_missing(
        conn,
        "record_versions",
        "legacy_imported",
        "INTEGER NOT NULL DEFAULT 0",
    )?;

    // Backfill created_at_unix and legacy_imported on existing unsigned record_versions
    {
        let mut stmt = conn
            .prepare(
                "SELECT version_id, created_at, signature
                 FROM record_versions
                 WHERE created_at_unix = 0",
            )
            .map_err(|e| format!("Greska citanja record_versions za migraciju: {e}"))?;
        let rows: Vec<(String, String, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(|e| format!("Greska mapiranja record_versions: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Greska retka record_versions: {e}"))?;

        for (vid, created_at, signature) in rows {
            let unix = chrono::DateTime::parse_from_rfc3339(&created_at)
                .map(|dt| dt.timestamp())
                .unwrap_or(0);
            let legacy = i32::from(signature.is_empty());
            conn.execute(
                "UPDATE record_versions SET created_at_unix = ?1, legacy_imported = ?2 WHERE version_id = ?3",
                params![unix, legacy, vid],
            )
            .map_err(|e| format!("Greska azuriranja record_versions: {e}"))?;
        }
    }

    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS sync_trust_records (
            record_id TEXT PRIMARY KEY,
            kind TEXT NOT NULL,
            subject_key TEXT NOT NULL,
            target_id TEXT NOT NULL,
            permission TEXT NOT NULL,
            issued_at INTEGER NOT NULL,
            expires_at INTEGER NOT NULL,
            revoked INTEGER NOT NULL DEFAULT 0,
            raw_json TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_trust_subject
            ON sync_trust_records(subject_key, kind, target_id);

        CREATE TABLE IF NOT EXISTS sync_peer_state (
            peer_key TEXT NOT NULL,
            author_node_id TEXT NOT NULL,
            channel TEXT NOT NULL,
            acked_version_id TEXT NOT NULL DEFAULT '',
            highest_seen_id TEXT NOT NULL DEFAULT '',
            rejected_min_id TEXT NOT NULL DEFAULT '',
            rejected_max_id TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (peer_key, author_node_id, channel)
        );

        CREATE TABLE IF NOT EXISTS sync_holes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            author_node_id TEXT NOT NULL,
            channel TEXT NOT NULL,
            from_version_id TEXT NOT NULL,
            to_version_id TEXT NOT NULL,
            UNIQUE(author_node_id, channel, from_version_id, to_version_id)
        );
        CREATE INDEX IF NOT EXISTS idx_sync_holes_author_channel
            ON sync_holes(author_node_id, channel);

        CREATE TABLE IF NOT EXISTS pending_projections (
            version_id TEXT PRIMARY KEY,
            entity TEXT NOT NULL,
            entity_id TEXT NOT NULL,
            parent_entity TEXT NOT NULL,
            parent_sync_id TEXT NOT NULL,
            payload TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pending_parent
            ON pending_projections(parent_entity, parent_sync_id);
        ",
    )
    .map_err(|e| format!("Greska kreiranja indeksa i sync tablica: {e}"))
}

/// Version 5: backfill marks per channel.
fn backfill_marks(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("
            CREATE TABLE sync_backfill_revisions(channel TEXT PRIMARY KEY,revision TEXT NOT NULL);
            CREATE TABLE sync_backfill_ack(peer_key TEXT NOT NULL,channel TEXT NOT NULL,revision TEXT NOT NULL,PRIMARY KEY(peer_key,channel));
        ").map_err(|e|format!("Greska migracije naknadnih dopuna: {e}"))?;
    // An upgraded database may already contain previously unannounced late
    // arrivals. Force one replay of its signed channels, once at migration.
    let channels: Vec<String> = {
        let mut stmt=conn.prepare("SELECT DISTINCT channel FROM record_versions WHERE signature!='' AND legacy_imported=0").map_err(|e|e.to_string())?;
        stmt.query_map([], |r| r.get(0))
            .map_err(|e| e.to_string())?
            .collect::<Result<_, _>>()
            .map_err(|e| e.to_string())?
    };
    for channel in channels {
        conn.execute(
            "INSERT INTO sync_backfill_revisions(channel,revision) VALUES(?1,?2)",
            params![channel, Uuid::new_v4().to_string()],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}
