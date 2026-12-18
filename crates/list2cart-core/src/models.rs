use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::borrow::Cow;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Unit {
    Kom,
    Kg,
    G,
    L,
    Ml,
}

impl Unit {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Kom => "kom",
            Self::Kg => "kg",
            Self::G => "g",
            Self::L => "l",
            Self::Ml => "ml",
        }
    }

    pub fn parse(s: &str) -> Result<Self, String> {
        match s.trim().to_lowercase().as_str() {
            "kom" => Ok(Self::Kom),
            "kg" => Ok(Self::Kg),
            "g" => Ok(Self::G),
            "l" => Ok(Self::L),
            "ml" => Ok(Self::Ml),
            other => Err(format!("Nepoznata mjerna jedinica: {other}")),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Store {
    pub id: i64,
    pub sync_id: String,
    pub name: String,
    pub location: String,
    pub color: String,
    pub item_count: i64,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Product {
    pub barcode: String,
    pub sync_id: String,
    pub name: String,
    pub category: String,
    pub default_unit: Unit,
    pub last_price_cents: i64,
    pub last_store_name: String,
    pub image_data_url: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StorePrice {
    pub store_name: String,
    pub price_cents: i64,
    pub updated_at: String,
    pub is_cheapest: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CartItem {
    pub id: String,
    pub barcode: String,
    pub name: String,
    pub quantity: f64,
    pub unit: Unit,
    pub unit_price_cents: i64,
    pub total_cents: i64,
    pub image_data_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReceiptVerification {
    pub cart_total_cents: i64,
    pub receipt_total_cents: i64,
    pub difference_cents: i64,
    pub is_matched: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReceiptSummary {
    pub id: i64,
    pub sync_id: String,
    pub store_id: i64,
    pub store_name: String,
    pub created_at: String,
    pub items: Vec<CartItem>,
    pub cart_total_cents: i64,
    pub receipt_total_cents: i64,
    pub difference_cents: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlannedItem {
    pub id: i64,
    pub sync_id: String,
    pub list_id: i64,
    pub barcode: Option<String>,
    pub name: String,
    pub quantity: f64,
    pub unit: Unit,
    pub estimated_price_cents: i64,
    pub checked: bool,
    pub updated_at: String,
    /// The store the estimated price holds for; empty when the item names none.
    #[serde(default)]
    pub store_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShoppingList {
    pub id: i64,
    pub sync_id: String,
    pub name: String,
    pub store_id: Option<i64>,
    pub store_name: Option<String>,
    pub items: Vec<PlannedItem>,
    pub total_estimated_cents: i64,
    pub updated_at: String,
    /// Seen and edited by every member of the network, family members included.
    #[serde(default)]
    pub shared: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OnlineProductInfo {
    pub barcode: String,
    pub name: String,
    pub brand: Option<String>,
    pub image_url: Option<String>,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PocketBaseConfig {
    pub url: String,
    pub auth_token: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncReport {
    pub pushed_stores: usize,
    pub pushed_products: usize,
    pub pushed_receipts: usize,
    pub pulled_stores: usize,
    pub pulled_products: usize,
    pub synced_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncBundle {
    pub version: u32,
    pub exported_at: String,
    #[serde(default)]
    pub source_node_id: String,
    #[serde(default)]
    pub network_name: String,
    #[serde(default)]
    pub role: Option<crate::ledger::PeerRole>,
    #[serde(default)]
    pub sas_code: Option<String>,
    #[serde(default)]
    pub shared_lists: Option<String>,
    pub stores: Vec<Store>,
    pub products: Vec<Product>,
    #[serde(default)]
    pub receipts: Vec<ReceiptSummary>,
    pub lists: Vec<ShoppingList>,
    #[serde(default)]
    pub frontier: std::collections::BTreeMap<String, String>,
    #[serde(default)]
    pub versions: Vec<crate::ledger::Version>,
}

pub fn qty_to_millis(qty: f64) -> Result<i64, String> {
    if !qty.is_finite() || qty <= 0.0 {
        return Err("Kolicina mora biti konacan pozitivan broj".to_owned());
    }
    let millis = (qty * 1000.0).round();
    if millis <= 0.0 || millis > 1_000_000_000_000.0 {
        return Err("Kolicina je izvan dopustenog raspona".to_owned());
    }
    Ok(millis as i64)
}

pub fn millis_to_qty(millis: i64) -> f64 {
    (millis as f64) / 1000.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoreSyncPayload {
    pub sync_id: String,
    pub name: String,
    pub location: String,
    pub color: String,
    pub updated_at: String,
    #[serde(default)]
    pub archived: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProductSyncPayload {
    pub sync_id: String,
    pub barcode: String,
    pub name: String,
    pub category: String,
    pub default_unit: Unit,
    pub last_price_cents: i64,
    pub last_store_name: String,
    pub image_data_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_mime: Option<String>,
    #[serde(default)]
    pub image_bytes: usize,
    pub updated_at: String,
    #[serde(default)]
    pub archived: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PriceHistorySyncPayload {
    pub sync_id: String,
    pub barcode: String,
    pub product_sync_id: String,
    pub store_sync_id: String,
    pub store_name: String,
    pub price_cents: i64,
    pub recorded_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub archived: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReceiptSyncPayload {
    #[serde(default)]
    pub item_ids: Option<Vec<String>>,
    pub sync_id: String,
    pub store_sync_id: String,
    pub store_name: String,
    pub created_at: String,
    pub cart_total_cents: i64,
    pub receipt_total_cents: i64,
    pub difference_cents: i64,
    #[serde(default)]
    pub archived: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReceiptItemSyncPayload {
    pub sync_id: String,
    pub receipt_sync_id: String,
    pub barcode: String,
    pub name: String,
    pub qty_millis: i64,
    pub unit: Unit,
    pub unit_price_cents: i64,
    pub total_cents: i64,
    pub updated_at: String,
    #[serde(default)]
    pub archived: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShoppingListSyncPayload {
    pub sync_id: String,
    pub name: String,
    pub store_sync_id: Option<String>,
    pub store_name: Option<String>,
    pub updated_at: String,
    #[serde(default)]
    pub archived: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlannedItemSyncPayload {
    pub sync_id: String,
    pub list_sync_id: String,
    pub barcode: Option<String>,
    pub name: String,
    pub qty_millis: i64,
    pub unit: Unit,
    pub estimated_price_cents: i64,
    pub checked: bool,
    pub updated_at: String,
    #[serde(default)]
    pub archived: bool,
    /// Absent in versions written before items had a store; read as none.
    #[serde(default)]
    pub store_name: String,
}

/// List2Cart's own control records, carried in `ControlRecord::App`.
#[derive(Debug, Clone)]
pub enum AppControl {
    MemberRole(crate::acl_types::MemberRoleRecord),
    ListGrant(crate::acl_types::ListGrant),
}

/// A control record as List2Cart stores and sends it: `{"control_kind", "data"}`.
pub type ControlPayload = crate::control::ControlRecord<AppControl>;

mod envelope {
    use serde::{Deserialize, Serialize};
    use std::borrow::Cow;

    /// The envelope as it has always been written. It keeps the old name and
    /// the old order of kinds, so the JSON and the error messages stay the same.
    #[derive(Serialize, Deserialize)]
    #[serde(tag = "control_kind", content = "data", rename_all = "snake_case")]
    pub(super) enum ControlPayload<'a> {
        Ovlast(Cow<'a, syncnet::trust::Ovlast>),
        Membership(Cow<'a, syncnet::trust::Membership>),
        MemberRole(Cow<'a, crate::acl_types::MemberRoleRecord>),
        ListGrant(Cow<'a, crate::acl_types::ListGrant>),
        Revocation(Cow<'a, syncnet::trust::Revocation>),
    }
}

impl Serialize for ControlPayload {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use envelope::ControlPayload as Envelope;
        match self {
            Self::Ovlast(o) => Envelope::Ovlast(Cow::Borrowed(o)),
            Self::Membership(m) => Envelope::Membership(Cow::Borrowed(m)),
            Self::Revocation(r) => Envelope::Revocation(Cow::Borrowed(r)),
            Self::App(AppControl::MemberRole(r)) => Envelope::MemberRole(Cow::Borrowed(r)),
            Self::App(AppControl::ListGrant(g)) => Envelope::ListGrant(Cow::Borrowed(g)),
        }
        .serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for ControlPayload {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        use envelope::ControlPayload as Envelope;
        Ok(match Envelope::deserialize(deserializer)? {
            Envelope::Ovlast(o) => Self::Ovlast(o.into_owned()),
            Envelope::Membership(m) => Self::Membership(m.into_owned()),
            Envelope::Revocation(r) => Self::Revocation(r.into_owned()),
            Envelope::MemberRole(r) => Self::App(AppControl::MemberRole(r.into_owned())),
            Envelope::ListGrant(g) => Self::App(AppControl::ListGrant(g.into_owned())),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::acl_types::{ListPermission, MemberRole, MemberRoleRecord, issue_list_grant};
    use ed25519_dalek::SigningKey;
    use syncnet::trust::{NetworkKey, Revocation, Validity};

    // Written by the code before the control kinds were split into general and
    // List2Cart's own. Stored control records and the wire carry exactly this.
    const OVLAST: &str = r#"{"control_kind":"ovlast","data":{"network":"iojj3XQJ8ZX9UtstPLpdcspnCb8dlBIb83SIAbQPb1w=","deviceId":"admin","deviceKey":"gTl3Dqh9F19Wo1Rmw0x+zMuNipG07jeiXfYPW4/Js5Q=","issuedBy":"root","issuedAt":"2023-11-14T22:13:20Z","expiresAt":"2023-11-15T00:13:20Z","signature":"2LglkA1uooYfuyyT1SFTJJit2j1SweOWSf3Hh0ibxF/bKBgQWcHPBp4i4D6mp592/RLLvfhFBdglZU5hAm3+Ag=="}}"#;
    const MEMBERSHIP: &str = r#"{"control_kind":"membership","data":{"network":"iojj3XQJ8ZX9UtstPLpdcspnCb8dlBIb83SIAbQPb1w=","deviceId":"phone","deviceKey":"7UkoxijRwsbq6QM4kFmVYSlZJzpcY/k2NsFGFKyHN9E=","issuedBy":"root","issuedAt":"2023-11-14T22:13:20Z","expiresAt":"2023-11-14T23:13:20Z","signature":"b4XMvi7vLmd4AJUS0ygiIE0XTNxjKhHFUNFDnVlZ5IgAWr15/eRSw9LXQxyeRssBN8RoF5e367Bk6UvjgwlaDg=="}}"#;
    const MEMBER_ROLE: &str = r#"{"control_kind":"member_role","data":{"network":"iojj3XQJ8ZX9UtstPLpdcspnCb8dlBIb83SIAbQPb1w=","deviceId":"phone","deviceKey":"7UkoxijRwsbq6QM4kFmVYSlZJzpcY/k2NsFGFKyHN9E=","role":"family_member","principalId":"family-principal","issuedBy":"admin","issuedAt":1700000000,"expiresAt":1700003600,"signature":"GdwVLRzeIwSIkbs3zuZWpbCbpI2N0Mpnlc8DXwfLHow9wwa1Aqt20KfUtdyH48UEX7XsviouSi33bs+IboCSDA==","admitter":{"network":"iojj3XQJ8ZX9UtstPLpdcspnCb8dlBIb83SIAbQPb1w=","deviceId":"admin","deviceKey":"gTl3Dqh9F19Wo1Rmw0x+zMuNipG07jeiXfYPW4/Js5Q=","issuedBy":"root","issuedAt":"2023-11-14T22:13:20Z","expiresAt":"2023-11-15T00:13:20Z","signature":"2LglkA1uooYfuyyT1SFTJJit2j1SweOWSf3Hh0ibxF/bKBgQWcHPBp4i4D6mp592/RLLvfhFBdglZU5hAm3+Ag=="}}}"#;
    const LIST_GRANT: &str = r#"{"control_kind":"list_grant","data":{"network":"iojj3XQJ8ZX9UtstPLpdcspnCb8dlBIb83SIAbQPb1w=","grantId":"grant-1","listSyncId":"list-1","recipientPubKey":"7UkoxijRwsbq6QM4kFmVYSlZJzpcY/k2NsFGFKyHN9E=","permission":"write","issuedBy":"root","issuedAt":1700000000,"expiresAt":1700003600,"signature":"7Fv+BFeI+SZnbXcbXEZZGvTnEzpzS7qkIKmlv+m/5CpMRJx7nTuL8/5pZRNZLjuV2kXiebuws/f8w/ijY5X3Ag=="}}"#;
    const REVOCATION: &str = r#"{"control_kind":"revocation","data":{"id":"membership:7UkoxijRwsbq6QM4kFmVYSlZJzpcY/k2NsFGFKyHN9E=:1700000100:4312424ea1fc7629","vrsta":"membership","nodeId":"phone","publicKey":"7UkoxijRwsbq6QM4kFmVYSlZJzpcY/k2NsFGFKyHN9E=","issuedAt":"2023-11-14T22:15:00Z","opozvanoAt":"2023-11-14T22:15:00Z","opozvao":"root","potpisnik":"iojj3XQJ8ZX9UtstPLpdcspnCb8dlBIb83SIAbQPb1w=","potpis":"a+TiABZzziNJCgGql/EaCFiBghzWCcSVuLPK3pxaBgyWopKwlXScVB9rYesdLTTvt83B3znLMwW9cJDID08eBg=="}}"#;

    fn one_of_each() -> Vec<ControlPayload> {
        let root = SigningKey::from_bytes(&[1; 32]);
        let admin = SigningKey::from_bytes(&[2; 32]);
        let device = SigningKey::from_bytes(&[3; 32]);
        let network = NetworkKey::from_signing_key("test", root.clone());
        let validity = Validity {
            issued_at: 1_700_000_000,
            valid_for_secs: 3600,
        };
        let ovlast = network
            .issue_ovlast("admin", &admin.verifying_key(), "root", 1_700_000_000, 7200)
            .unwrap();
        vec![
            ControlPayload::Ovlast(ovlast.clone()),
            ControlPayload::Membership(
                network
                    .admit_member("phone", &device.verifying_key(), "root", validity)
                    .unwrap(),
            ),
            ControlPayload::App(AppControl::MemberRole(
                MemberRoleRecord::admit_as(
                    &admin,
                    ovlast,
                    "phone",
                    &device.verifying_key(),
                    MemberRole::FamilyMember,
                    "family-principal",
                    validity,
                )
                .unwrap(),
            )),
            ControlPayload::App(AppControl::ListGrant(
                issue_list_grant(
                    &network,
                    "grant-1",
                    "list-1",
                    &device.verifying_key(),
                    ListPermission::Write,
                    "root",
                    validity,
                )
                .unwrap(),
            )),
            ControlPayload::Revocation(
                Revocation {
                    id: String::new(),
                    kind: "membership".into(),
                    target_id: "phone".into(),
                    public_key: syncnet::identity::public_key_to_base64(
                        device.verifying_key().as_bytes(),
                    ),
                    issued_at: 1_700_000_100,
                    issued_at_nanos: 0,
                    revoked_at: 1_700_000_100,
                    revoked_at_nanos: 0,
                    revoked_by: "root".into(),
                    signer_key: String::new(),
                    signature: String::new(),
                }
                .sign(&root),
            ),
        ]
    }

    fn kind(ctrl: &ControlPayload) -> &'static str {
        match ctrl {
            ControlPayload::Ovlast(_) => "ovlast",
            ControlPayload::Membership(_) => "membership",
            ControlPayload::Revocation(_) => "revocation",
            ControlPayload::App(AppControl::MemberRole(_)) => "member_role",
            ControlPayload::App(AppControl::ListGrant(_)) => "list_grant",
        }
    }

    #[test]
    fn control_envelope_is_written_as_before() {
        let expected = [OVLAST, MEMBERSHIP, MEMBER_ROLE, LIST_GRANT, REVOCATION];
        for (ctrl, json) in one_of_each().iter().zip(expected) {
            assert_eq!(serde_json::to_string(ctrl).unwrap(), json);
        }
    }

    #[test]
    fn control_envelope_is_read_as_before() {
        for (json, expected) in [
            (OVLAST, "ovlast"),
            (MEMBERSHIP, "membership"),
            (MEMBER_ROLE, "member_role"),
            (LIST_GRANT, "list_grant"),
            (REVOCATION, "revocation"),
        ] {
            let ctrl: ControlPayload = serde_json::from_str(json).unwrap();
            assert_eq!(kind(&ctrl), expected);
            assert_eq!(serde_json::to_string(&ctrl).unwrap(), json);
        }
    }

    /// The enum as it was before the split, copied as it was.
    mod before {
        #[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
        #[serde(tag = "control_kind", content = "data", rename_all = "snake_case")]
        pub enum ControlPayload {
            Ovlast(syncnet::trust::Ovlast),
            Membership(syncnet::trust::Membership),
            MemberRole(crate::acl_types::MemberRoleRecord),
            ListGrant(crate::acl_types::ListGrant),
            Revocation(syncnet::trust::Revocation),
        }
    }

    /// Unusual input is accepted or refused as before, with the same message.
    #[test]
    fn control_envelope_reads_odd_input_as_before() {
        let mut inputs: Vec<String> = [
            "null",
            "{}",
            "[]",
            r#"{"control_kind":"ovlast","data":{}}"#,
            r#"{"control_kind":"ovlast","data":null}"#,
            r#"{"control_kind":0,"data":{}}"#,
            r#"{"control_kind":"Ovlast","data":{}}"#,
            r#"{"control_kind":"member_role","data":{"role":5}}"#,
            r#"{"control_kind":"ovlast","control_kind":"membership","data":{}}"#,
        ]
        .map(String::from)
        .to_vec();
        for json in [OVLAST, MEMBERSHIP, MEMBER_ROLE, LIST_GRANT, REVOCATION] {
            let kind = &json[r#"{"control_kind":""#.len()..json.find(r#"","data":"#).unwrap()];
            let data = &json[json.find(r#""data":"#).unwrap() + r#""data":"#.len()..json.len() - 1];
            inputs.push(format!(r#"{{"data":{data},"control_kind":"{kind}"}}"#));
            inputs.push(format!(
                r#"{{"control_kind":"{kind}","extra":1,"data":{data}}}"#
            ));
            inputs.push(format!(r#"["{kind}",{data}]"#));
            inputs.push(format!(
                r#"{{"control_kind":"{kind}","data":{data},"data":{data}}}"#
            ));
            for other in [
                "ovlast",
                "membership",
                "member_role",
                "list_grant",
                "revocation",
            ] {
                inputs.push(format!(r#"{{"control_kind":"{other}","data":{data}}}"#));
            }
        }
        for json in inputs {
            let now = serde_json::from_str::<ControlPayload>(&json)
                .map(|ctrl| serde_json::to_string(&ctrl).unwrap())
                .map_err(|e| e.to_string());
            let then = serde_json::from_str::<before::ControlPayload>(&json)
                .map(|ctrl| serde_json::to_string(&ctrl).unwrap())
                .map_err(|e| e.to_string());
            assert_eq!(now, then, "{json}");
        }
    }

    #[test]
    fn control_envelope_errors_read_as_before() {
        for (json, error) in [
            (
                r#"{"control_kind":"nope","data":{}}"#,
                "unknown variant `nope`, expected one of `ovlast`, `membership`, `member_role`, `list_grant`, `revocation` at line 1 column 22",
            ),
            (
                r#"{"control_kind":"ovlast"}"#,
                "missing field `data` at line 1 column 25",
            ),
            (
                r#"{"data":{}}"#,
                "missing field `control_kind` at line 1 column 11",
            ),
            (
                "7",
                "invalid type: integer `7`, expected adjacently tagged enum ControlPayload at line 1 column 1",
            ),
        ] {
            let err = serde_json::from_str::<ControlPayload>(json).unwrap_err();
            assert_eq!(err.to_string(), error);
        }
    }
}
