import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  CartItem,
  LedgerStats,
  NetworkMember,
  OnlineProductInfo,
  PeerRole,
  PlannedItem,
  Product,
  ReceiptSummary,
  ReceiptVerification,
  ShoppingList,
  Store,
  StorePrice,
  SyncReport,
  Unit,
} from "./types";

const isTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export interface PriceSource {chain:string;label:string;url:string;price_date:string;branch_key?:string;postal_code?:string|null;}
export interface RetailProduct {name:string;barcode:string|null;brand:string;package:string;price_cents:number;special_price_cents?:number|null;unit_price_cents?:number|null;unit_basis?:string|null;}
export interface RetailResults {source:PriceSource;fetched_at:string;products:RetailProduct[];total_matches:number;}
/** A branch chosen once; the app finds its price list for the current day. */
export interface HomeBranch {chain:string;branch_key:string;label:string;}
export interface BranchSearch {chain:string;branch_label:string;results:RetailResults|null;error:string|null;}
export interface ChainSources {chain:string;sources:PriceSource[];error:string|null;}
export async function retailAllSources():Promise<ChainSources[]> {
  if (!isTauri()) return [];
  return invoke<ChainSources[]>("retail_all_sources");
}
export async function retailHomeBranches():Promise<HomeBranch[]> {
  if (!isTauri()) return [];
  return invoke<HomeBranch[]>("retail_home_branches");
}
export async function setRetailHomeBranches(sourceUrls:string[]):Promise<HomeBranch[]> {
  return invoke<HomeBranch[]>("set_retail_home_branches",{sourceUrls});
}
export async function removeRetailHomeBranch(chain:string):Promise<HomeBranch[]> {
  return invoke<HomeBranch[]>("remove_retail_home_branch",{chain});
}
export async function retailSearchHome(query:string,chains:string[]|null):Promise<BranchSearch[]> {
  if (!isTauri()) return [];
  return invoke<BranchSearch[]>("retail_search_home",{query,chains});
}

export interface IdentityConflict {
  entity: "stores" | "products";
  value: string;
  sync_ids: string[];
}

export async function identityConflicts(): Promise<IdentityConflict[]> {
  if (!isTauri()) return [];
  return invoke<IdentityConflict[]>("identity_conflicts");
}

export async function resolveIdentityConflict(group: IdentityConflict, keepId: string): Promise<void> {
  return invoke<void>("resolve_identity_conflict", { entity: group.entity, keepId, expectedIds: group.sync_ids });
}

export function formatCents(cents: number): string {
  if (!Number.isSafeInteger(cents)) return "—";
  const value = BigInt(cents < 0 ? -cents : cents);
  return `${cents < 0 ? "-" : ""}${value / 100n},${(value % 100n).toString().padStart(2, "0")} €`;
}

/**
 * Euros as people type them ("12,49", "1.234,56", "3.49") in cents. Empty is 0;
 * null means it is no amount: a minus, letters or more than two decimals.
 */
export function parseEuroCents(raw: string): number | null {
  let text = raw.replace(/[\s€]/g, "");
  if (!text) return 0;
  // With a decimal comma, dots only group thousands.
  if (text.includes(",")) text = text.replace(/\.(?=\d{3}(?:\D|$))/g, "").replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const cents = Math.round(Number(text) * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}

export function calcLineCents(qty: number, unit: Unit, priceCents: number): number {
  const millis = Math.round(qty * 1000);
  if (!Number.isFinite(qty) || millis <= 0 || millis > 1_000_000_000_000
    || Math.abs(millis / 1000 - qty) > 0.0000001
    || !Number.isSafeInteger(priceCents) || priceCents < 0) return 0;
  const denominator = unit === "g" || unit === "ml" ? 1_000_000n : 1000n;
  const cents = (BigInt(millis) * BigInt(priceCents) + denominator / 2n) / denominator;
  return cents <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cents) : 0;
}

export async function listStores(): Promise<Store[]> {
  if (!isTauri()) {
    return [
      { id: 1, sync_id: "s1", name: "Super Konzum", location: "Zagreb", color: "#DC2626", item_count: 12, updated_at: "" },
      { id: 2, sync_id: "s2", name: "Kaufland", location: "Zagreb", color: "#1768D1", item_count: 8, updated_at: "" },
      { id: 3, sync_id: "s3", name: "Lidl", location: "Zagreb", color: "#D97706", item_count: 5, updated_at: "" },
    ];
  }
  return invoke<Store[]>("list_stores");
}

export async function addStore(name: string, location: string, color: string): Promise<Store> {
  return invoke<Store>("add_store", { name, location, color });
}

/** Removes a store from the user's stores; its receipts keep its name. */
export async function archiveStore(syncId: string): Promise<void> {
  return invoke<void>("archive_store", { syncId });
}

/** Removes a saved receipt from the receipts and the spending total, on every own device. */
export async function archiveReceipt(syncId: string): Promise<void> {
  return invoke<void>("archive_receipt", { syncId });
}

export async function listProducts(search?: string): Promise<Product[]> {
  if (!isTauri()) return [];
  return invoke<Product[]>("list_products", { search: search || null });
}

export async function getProduct(barcode: string): Promise<Product | null> {
  if (!isTauri()) return null;
  return invoke<Product | null>("get_product", { barcode });
}

export async function getProductStorePrices(barcode: string): Promise<StorePrice[]> {
  if (!isTauri()) return [];
  return invoke<StorePrice[]>("get_product_store_prices", { barcode });
}

export async function upsertProduct(params: {
  barcode: string;
  name: string;
  category: string;
  defaultUnit: Unit;
  priceCents: number;
  storeName: string;
  imageDataUrl?: string | null;
}): Promise<Product> {
  return invoke<Product>("upsert_product", {
    barcode: params.barcode,
    name: params.name,
    category: params.category,
    defaultUnit: params.defaultUnit,
    priceCents: params.priceCents,
    storeName: params.storeName,
    imageDataUrl: params.imageDataUrl ?? null,
  });
}

export async function verifyReceipt(
  cartTotalCents: number,
  receiptTotalCents: number,
): Promise<ReceiptVerification> {
  if (!isTauri()) {
    const diff = cartTotalCents - receiptTotalCents;
    return { cart_total_cents: cartTotalCents, receipt_total_cents: receiptTotalCents, difference_cents: diff, is_matched: diff === 0 };
  }
  return invoke<ReceiptVerification>("verify_receipt", { cartTotalCents, receiptTotalCents });
}

export async function saveReceipt(
  storeId: number,
  storeName: string,
  items: CartItem[],
  receiptTotalCents: number,
): Promise<ReceiptSummary> {
  return invoke<ReceiptSummary>("save_receipt", {
    storeId,
    storeName,
    items,
    receiptTotalCents,
  });
}

export async function listReceipts(): Promise<ReceiptSummary[]> {
  if (!isTauri()) return [];
  return invoke<ReceiptSummary[]>("list_receipts");
}

export async function incompleteReceiptCount(): Promise<number> {
  if (!isTauri()) return 0;
  return invoke<number>("incomplete_receipt_count");
}

export async function exportReceiptXlsx(receipt: ReceiptSummary): Promise<string> {
  return invoke<string>("export_receipt_xlsx", { receipt });
}

/** Saves the given receipts in one workbook (summary, receipts, items); returns its path. */
export async function exportReceiptsXlsx(receiptIds: number[], selection: string): Promise<string> {
  const exportedOn = new Intl.DateTimeFormat("hr-HR").format(new Date());
  return invoke<string>("export_receipts_xlsx", { receiptIds, selection, exportedOn });
}

/** Saves a shopping list as an Excel table; returns where the file was saved. */
export async function exportListXlsx(listId: number): Promise<string> {
  const exportedOn = new Intl.DateTimeFormat("hr-HR").format(new Date());
  return invoke<string>("export_list_xlsx", { listId, exportedOn });
}

export async function listShoppingLists(): Promise<ShoppingList[]> {
  if (!isTauri()) return [];
  return invoke<ShoppingList[]>("list_shopping_lists");
}

/** A shared list is seen and edited by every member of the network, family included. */
export async function createShoppingList(name: string, storeId?: number | null, shared = false): Promise<ShoppingList> {
  return invoke<ShoppingList>("create_shopping_list", { name, storeId: storeId ?? null, shared });
}

/** Deletes a list on every device; a shared one only from the device that manages the network. */
export async function deleteShoppingList(listId: number): Promise<void> {
  return invoke<void>("delete_shopping_list", { listId });
}

/** Shares a private list (a shared copy, the original archived) or stops sharing it. */
export async function setListShared(listId: number, shared: boolean): Promise<ShoppingList> {
  return invoke<ShoppingList>("set_list_shared", { listId, shared });
}

export async function addPlannedItem(params: {
  listId: number;
  barcode?: string | null;
  name: string;
  quantity: number;
  unit: Unit;
  estimatedPriceCents: number;
  /** The store the price holds for; leave out when the item names none. */
  storeName?: string | null;
}): Promise<PlannedItem> {
  return invoke<PlannedItem>("add_planned_item", {
    listId: params.listId,
    barcode: params.barcode ?? null,
    name: params.name,
    quantity: params.quantity,
    unit: params.unit,
    estimatedPriceCents: params.estimatedPriceCents,
    storeName: params.storeName?.trim() || null,
  });
}

/** Changes an item's quantity, unit, estimated price and store. */
export async function updatePlannedItem(params: {
  itemId: number;
  quantity: number;
  unit: Unit;
  estimatedPriceCents: number;
  storeName: string;
}): Promise<void> {
  return invoke<void>("update_planned_item", { ...params, storeName: params.storeName.trim() || null });
}

export async function togglePlannedItem(itemId: number, checked: boolean): Promise<void> {
  return invoke<void>("toggle_planned_item", { itemId, checked });
}

export async function removePlannedItem(itemSyncId: string): Promise<void> {
  return invoke<void>("remove_planned_item", { itemSyncId });
}

export async function lookupBarcodeOnline(barcode: string): Promise<OnlineProductInfo | null> {
  return invoke<OnlineProductInfo | null>("lookup_barcode_online", { barcode });
}

export async function getPocketbaseUrl(): Promise<string | null> {
  if (!isTauri()) return null;
  return invoke<string | null>("get_pocketbase_url");
}

export async function savePocketbaseUrl(url: string): Promise<void> {
  return invoke<void>("save_pocketbase_url", { url });
}

export async function syncPocketbase(url: string, authToken?: string | null): Promise<SyncReport> {
  return invoke<SyncReport>("sync_pocketbase", { url, authToken: authToken ?? null });
}

export async function exportSyncBundleJson(
  role: PeerRole = "own_device",
  sharedLists?: string | null,
): Promise<string> {
  return invoke<string>("export_sync_bundle_json", {
    role,
    sharedLists: sharedLists ?? null,
  });
}

export async function importSyncBundleJson(jsonStr: string): Promise<[number, number, number]> {
  return invoke<[number, number, number]>("import_sync_bundle_json", { jsonStr });
}

export async function saveSyncPackage(json: string, familyOnly: boolean): Promise<string | null> {
  if (!isTauri()) return null;
  return invoke<string>("save_sync_bundle_file", {jsonStr:json,familyOnly});
}

export interface SyncIdentity {
  device_public_key: string;
  network_public_key: string;
  principal_id: string;
}

export async function getSyncIdentity(): Promise<SyncIdentity | null> {
  if (!isTauri()) return null;
  return invoke<SyncIdentity>("get_sync_identity");
}

export async function createSyncRequest(peer: string): Promise<unknown> {
  return invoke("create_sync_request", { peer });
}

export async function createSyncReply(request: unknown, maxBytes?: number): Promise<string> {
  return invoke<string>("create_sync_reply", { request, maxBytes: maxBytes ?? null });
}

export async function receiveSyncPage(bundleJson: string): Promise<unknown> {
  return invoke("receive_sync_page", { bundleJson });
}

export async function getLedgerStats(): Promise<LedgerStats> {
  if (!isTauri()) {
    return {
      node_id: "l2c-dev01",
      network_name: "Obiteljska mreža",
      total_versions: 8,
      unique_records: 5,
      tombstones: 0,
      frontier_nodes: 1,
      db_size_bytes: 32768,
    };
  }
  return invoke<LedgerStats>("get_ledger_stats");
}

export async function runLedgerCompact(): Promise<number> {
  if (!isTauri()) return 0;
  return invoke<number>("run_ledger_compact");
}

export async function setNetworkName(name: string): Promise<string> {
  if (!isTauri()) return name;
  return invoke<string>("set_network_name", { name });
}

export async function newSasCode(): Promise<string> {
  if (!isTauri()) return "482-915";
  return invoke<string>("new_sas_code");
}

export async function listNetworkMembers(): Promise<NetworkMember[]> {
  if (!isTauri()) return [];
  return invoke<NetworkMember[]>("list_network_members");
}

export async function addNetworkMember(params: {
  name: string;
  role: PeerRole;
  sasCode: string;
  sharedLists: string;
}): Promise<NetworkMember> {
  return invoke<NetworkMember>("add_network_member", {
    name: params.name,
    role: params.role,
    sasCode: params.sasCode,
    sharedLists: params.sharedLists,
  });
}

export async function removeNetworkMember(peerId: string): Promise<void> {
  return invoke<void>("remove_network_member", { peerId });
}

export interface PairStatusView {
  waiting: boolean;
  pending: boolean;
  listen_port?: number | null;
  sas?: string | null;
  peer_device_id?: string | null;
  peer_name?: string | null;
  peer_public_key?: string | null;
  peer_host?: string | null;
  error?: string | null;
  can_admit: boolean;
}

export interface PairOutcomeView {
  paired: boolean;
  member: boolean;
  admitted: boolean;
  peer_public_key: string;
  message: string;
}

export async function getPairStatus(): Promise<PairStatusView | null> {
  if (!isTauri()) return null;
  return invoke<PairStatusView>("get_pair_status");
}

export async function startPairListening(params?: {
  port?: number | null;
  deviceName?: string | null;
}): Promise<PairStatusView> {
  return invoke<PairStatusView>("start_pair_listening", {
    port: params?.port ?? null,
    deviceName: params?.deviceName ?? null,
  });
}

export async function stopPairListening(): Promise<PairStatusView> {
  return invoke<PairStatusView>("stop_pair_listening");
}

export async function dialPairPeer(params: {
  addr: string;
  deviceName?: string | null;
}): Promise<PairStatusView> {
  return invoke<PairStatusView>("dial_pair_peer", {
    addr: params.addr,
    deviceName: params.deviceName ?? null,
  });
}

export async function confirmPairPeer(params: {
  approved: boolean;
  role?: PeerRole | null;
  sharedLists?: string | null;
  admit?: boolean | null;
}): Promise<PairOutcomeView> {
  return invoke<PairOutcomeView>("confirm_pair_peer", {
    approved: params.approved,
    role: params.role ?? null,
    sharedLists: params.sharedLists ?? null,
    admit: params.admit ?? null,
  });
}

export interface PeerSyncRecord {
  peer_public_key: string;
  peer_name: string;
  last_addr?: string;
  manual_addr?: string;
  last_sync_at?: string;
  last_path?: string;
  last_applied: number;
  last_sent: number;
  last_error?: string;
}

export interface LanServiceStatus {
  running: boolean;
  paused: boolean;
  exchange_addr: string;
  discovery_addr?: string;
  device_public_key: string;
  active_conversations: number;
  last_round_at?: string;
  last_error?: string;
  peers: PeerSyncRecord[];
}

export interface FoundLanPeer {
  protocol: string;
  deviceId: string;
  name: string;
  exchangePort: number;
  pairPort?: number;
  meta?: Record<string, string>;
  addr: string;
}

export interface SessionOutcome {
  rounds: number;
  total_applied_versions: number;
  total_peer_applied_versions: number;
  idle: boolean;
}

export async function getLanStatus(): Promise<LanServiceStatus> {
  return invoke<LanServiceStatus>("get_lan_status");
}

export async function startLanSync(): Promise<LanServiceStatus> {
  return invoke<LanServiceStatus>("start_lan_sync");
}

export async function stopLanSync(): Promise<LanServiceStatus> {
  return invoke<LanServiceStatus>("stop_lan_sync");
}

export async function setLanPaused(paused: boolean): Promise<LanServiceStatus> {
  return invoke<LanServiceStatus>("set_lan_paused", { paused });
}

/** Another device's changes were written here by the background exchange. */
export async function listenDataChanged(handler: () => void): Promise<() => void> {
  if (!isTauri()) return () => {};
  return listen("data-changed", () => handler());
}

export async function listenLanStatusChanged(
  handler: (status: LanServiceStatus) => void,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  return listen<LanServiceStatus>("lan-status-changed", (event) => {
    handler(event.payload);
  });
}

export async function discoverLanPeers(): Promise<FoundLanPeer[]> {
  return invoke<FoundLanPeer[]>("discover_lan_peers");
}

export async function triggerLanSync(): Promise<number> {
  return invoke<number>("trigger_lan_sync");
}

export async function setManualPeerAddr(
  peerPublicKey: string,
  addr?: string | null,
): Promise<void> {
  return invoke<void>("set_manual_peer_addr", {
    peerPublicKey,
    addr: addr ?? null,
  });
}

export async function syncLanPeerAt(
  peerPublicKey: string,
  addr: string,
): Promise<SessionOutcome> {
  return invoke<SessionOutcome>("sync_lan_peer_at", {
    peerPublicKey,
    addr,
  });
}
