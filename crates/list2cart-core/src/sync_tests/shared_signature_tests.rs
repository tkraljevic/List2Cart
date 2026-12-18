//! Release 1 of the shared author's signature: List2Cart takes in, stores, relays and
//! checks a version signed in the shape shared with goCOP and syncnet, keeps checking the
//! old shape by the old rule, and itself still writes only the old shape.

use super::acl_tests::{control_version, grant, member};
use super::*;
use crate::apply::{
    ExportRequest, ProtectedSyncPayload, export_protected_bundle_for_recipient,
    import_protected_bundle, verify_domain_version_auth,
};
use crate::ledger::record_signed_version;
use crate::version_auth::{
    SHARED_SIGNATURE_TAG, SignatureForm, verify_author_signature, verify_version_author,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::Value;
use syncnet::trust::rfc3339_unix::{format_utc, parse_utc};
use syncnet::wire::go_json::go_raw_json_vec;
use syncnet::wire::version_signature::{VersionData, sign_version};

fn vectors() -> Value {
    serde_json::from_str(include_str!(
        "../../testdata/potpis-verzije-zajednicki.json"
    ))
    .unwrap()
}

fn data(v: &Version) -> VersionData<'_> {
    VersionData {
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
    }
}

/// Signs `v` in the shared shape as release 2 will, and tags the signature.
fn sign_shared(v: &mut Version, key: &SigningKey) {
    let (signature, author) = sign_version(key, PROTOCOL_NAME, &data(v)).unwrap();
    assert_eq!(author, v.author_pub_key);
    v.signature = format!("{SHARED_SIGNATURE_TAG}{signature}");
}

#[allow(clippy::too_many_arguments)]
fn shared(
    f: &Fixture,
    seq: u128,
    entity: &str,
    id: &str,
    channel: &str,
    grant_ref: &str,
    payload: String,
    key: &SigningKey,
) -> Version {
    let node = verifying_key_to_base64(&key.verifying_key());
    let mut v = Version {
        version_id: Uuid::from_u128(f.base + seq).to_string(),
        entity: entity.into(),
        entity_id: id.into(),
        node_id: node.clone(),
        supersedes: String::new(),
        archived: false,
        payload,
        created_at: format_utc(f.now),
        schema_version: 1,
        channel: channel.into(),
        author_pub_key: node,
        grant_ref: grant_ref.into(),
        signature: String::new(),
        created_at_unix: f.now,
    };
    sign_shared(&mut v, key);
    v
}

/// The payload with the grant it writes under, as a shared-shape list version carries it.
fn with_grant_field(payload: &str, grant: &str) -> String {
    let mut value: Value = serde_json::from_str(payload).unwrap();
    value["grant_ref"] = Value::from(grant);
    serde_json::to_string(&value).unwrap()
}

fn stored(conn: &Connection, version_id: &str) -> Option<Version> {
    use rusqlite::OptionalExtension;
    conn.query_row(
        "SELECT version_id,entity,entity_id,node_id,supersedes,archived,payload,created_at,schema_version,channel,author_pub_key,grant_ref,signature,created_at_unix
         FROM record_versions WHERE version_id=?1",
        [version_id],
        crate::ledger::read_version_row,
    )
    .optional()
    .unwrap()
}

fn rejected_reason(report: &crate::apply::ApplyReport, v: &Version) -> String {
    report
        .rejected
        .iter()
        .find(|r| r.version_id == v.version_id)
        .unwrap_or_else(|| panic!("{} was not rejected: {report:?}", v.version_id))
        .reason
        .clone()
}

#[test]
fn shared_vectors_verify_and_a_wrong_signature_does_not() {
    let v = vectors();
    let protocol = v["ulaz"]["protokol"].as_str().unwrap();
    let key_a = v["ulaz"]["kljucA"].as_str().unwrap();
    let seed: [u8; 32] = hex::decode(v["ulaz"]["sjemeA"].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap();
    let author = SigningKey::from_bytes(&seed);
    let from_vector = |name: &str| {
        let vector = &v["potpisVerzije"][name];
        let input = |field: &str| vector["ulaz"][field].as_str().unwrap().to_owned();
        Version {
            version_id: input("version_id"),
            entity: input("entity"),
            entity_id: input("entity_id"),
            node_id: input("node_id"),
            supersedes: input("supersedes"),
            archived: vector["ulaz"]["archived"].as_bool().unwrap(),
            payload: input("payload"),
            created_at: input("created_at"),
            schema_version: vector["ulaz"]["schema_version"].as_u64().unwrap() as u32,
            channel: input("channel"),
            author_pub_key: vector["kljucAutora"].as_str().unwrap().into(),
            grant_ref: String::new(),
            signature: format!(
                "{SHARED_SIGNATURE_TAG}{}",
                vector["potpis"].as_str().unwrap()
            ),
            created_at_unix: parse_utc(&input("created_at")).unwrap(),
        }
    };

    for name in [
        "obicna",
        "posebniZnakovi",
        "sadrzajSBrojevimaIBijegovima",
        "razdjelnikUPoljima",
    ] {
        let good = from_vector(name);
        assert_eq!(SignatureForm::of(&good.signature), SignatureForm::Shared);
        let key =
            verify_author_signature(protocol, &good).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(verifying_key_to_base64(&key), key_a, "{name}");
        // The vector's key signs these very bytes.
        assert_eq!(
            sign_version(&author, protocol, &data(&good)).unwrap().0,
            v["potpisVerzije"][name]["potpis"].as_str().unwrap(),
            "{name}"
        );

        // A change in any covered value, another protocol, a wrong or untagged signature.
        let mut wrong = Vec::<(&str, Version)>::new();
        let mut changed = good.clone();
        changed.archived = !changed.archived;
        wrong.push(("archived", changed));
        let mut changed = good.clone();
        changed.entity_id.push('x');
        wrong.push(("entity_id", changed));
        let mut changed = good.clone();
        changed.version_id = "019a2b3c-4d5e-7f00-8000-0000000000ff".into();
        wrong.push(("version_id", changed));
        let mut changed = good.clone();
        changed.supersedes = "019a2b3c-4d5e-7f00-8000-0000000000fe".into();
        wrong.push(("supersedes", changed));
        let mut changed = good.clone();
        changed.channel.push('x');
        wrong.push(("channel", changed));
        let mut changed = good.clone();
        changed.node_id.push('x');
        wrong.push(("node_id", changed));
        let mut changed = good.clone();
        changed.schema_version += 1;
        wrong.push(("schema_version", changed));
        let mut changed = good.clone();
        changed.created_at_unix += 1;
        wrong.push(("created_at_unix", changed));
        let mut changed = good.clone();
        changed.payload = r#"{"drugo":1}"#.into();
        wrong.push(("payload", changed));
        let mut changed = good.clone();
        let mut raw = STANDARD
            .decode(&good.signature[SHARED_SIGNATURE_TAG.len()..])
            .unwrap();
        raw[0] ^= 1;
        changed.signature = format!("{SHARED_SIGNATURE_TAG}{}", STANDARD.encode(raw));
        wrong.push(("signature", changed));
        let mut changed = good.clone();
        changed.signature = good.signature[SHARED_SIGNATURE_TAG.len()..].into();
        wrong.push(("untagged signature", changed));
        for (what, changed) in &wrong {
            assert!(
                verify_author_signature(protocol, changed).is_err(),
                "{name}: {what}"
            );
        }
        assert!(
            verify_author_signature("list2cart", &good).is_err(),
            "{name}: another protocol"
        );
    }

    // List2Cart's binding: a part of a second in `created_at` is not taken in.
    assert!(verify_version_author(protocol, &from_vector("obicna")).is_ok());
    assert!(verify_author_signature(protocol, &from_vector("posebniZnakovi")).is_ok());
    assert!(verify_version_author(protocol, &from_vector("posebniZnakovi")).is_err());
    // The payload is signed through its wire shape, so the spaced payload and its compact
    // wire shape carry the same signature. List2Cart takes only the wire shape.
    let spaced = from_vector("sadrzajSBrojevimaIBijegovima");
    assert!(verify_author_signature(protocol, &spaced).is_ok());
    let err = verify_version_author(protocol, &spaced).unwrap_err();
    assert!(err.contains("obliku sa zice"), "{err}");
    let mut compact = spaced.clone();
    compact.payload =
        String::from_utf8(go_raw_json_vec(spaced.payload.as_bytes()).unwrap()).unwrap();
    assert_ne!(compact.payload, spaced.payload);
    assert_eq!(compact.signature, spaced.signature);
    assert!(verify_version_author(protocol, &compact).is_ok());

    // The shared edge table: the signature check ends as in Go for every edge.
    let plain = from_vector("obicna");
    let mut wrong = Vec::new();
    for edge in v["potpisVerzije"]["rubovi"].as_array().unwrap() {
        let field = |name: &str| edge[name].as_str().unwrap();
        let mut version = plain.clone();
        version.signature = format!("{SHARED_SIGNATURE_TAG}{}", field("potpis"));
        version.author_pub_key = field("kljuc_autora").into();
        let go_valid = field("ishod") == "vrijedi";
        if verify_author_signature(protocol, &version).is_ok() != go_valid {
            wrong.push(field("opis").to_owned());
        }
        // Go takes a signature written with a line break; List2Cart takes only the
        // canonical text, so every node keeps the same row.
        if field("opis").starts_with("potpis_") && go_valid {
            assert!(
                verify_version_author(protocol, &version).is_err(),
                "{}",
                field("opis")
            );
        }
    }
    assert!(wrong.is_empty(), "{wrong:?}");
}

const GOLDEN_KEY_A: &str = "iojj3XQJ8ZX9UtstPLpdcspnCb8dlBIb83SIAbQPb1w=";
const GOLDEN_TIME: i64 = 1_760_000_000;

/// A record in the old shape, byte for byte as syncnet pins it
/// (`wire::vectors::version_signature_binds_all_version_fields`, seed 0x01).
fn golden_old(version_id: &str, signature: &str) -> Version {
    Version {
        version_id: version_id.into(),
        entity: "shopping_lists".into(),
        entity_id: "list-1".into(),
        node_id: GOLDEN_KEY_A.into(),
        supersedes: String::new(),
        archived: false,
        payload: r#"{"name":"Subota"}"#.into(),
        created_at: "2025-10-09T08:53:20Z".into(),
        schema_version: 1,
        channel: "list:list-1".into(),
        author_pub_key: GOLDEN_KEY_A.into(),
        grant_ref: "grant-1".into(),
        signature: signature.into(),
        created_at_unix: GOLDEN_TIME,
    }
}

#[test]
fn old_records_still_verify_by_the_old_rule() {
    let author = SigningKey::from_bytes(&[0x01; 32]);
    // syncnet's golden record, unchanged.
    let syncnet_golden = golden_old(
        "0199c82c-0000-7000-8000-000000000001",
        "+SiCX03oxCKskTFykV1Xt2QcprHLYYRhrmvU0LdvBA8yPwVTG0I9ONbN6h2LsW9sOqyFU1rwVQzfK9GwWUyGBA==",
    );
    // The same record with a UUIDv7 of its own second, so it also meets List2Cart's
    // metadata rules. Its signature is pinned here as fixed bytes.
    let golden = golden_old(
        "0199c82c-c000-7000-8000-000000000001",
        "qCrhZFrIBKuOSj/SigqhX3c59fSL6YVCW/l0jx05MM69fNYzQC0zLQcaw6BDFDmJHV6qIr0pJsm3QrpnXtyrCg==",
    );
    for v in [&syncnet_golden, &golden] {
        assert_eq!(SignatureForm::of(&v.signature), SignatureForm::Old);
        let key = verify_version_author("list2cart", v).unwrap();
        assert_eq!(verifying_key_to_base64(&key), GOLDEN_KEY_A);
        // A tag does not turn an old signature into a shared one.
        let mut tagged = v.clone();
        tagged.signature = format!("{SHARED_SIGNATURE_TAG}{}", v.signature);
        assert!(verify_version_author("list2cart", &tagged).is_err());
        // The old shape covers grant_ref and the text of created_at.
        let mut changed = v.clone();
        changed.grant_ref = "grant-2".into();
        assert!(verify_version_author("list2cart", &changed).is_err());
        let mut changed = v.clone();
        changed.created_at = "2025-10-09T08:53:20+00:00".into();
        assert!(verify_version_author("list2cart", &changed).is_err());
    }
    let resigned = SignedVersionEnvelope {
        version_id: golden.version_id.clone(),
        entity: golden.entity.clone(),
        entity_id: golden.entity_id.clone(),
        node_id: golden.node_id.clone(),
        supersedes: golden.supersedes.clone(),
        archived: golden.archived,
        channel: golden.channel.clone(),
        created_at: golden.created_at.clone(),
        created_at_unix: golden.created_at_unix,
        schema_version: golden.schema_version,
        author_pub_key: String::new(),
        grant_ref: golden.grant_ref.clone(),
        payload: golden.payload.clone(),
        signature: String::new(),
    }
    .sign("list2cart", &author);
    assert_eq!(resigned.signature, golden.signature);

    // The whole rule of a list version: membership and a write grant `grant-1` signed by
    // the network key, at the record's time.
    let db = Database::open_in_memory().unwrap();
    let conn = db.test_connection();
    let root = SigningKey::from_bytes(&[0x10; 32]);
    let f = Fixture {
        network: NetworkKey::from_signing_key("isolated test", root.clone()),
        root,
        now: GOLDEN_TIME + 60,
        created: format_utc(GOLDEN_TIME + 60),
        base: 0,
    };
    let grant_1 = ControlPayload::App(AppControl::ListGrant(
        issue_list_grant(
            &f.network,
            "grant-1",
            "list-1",
            &author.verifying_key(),
            ListPermission::Write,
            "root",
            Validity {
                issued_at: GOLDEN_TIME - 100,
                valid_for_secs: 3600,
            },
        )
        .unwrap(),
    ));
    for ctrl in [member(&f, &author, GOLDEN_TIME - 100), grant_1] {
        store_control_record(conn, &f.network.public, &ctrl, f.now).unwrap();
    }
    let settings = ExchangeSettings::LIST2CART;
    verify_domain_version_auth(conn, &settings, &f.network.public, &golden, f.now).unwrap();
    // syncnet's record names a UUIDv7 about 50 s before its `created_at`, which List2Cart's
    // metadata rule has never taken; the signature itself holds (above).
    assert_eq!(
        verify_domain_version_auth(conn, &settings, &f.network.public, &syncnet_golden, f.now),
        Err("Vrijeme UUIDv7 ne odgovara vremenu verzije".into())
    );
}

#[test]
fn list2cart_still_writes_only_the_old_shape_byte_for_byte() {
    let db = Database::open_in_memory().unwrap();
    let conn = db.test_connection();
    let key = SigningKey::from_bytes(&[11; 32]);
    let node = verifying_key_to_base64(&key.verifying_key());
    for (id, channel, grant) in [
        ("s-1", "private:p", ""),
        ("l-1", "list:l-1", "grant-x"),
        ("c-1", "control", ""),
    ] {
        let v = record_signed_version(
            conn,
            &ExchangeSettings::LIST2CART,
            &node,
            &key,
            "stores",
            id,
            false,
            r#"{"a":1}"#,
            channel,
            grant,
        )
        .unwrap();
        assert_eq!(SignatureForm::of(&v.signature), SignatureForm::Old);
        assert!(!v.signature.contains(':'));
        // The signature is the old shape over exactly these fields (Ed25519 is
        // deterministic), so nothing in what is signed has changed.
        let env = SignedVersionEnvelope {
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
            signature: String::new(),
        };
        assert!(
            env.canonical_signing_bytes("list2cart")
                .starts_with(b"list2cart-ver-v1|[1,\"stores\",")
        );
        assert_eq!(env.sign("list2cart", &key).signature, v.signature);
        // The time is still written by chrono's `to_rfc3339`, not in the shared `Z` form.
        assert!(v.created_at.ends_with("+00:00"), "{}", v.created_at);
        assert_eq!(
            chrono::DateTime::parse_from_rfc3339(&v.created_at)
                .unwrap()
                .timestamp(),
            v.created_at_unix
        );
        assert_eq!(v.grant_ref, grant);
        assert_eq!(v.payload, r#"{"a":1}"#);
        // The row in the ledger is the version as written, and the wire carries the same
        // fields as before.
        assert_eq!(stored(conn, &v.version_id).unwrap(), v);
        let wire = serde_json::to_value(&v).unwrap();
        assert_eq!(
            wire.as_object()
                .unwrap()
                .keys()
                .map(String::as_str)
                .collect::<std::collections::BTreeSet<_>>(),
            std::collections::BTreeSet::from([
                "archived",
                "author_pub_key",
                "channel",
                "created_at",
                "created_at_unix",
                "entity",
                "entity_id",
                "grant_ref",
                "node_id",
                "payload",
                "schema_version",
                "signature",
                "supersedes",
                "version_id",
            ])
        );
        assert_eq!(wire["signature"], Value::from(v.signature.clone()));
        verify_version_author("list2cart", &v).unwrap();
    }
}

fn export(
    f: &Fixture,
    conn: &Connection,
    recipient: &SigningKey,
) -> (
    syncnet::wire::bundle_v2::ProtectedBundleV2,
    ProtectedSyncPayload,
) {
    let bundle = export_protected_bundle_for_recipient(
        conn,
        ExportRequest {
            settings: &ExchangeSettings::LIST2CART,
            floors: &crate::db::compaction_floors(conn).unwrap(),
            local_node_id: "isolated relay",
            sender_sk: &f.root,
            network_pub: &f.network.public,
            recipient_pub: &recipient.verifying_key(),
            peer_frontier: &BTreeMap::new(),
            requested_holes: &[],
            max_bytes: 1 << 20,
            now_unix: f.now,
        },
    )
    .unwrap();
    let (plaintext, _) = bundle.open(PROTOCOL_NAME, recipient).unwrap();
    (bundle, serde_json::from_slice(&plaintext).unwrap())
}

fn recovery_ctx<'a>(
    f: &'a Fixture,
    conn: &'a Connection,
    key: &'a SigningKey,
) -> crate::recovery::RecoveryContext<'a> {
    crate::recovery::RecoveryContext {
        settings: &ExchangeSettings::LIST2CART,
        conn,
        key,
        network: &f.network.public,
        principal: "family-principal",
        now: f.now,
    }
}

/// Controls for a writer and a reader of `list-a`; the writer's membership and grant are in
/// the shared shape, the reader's in the old one.
fn controls(f: &Fixture, writer: &SigningKey, reader: &SigningKey) -> Vec<Version> {
    let json = |ctrl: &ControlPayload| serde_json::to_string(ctrl).unwrap();
    vec![
        shared(
            f,
            1,
            "control",
            "writer-membership",
            "control",
            "",
            json(&member(f, writer, f.now - 20)),
            &f.root,
        ),
        shared(
            f,
            2,
            "control",
            "writer-grant",
            "control",
            "",
            json(&grant(
                f,
                writer,
                "grant-s",
                "list-a",
                ListPermission::Write,
            )),
            &f.root,
        ),
        control_version(
            f,
            3,
            "reader-membership",
            &member(f, reader, f.now - 20),
            &f.root,
        ),
        control_version(
            f,
            4,
            "reader-grant",
            &grant(f, reader, "reader-a", "list-a", ListPermission::Read),
            &f.root,
        ),
    ]
}

#[test]
fn shared_versions_are_stored_and_relayed_with_the_signature_untouched() {
    let source = Database::open_in_memory().unwrap();
    let delta_destination = Database::open_in_memory().unwrap();
    let snapshot_destination = Database::open_in_memory().unwrap();
    let f = Fixture::new();
    let writer = SigningKey::from_bytes(&[121; 32]);
    let reader = SigningKey::from_bytes(&[122; 32]);
    let controls = controls(&f, &writer, &reader);
    let report = f.apply(source.test_connection(), &controls).unwrap();
    assert!(report.rejected.is_empty(), "{:?}", report.rejected);

    // A list in the shared shape, then an item first in the old shape and then superseded
    // by a version in the shared shape.
    let list = shared(
        &f,
        50,
        "shopping_lists",
        "list-a",
        "list:list-a",
        "grant-s",
        with_grant_field(&f.list(0, "list-a").payload, "grant-s"),
        &writer,
    );
    let old_item = super::acl_tests::with_grant(f.item(51, false), &writer, "grant-s");
    assert_eq!(SignatureForm::of(&old_item.signature), SignatureForm::Old);
    let mut new_item = shared(
        &f,
        52,
        "planned_items",
        "item-1",
        "list:list-a",
        "grant-s",
        with_grant_field(&f.item(0, true).payload, "grant-s"),
        &writer,
    );
    new_item.supersedes = old_item.version_id.clone();
    sign_shared(&mut new_item, &writer);
    let domains = vec![list.clone(), old_item.clone(), new_item.clone()];
    // The page covers the writer's whole stream, so the source has no open hole.
    let covered = BTreeMap::from([(
        crate::ledger::frontier_key(&list.node_id, &list.channel),
        crate::ledger::VersionRange {
            from_id: String::new(),
            to_id: new_item.version_id.clone(),
        },
    )]);
    let key = f.network.public_b64();
    let report = apply_remote_versions(
        source.test_connection(),
        ApplyContext {
            settings: &ExchangeSettings::LIST2CART,
            network_pub: &f.network.public,
            peer_key: &key,
            recipient_b64: Some(&key),
            now_unix: f.now,
        },
        &domains,
        &BTreeMap::new(),
        &covered,
    )
    .unwrap();
    assert!(report.rejected.is_empty(), "{:?}", report.rejected);
    assert_eq!(report.applied_versions, 3);
    assert_eq!(
        state(source.test_connection()),
        ("Kruh".into(), true, false)
    );
    let all: Vec<Version> = controls.iter().chain(&domains).cloned().collect();
    for v in &all {
        assert_eq!(
            stored(source.test_connection(), &v.version_id).as_ref(),
            Some(v),
            "stored as received"
        );
    }

    // Delta with proofs to a family reader.
    let (bundle, payload) = export(&f, source.test_connection(), &reader);
    let sent: BTreeMap<_, _> = payload
        .batch
        .versions
        .iter()
        .map(|v| (v.version_id.clone(), v.clone()))
        .collect();
    for v in [&controls[0], &controls[1], &list, &old_item, &new_item] {
        assert_eq!(sent.get(&v.version_id), Some(v), "sent untouched");
    }
    let report = import_protected_bundle(
        delta_destination.test_connection(),
        &ExchangeSettings::LIST2CART,
        &reader,
        &f.network.public,
        "family-principal",
        &bundle,
        f.now,
    )
    .unwrap();
    assert!(report.rejected.is_empty(), "{:?}", report.rejected);
    for v in [&controls[0], &controls[1], &list, &old_item, &new_item] {
        assert_eq!(
            stored(delta_destination.test_connection(), &v.version_id).as_ref(),
            Some(v)
        );
    }
    assert_eq!(
        state(delta_destination.test_connection()),
        ("Kruh".into(), true, false)
    );
    // The same copy again is no conflict.
    let replay = import_protected_bundle(
        delta_destination.test_connection(),
        &ExchangeSettings::LIST2CART,
        &reader,
        &f.network.public,
        "family-principal",
        &bundle,
        f.now,
    )
    .unwrap();
    assert!(replay.rejected.is_empty(), "{:?}", replay.rejected);
    assert_eq!(replay.applied_versions, 0);

    // A snapshot to a family reader.
    for ctrl in [
        member(&f, &reader, f.now - 20),
        grant(&f, &reader, "reader-a", "list-a", ListPermission::Read),
    ] {
        store_control_record(
            snapshot_destination.test_connection(),
            &f.network.public,
            &ctrl,
            f.now,
        )
        .unwrap();
    }
    let peer = verifying_key_to_base64(&reader.verifying_key());
    let manifest =
        crate::recovery::start_family(recovery_ctx(&f, source.test_connection(), &f.root), &peer)
            .unwrap();
    let mut offset = 0;
    for _ in 0..20 {
        let page = crate::recovery::export_page(
            recovery_ctx(&f, source.test_connection(), &f.root),
            &manifest.snapshot_id,
            &peer,
            offset,
            1 << 20,
        )
        .unwrap();
        let progress = crate::recovery::import_page(
            recovery_ctx(&f, snapshot_destination.test_connection(), &reader),
            &page,
        )
        .unwrap();
        offset = progress.next_offset;
        if progress.complete {
            break;
        }
    }
    for v in [&controls[0], &controls[1], &list, &old_item, &new_item] {
        assert_eq!(
            stored(snapshot_destination.test_connection(), &v.version_id).as_ref(),
            Some(v)
        );
    }
    assert_eq!(
        state(snapshot_destination.test_connection()),
        ("Kruh".into(), true, false)
    );
}

#[test]
fn shared_versions_with_unbound_or_wrong_fields_are_refused() {
    let db = Database::open_in_memory().unwrap();
    let conn = db.test_connection();
    let f = Fixture::new();
    let writer = SigningKey::from_bytes(&[123; 32]);
    let reader = SigningKey::from_bytes(&[124; 32]);
    let report = f.apply(conn, &controls(&f, &writer, &reader)).unwrap();
    assert!(report.rejected.is_empty(), "{:?}", report.rejected);
    let list_payload = with_grant_field(&f.list(0, "list-a").payload, "grant-s");
    let good = |seq| {
        shared(
            &f,
            seq,
            "shopping_lists",
            "list-a",
            "list:list-a",
            "grant-s",
            list_payload.clone(),
            &writer,
        )
    };
    let resigned = |mut v: Version| {
        sign_shared(&mut v, &writer);
        v
    };

    let mut cases = Vec::<(&str, Version, &str)>::new();
    let mut v = good(60);
    v.signature = v.signature[SHARED_SIGNATURE_TAG.len()..].into();
    cases.push(("untagged", v, "Neispravan potpis autora"));
    let mut v = good(61);
    let raw = STANDARD
        .decode(&v.signature[SHARED_SIGNATURE_TAG.len()..])
        .unwrap();
    let mut flipped = raw.clone();
    flipped[10] ^= 0x40;
    v.signature = format!("{SHARED_SIGNATURE_TAG}{}", STANDARD.encode(flipped));
    cases.push(("wrong signature", v, "Neispravan potpis autora"));
    let mut v = good(62);
    v.signature = format!("{SHARED_SIGNATURE_TAG}@@@");
    cases.push(("not base64", v, "Neispravan potpis autora"));
    let mut v = good(63);
    v.signature.push('\n');
    cases.push(("line break", v, "kanonski"));
    let mut v = good(64);
    v.created_at = format!("{}.5Z", &v.created_at[..v.created_at.len() - 1]);
    cases.push(("part of a second", resigned(v), "created_at"));
    let mut v = good(65);
    v.created_at = chrono::DateTime::from_timestamp(f.now, 0)
        .unwrap()
        .to_rfc3339();
    cases.push(("+00:00", resigned(v), "created_at"));
    let mut v = good(66);
    v.created_at = chrono::DateTime::from_timestamp(f.now, 0)
        .unwrap()
        .with_timezone(&chrono::FixedOffset::east_opt(14 * 3600).unwrap())
        .to_rfc3339();
    cases.push(("+14:00", resigned(v), "created_at"));
    let mut v = good(67);
    v.created_at_unix += 1;
    cases.push(("created_at_unix", resigned(v), "Neispravni metapodaci"));
    let mut v = good(68);
    v.payload = "nije json".into();
    cases.push(("payload not JSON", v, "Neispravan potpis autora"));
    let mut v = good(69);
    v.grant_ref = "reader-a".into();
    cases.push(("grant_ref swapped", v, "grant_ref"));
    let mut v = good(70);
    v.payload = f.list(0, "list-a").payload;
    cases.push(("no grant in payload", resigned(v), "grant_ref"));
    let mut v = good(71);
    v.payload = format!(
        "{}{}",
        &list_payload[..list_payload.len() - 1],
        r#","grant_ref":"grant-s"}"#
    );
    cases.push(("grant twice in payload", resigned(v), "grant_ref"));
    // A relay changes only the spelling of the payload: the signature still holds, since
    // it covers the wire shape, but the copy is not in that shape and is refused.
    let mut v = good(73);
    v.payload = v.payload.replacen(',', ", ", 1);
    assert!(verify_author_signature(PROTOCOL_NAME, &v).is_ok());
    cases.push(("payload with a space", v, "obliku sa zice"));
    let mut named: Value = serde_json::from_str(&list_payload).unwrap();
    named["name"] = Value::from("Kruh & <mlijeko>");
    let named = serde_json::to_string(&named).unwrap();
    let wire = String::from_utf8(go_raw_json_vec(named.as_bytes()).unwrap()).unwrap();
    assert!(wire.contains(r"Kruh \u0026 \u003cmlijeko\u003e"), "{wire}");
    let escaped = shared(
        &f,
        74,
        "shopping_lists",
        "list-a",
        "list:list-a",
        "grant-s",
        wire,
        &writer,
    );
    let mut unescaped = escaped.clone();
    unescaped.payload = named;
    assert!(verify_author_signature(PROTOCOL_NAME, &unescaped).is_ok());
    cases.push((
        "payload with < unescaped",
        unescaped.clone(),
        "obliku sa zice",
    ));
    let mut v = shared(
        &f,
        72,
        "shopping_lists",
        "private-list",
        "private:family-principal",
        "grant-s",
        f.list(0, "private-list").payload,
        &f.root,
    );
    cases.push(("grant outside a list", v.clone(), "grant_ref"));
    v.grant_ref.clear();
    sign_shared(&mut v, &f.root);
    let private_ok = v;

    let versions: Vec<Version> = cases.iter().map(|(_, v, _)| v.clone()).collect();
    let report = f.apply(conn, &versions).unwrap();
    for (what, v, reason) in &cases {
        let got = rejected_reason(&report, v);
        assert!(got.contains(reason), "{what}: {got}");
        assert!(stored(conn, &v.version_id).is_none(), "{what}");
    }
    let report = f.apply(conn, std::slice::from_ref(&private_ok)).unwrap();
    assert!(report.rejected.is_empty(), "{:?}", report.rejected);
    // The very version in the wire shape is taken in, and the copy a relay spelled
    // otherwise does not replace it.
    let report = f.apply(conn, std::slice::from_ref(&escaped)).unwrap();
    assert!(report.rejected.is_empty(), "{:?}", report.rejected);
    let report = f.apply(conn, std::slice::from_ref(&unescaped)).unwrap();
    assert!(!report.rejected.is_empty());
    assert_eq!(stored(conn, &escaped.version_id).as_ref(), Some(&escaped));

    // The same version_id once in the old shape and once in the shared one is a conflict,
    // and so is a second copy whose grant_ref or created_at a relay changed.
    let first = good(80);
    let report = f.apply(conn, std::slice::from_ref(&first)).unwrap();
    assert!(report.rejected.is_empty(), "{:?}", report.rejected);
    let old_shape = super::acl_tests::with_grant(first.clone(), &writer, "grant-s");
    assert_eq!(SignatureForm::of(&old_shape.signature), SignatureForm::Old);
    let mut other_grant = first.clone();
    other_grant.grant_ref = "reader-a".into();
    let mut other_time = first.clone();
    other_time.created_at = chrono::DateTime::from_timestamp(f.now, 0)
        .unwrap()
        .to_rfc3339();
    for (what, copy) in [
        ("old shape", old_shape),
        ("grant_ref", other_grant),
        ("created_at", other_time),
    ] {
        let report = f.apply(conn, &[copy]).unwrap();
        assert_eq!(
            rejected_reason(&report, &first),
            "Sukob sadrzaja za isti version_id",
            "{what}"
        );
        assert_eq!(stored(conn, &first.version_id).as_ref(), Some(&first));
    }
}
