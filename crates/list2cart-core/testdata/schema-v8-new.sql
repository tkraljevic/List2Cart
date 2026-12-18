-- table sqlite_sequence on sqlite_sequence
CREATE TABLE sqlite_sequence(name,seq);
-- table receipts on receipts
CREATE TABLE receipts (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    sync_id TEXT NOT NULL UNIQUE,
                    store_id INTEGER NOT NULL,
                    store_name TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    cart_total_cents INTEGER NOT NULL,
                    receipt_total_cents INTEGER NOT NULL,
                    difference_cents INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0, store_sync_id TEXT NOT NULL DEFAULT '',
                    FOREIGN KEY (store_id) REFERENCES stores(id)
                );
-- index sqlite_autoindex_receipts_1 on receipts
-- table receipt_items on receipt_items
CREATE TABLE receipt_items (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    receipt_id INTEGER NOT NULL,
                    barcode TEXT NOT NULL,
                    name TEXT NOT NULL,
                    quantity REAL NOT NULL,
                    unit TEXT NOT NULL,
                    unit_price_cents INTEGER NOT NULL,
                    total_cents INTEGER NOT NULL, sync_id TEXT, receipt_sync_id TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '', archived INTEGER NOT NULL DEFAULT 0,
                    FOREIGN KEY (receipt_id) REFERENCES receipts(id) ON DELETE CASCADE
                );
-- table shopping_lists on shopping_lists
CREATE TABLE shopping_lists (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    sync_id TEXT NOT NULL UNIQUE,
                    name TEXT NOT NULL,
                    store_id INTEGER,
                    updated_at TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0, store_sync_id TEXT,
                    FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE SET NULL
                );
-- index sqlite_autoindex_shopping_lists_1 on shopping_lists
-- table planned_items on planned_items
CREATE TABLE planned_items (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    sync_id TEXT NOT NULL UNIQUE,
                    list_id INTEGER NOT NULL,
                    barcode TEXT,
                    name TEXT NOT NULL,
                    quantity REAL NOT NULL,
                    unit TEXT NOT NULL,
                    estimated_price_cents INTEGER NOT NULL DEFAULT 0,
                    checked INTEGER NOT NULL DEFAULT 0,
                    updated_at TEXT NOT NULL, list_sync_id TEXT NOT NULL DEFAULT '', archived INTEGER NOT NULL DEFAULT 0, store_name TEXT NOT NULL DEFAULT '',
                    FOREIGN KEY (list_id) REFERENCES shopping_lists(id) ON DELETE CASCADE
                );
-- index sqlite_autoindex_planned_items_1 on planned_items
-- table settings on settings
CREATE TABLE settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );
-- index sqlite_autoindex_settings_1 on settings
-- table record_versions on record_versions
CREATE TABLE record_versions (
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
        , author_pub_key TEXT NOT NULL DEFAULT '', grant_ref TEXT NOT NULL DEFAULT '', signature TEXT NOT NULL DEFAULT '', created_at_unix INTEGER NOT NULL DEFAULT 0, applied_at TEXT NOT NULL DEFAULT '', legacy_imported INTEGER NOT NULL DEFAULT 0);
-- index sqlite_autoindex_record_versions_1 on record_versions
-- index idx_versions_entity on record_versions
CREATE INDEX idx_versions_entity
            ON record_versions(entity, entity_id, version_id);
-- index idx_versions_node on record_versions
CREATE INDEX idx_versions_node
            ON record_versions(node_id, channel, version_id);
-- table network_members on network_members
CREATE TABLE network_members (
            peer_id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            role TEXT NOT NULL,
            sas_code TEXT NOT NULL,
            channels TEXT NOT NULL,
            shared_lists TEXT NOT NULL DEFAULT '*',
            added_at TEXT NOT NULL
        );
-- index sqlite_autoindex_network_members_1 on network_members
-- table schema_migrations on schema_migrations
CREATE TABLE schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL
        );
-- index idx_receipt_items_sync_id on receipt_items
CREATE UNIQUE INDEX idx_receipt_items_sync_id
            ON receipt_items(sync_id);
-- index idx_planned_items_list_sync on planned_items
CREATE INDEX idx_planned_items_list_sync
            ON planned_items(list_sync_id);
-- index idx_receipt_items_receipt_sync on receipt_items
CREATE INDEX idx_receipt_items_receipt_sync
            ON receipt_items(receipt_sync_id);
-- table sync_trust_records on sync_trust_records
CREATE TABLE sync_trust_records (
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
-- index sqlite_autoindex_sync_trust_records_1 on sync_trust_records
-- index idx_trust_subject on sync_trust_records
CREATE INDEX idx_trust_subject
            ON sync_trust_records(subject_key, kind, target_id);
-- table sync_peer_state on sync_peer_state
CREATE TABLE sync_peer_state (
            peer_key TEXT NOT NULL,
            author_node_id TEXT NOT NULL,
            channel TEXT NOT NULL,
            acked_version_id TEXT NOT NULL DEFAULT '',
            highest_seen_id TEXT NOT NULL DEFAULT '',
            rejected_min_id TEXT NOT NULL DEFAULT '',
            rejected_max_id TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (peer_key, author_node_id, channel)
        );
-- index sqlite_autoindex_sync_peer_state_1 on sync_peer_state
-- table sync_holes on sync_holes
CREATE TABLE sync_holes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            author_node_id TEXT NOT NULL,
            channel TEXT NOT NULL,
            from_version_id TEXT NOT NULL,
            to_version_id TEXT NOT NULL,
            UNIQUE(author_node_id, channel, from_version_id, to_version_id)
        );
-- index sqlite_autoindex_sync_holes_1 on sync_holes
-- index idx_sync_holes_author_channel on sync_holes
CREATE INDEX idx_sync_holes_author_channel
            ON sync_holes(author_node_id, channel);
-- table pending_projections on pending_projections
CREATE TABLE pending_projections (
            version_id TEXT PRIMARY KEY,
            entity TEXT NOT NULL,
            entity_id TEXT NOT NULL,
            parent_entity TEXT NOT NULL,
            parent_sync_id TEXT NOT NULL,
            payload TEXT NOT NULL
        );
-- index sqlite_autoindex_pending_projections_1 on pending_projections
-- index idx_pending_parent on pending_projections
CREATE INDEX idx_pending_parent
            ON pending_projections(parent_entity, parent_sync_id);
-- table stores on stores
CREATE TABLE "stores" (
                id INTEGER PRIMARY KEY AUTOINCREMENT, sync_id TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL, location TEXT NOT NULL DEFAULT '',
                color TEXT NOT NULL DEFAULT '#1768D1', updated_at TEXT NOT NULL,
                archived INTEGER NOT NULL DEFAULT 0);
-- index sqlite_autoindex_stores_1 on stores
-- table products on products
CREATE TABLE "products" (
                barcode TEXT NOT NULL, sync_id TEXT NOT NULL PRIMARY KEY,
                name TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'Opce',
                default_unit TEXT NOT NULL DEFAULT 'kom', last_price_cents INTEGER NOT NULL DEFAULT 0,
                last_store_name TEXT NOT NULL DEFAULT '', image_data_url TEXT,
                updated_at TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0, image_hash TEXT NOT NULL DEFAULT '');
-- index sqlite_autoindex_products_1 on products
-- table price_history on price_history
CREATE TABLE "price_history" (
                id INTEGER PRIMARY KEY AUTOINCREMENT, barcode TEXT NOT NULL,
                store_name TEXT NOT NULL, price_cents INTEGER NOT NULL, recorded_at TEXT NOT NULL,
                sync_id TEXT UNIQUE, store_sync_id TEXT NOT NULL DEFAULT '',
                product_sync_id TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '',
                archived INTEGER NOT NULL DEFAULT 0);
-- index sqlite_autoindex_price_history_1 on price_history
-- index idx_stores_name on stores
CREATE INDEX idx_stores_name ON stores(name COLLATE NOCASE);
-- index idx_products_barcode on products
CREATE INDEX idx_products_barcode ON products(barcode);
-- index idx_price_history_product on price_history
CREATE INDEX idx_price_history_product ON price_history(product_sync_id);
-- table sync_snapshot_sessions on sync_snapshot_sessions
CREATE TABLE sync_snapshot_sessions (
                direction TEXT NOT NULL CHECK(direction IN ('in','out')),
                snapshot_id TEXT NOT NULL, peer_key TEXT NOT NULL, manifest TEXT NOT NULL,
                next_offset INTEGER NOT NULL DEFAULT 0, complete INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY(direction,snapshot_id,peer_key));
-- index sqlite_autoindex_sync_snapshot_sessions_1 on sync_snapshot_sessions
-- table sync_snapshot_items on sync_snapshot_items
CREATE TABLE sync_snapshot_items (
                direction TEXT NOT NULL, snapshot_id TEXT NOT NULL, peer_key TEXT NOT NULL,
                ordinal INTEGER NOT NULL, version_json TEXT NOT NULL,
                PRIMARY KEY(direction,snapshot_id,peer_key,ordinal),
                FOREIGN KEY(direction,snapshot_id,peer_key) REFERENCES sync_snapshot_sessions(direction,snapshot_id,peer_key) ON DELETE CASCADE);
-- index sqlite_autoindex_sync_snapshot_items_1 on sync_snapshot_items
-- table sync_backfill_revisions on sync_backfill_revisions
CREATE TABLE sync_backfill_revisions(channel TEXT PRIMARY KEY,revision TEXT NOT NULL);
-- index sqlite_autoindex_sync_backfill_revisions_1 on sync_backfill_revisions
-- table sync_backfill_ack on sync_backfill_ack
CREATE TABLE sync_backfill_ack(peer_key TEXT NOT NULL,channel TEXT NOT NULL,revision TEXT NOT NULL,PRIMARY KEY(peer_key,channel));
-- index sqlite_autoindex_sync_backfill_ack_1 on sync_backfill_ack
-- table content_blobs on content_blobs
CREATE TABLE content_blobs (
                hash TEXT PRIMARY KEY,
                mime TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                data BLOB,
                source TEXT NOT NULL DEFAULT 'local',
                created_at TEXT NOT NULL
            );
-- index sqlite_autoindex_content_blobs_1 on content_blobs
-- table content_refs on content_refs
CREATE TABLE content_refs (
                hash TEXT NOT NULL,
                entity TEXT NOT NULL,
                entity_id TEXT NOT NULL,
                channel TEXT NOT NULL DEFAULT '',
                PRIMARY KEY (hash, entity, entity_id)
            );
-- index sqlite_autoindex_content_refs_1 on content_refs
-- index idx_content_refs_entity on content_refs
CREATE INDEX idx_content_refs_entity ON content_refs(entity, entity_id);
-- table content_wants on content_wants
CREATE TABLE content_wants (
                hash TEXT PRIMARY KEY,
                mime TEXT NOT NULL,
                expected_bytes INTEGER NOT NULL DEFAULT 0,
                channel TEXT NOT NULL DEFAULT '',
                requested_at TEXT NOT NULL DEFAULT ''
            );
-- index sqlite_autoindex_content_wants_1 on content_wants
