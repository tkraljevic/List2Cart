import {
  Format,
  cancel as cancelNativeBarcodeScan,
  checkPermissions as checkBarcodePermissions,
  requestPermissions as requestBarcodePermissions,
  scan as scanNativeBarcode,
} from "@tauri-apps/plugin-barcode-scanner";
import { openUrl } from "@tauri-apps/plugin-opener";
import { exit as exitApp, onBackButtonPress } from "@tauri-apps/api/app";
import {
  addNetworkMember,
  retailAllSources,
  retailHomeBranches,
  setRetailHomeBranches,
  removeRetailHomeBranch,
  retailSearchHome,
  saveSyncPackage,
  incompleteReceiptCount,
  identityConflicts,
  resolveIdentityConflict,
  addPlannedItem,
  addStore,
  calcLineCents,
  confirmPairPeer,
  createShoppingList,
  setListShared,
  deleteShoppingList,
  dialPairPeer,
  discoverLanPeers,
  exportReceiptXlsx,
  exportListXlsx,
  exportReceiptsXlsx,
  exportSyncBundleJson,
  formatCents,
  getLanStatus,
  getLedgerStats,
  getPairStatus,
  getPocketbaseUrl,
  getProduct,
  getProductStorePrices,
  importSyncBundleJson,
  listenLanStatusChanged,
  listenDataChanged,
  listNetworkMembers,
  listProducts,
  listReceipts,
  listShoppingLists,
  listStores,
  lookupBarcodeOnline,
  newSasCode,
  removeNetworkMember,
  removePlannedItem,
  runLedgerCompact,
  savePocketbaseUrl,
  saveReceipt,
  setLanPaused,
  setManualPeerAddr,
  setNetworkName,
  startLanSync,
  startPairListening,
  stopLanSync,
  stopPairListening,
  syncLanPeerAt,
  syncPocketbase,
  togglePlannedItem,
  updatePlannedItem,
  triggerLanSync,
  upsertProduct,
  archiveReceipt,
  archiveStore,
  parseEuroCents,
} from "./api";
import type {
  FoundLanPeer,
  IdentityConflict,
  LanServiceStatus,
  PairStatusView,
  PeerSyncRecord,
} from "./api";
import type { HomeBranch } from "./api";
import { SyncTracker } from "./sync-progress";
import { compareBasket, formatDate, formatQuantity, resolveBasketProduct, sharedListNames } from "./shopping";
import type { BasketComparison } from "./shopping";
import { icon } from "./icons";
import { renderNavigation, renderProductTabs } from "./ui/shell";
import { editCartItem, renderCartEditor } from "./ui/commerce/cart-editor";
import { renderListCards } from "./ui/commerce/lists";
import { editPlannedItem, renderPlanEditor } from "./ui/commerce/plan-editor";
import { NO_STORE_LABEL, cartLinesFor, countItems, isListDone, itemsForPurchase, openListsFirst, renderPlanItems, storeChoices, storeForGroup, storeKey, storesLeft } from "./ui/commerce/list-items";
import { createListWithRefresh, listCreationError } from "./ui/commerce/list-creation";
import { listLineStatus, matchCartLine, mergeInto, newCartLine, offerAmount, pairCandidates, pairInto, withPrice } from "./ui/commerce/cart-lines";
import type { NewLine } from "./ui/commerce/cart-lines";
import { branchName, branchesNear, chainForStoreName, chainName, chainsWithoutStore, formatOfferToast, homeBranchFor, matchLocalProducts, myStoreRows, rankOffers, renderBranchSetup, renderQuickFind, suggestPicks } from "./ui/commerce/quick-find";
import type { BranchSetupState, QuickFindState } from "./ui/commerce/quick-find";
import { renderFamily, renderMemberDialog as renderMemberView } from "./ui/family";
import { renderAbout } from "./ui/about";
import { renderPairingDialog as renderPairingView } from "./ui/pairing";
import { renderSyncProgress as renderProgressView, renderSyncOverview, renderIdentityConflicts as renderConflictView } from "./ui/sync";
import { appMetadata } from "./ui/app-metadata";
import type { FamilyViewState, ViewHelpers } from "./ui/contracts";
import "./ui/family-sync.css";

const syncTracker = new SyncTracker(() => render());
/** Suggestions under the list's add field: own products and today's price lists. */
const quickFind: QuickFindState = { query: "", busy: false, error: "", results: null, searchedQuery: "" };
let quickFindSeq = 0;
let quickFindTimer: number | undefined;
let quickFindRunning: Promise<unknown> = Promise.resolve();
let homeBranches: HomeBranch[] = [];
const branchSetup: BranchSetupState = { place: "", all: null, busy: false, error: "", picked: {} };
/** The page the branch picker was opened from; saving returns there. */
let branchSetupReturnTab: Tab | null = null;
/** The store row whose removal waits for a yes, by its row name. */
let confirmRemoveStore: string | null = null;
let receiptSaving = false;
/** True once the user changed Količina or Jedinica in Kupnja; a scan setting the unit does not count. */
let cartAmountTyped = false;
/** "Količina, cijena i trgovina" left open by the user, and a store name typed at "Kreni"; kept across redraws. */
let planDetailsOpen = false;
let shopNewStoreName = "";
/** The list whose "U kojoj si trgovini?" question is open. */
let shopChooserListId: number | null = null;
/** True while a typed item is being added, so a double tap adds it once. */
let addingPlanned = false;
let confirmEmptyCart = false;
/** The photo chosen in the catalog; the cart has its own. */
let draftCatPhoto: string | null = null;

/** A chosen photo made small on this device; the core takes images up to 1.5 MB. */
async function shrinkImage(file: File, size = 480): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const webp = canvas.toDataURL("image/webp", 0.8);
  return webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/jpeg", 0.8);
}
let confirmDeleteReceipt = false;
import type {
  CartItem,
  LedgerStats,
  NetworkMember,
  PeerRole,
  PlannedItem,
  Product,
  ReceiptSummary,
  ShoppingList,
  Store,
  StorePrice,
  Unit,
} from "./types";

type Tab = "pregled" | "kosarica" | "planer" | "racuni" | "katalog" | "cijene" | "trgovine" | "sync" | "napredno" | "about";

interface BarcodeDetectorLike {
  detect(source: ImageBitmapSource): Promise<Array<{ rawValue?: string }>>;
}

declare global {
  interface Window {
    BarcodeDetector?: new (options?: { formats?: string[] }) => BarcodeDetectorLike;
  }
}

export function escapeHtml(raw: unknown): string {
  const str = String(raw ?? "");
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeImageUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed)) {
    return trimmed;
  }
  if (/^https:\/\/[^\s"'<>]+$/i.test(trimmed)) {
    return trimmed;
  }
  return null;
}

function sanitizeColor(color: string | null | undefined): string {
  if (color && /^#[0-9a-fA-F]{3,8}$/.test(color.trim())) {
    return color.trim();
  }
  return "#1768D1";
}

interface AppModel {
  incompleteReceipts: number;
  conflicts: IdentityConflict[];
  conflictReview: { group: IdentityConflict; keepId: string } | null;
  resolvingConflict: boolean;
  tab: Tab;
  stores: Store[];
  selectedStoreId: number;
  cart: CartItem[];
  receiptTotalInput: string;
  products: Product[];
  receipts: ReceiptSummary[];
  lists: ShoppingList[];
  pocketbaseUrl: string;
  toast: string | null;
  productSearch: string;
  draftPhotoDataUrl: string | null;
  ledgerStats: LedgerStats | null;
  members: NetworkMember[];
  pendingSasCode: string;
  pairingRole: PeerRole;
  pairingAdmit: boolean;
  scannerOpen: boolean;
  selectedProduct: Product | null;
  selectedProductPrices: StorePrice[];
  draftBarcode: string;
  draftName: string;
  draftQty: string;
  draftUnit: Unit;
  draftPrice: string;
  draftCatBarcode: string;
  draftCatName: string;
  draftNewList: string;
  draftPlanName: string;
  draftPlanQty: string;
  draftPlanUnit: Unit;
  draftPlanPrice: string;
  /** Store of the item typed in by hand; null until chosen, then the open list's own store. */
  draftPlanStore: string | null;
  draftStoreName: string;
  draftStoreLoc: string;
  draftNetworkName: string | null;
  draftMemberName: string;
  draftMemberLists: string | null;
  draftModalBarcode: string;
  selectedListId: number | null;
  newListOpen: boolean;
  newListBusy: boolean;
  newListError: string;
  draftNewListStoreId: number | null;
  /** The new list is shared with every member of the network. */
  draftNewListShared: boolean;
  /** This device can share lists: it holds the network key or a delegation. */
  canShareLists: boolean;
  /** Sharing or unsharing the open list is in progress. */
  shareBusy: boolean;
  /** The list whose deletion waits for a second click. */
  confirmDeleteListId: number | null;
  selectedReceipt: ReceiptSummary | null;
  receiptSearch: string;
  receiptStore: string;
  pairingOpen: boolean;
  pairingConfirmed: boolean;
  pairingBusy: boolean;
  pairingAction: "confirming" | "cancelling" | null;
  pairMode: "lan" | "offline";
  pairStatus: PairStatusView | null;
  draftPairAddr: string;
  draftDeviceName: string;
  lanStatus: LanServiceStatus | null;
  lanPeersDiscovered: FoundLanPeer[];
  lanBusy: boolean;
  draftManualAddrs: Record<string, string>;
  accessMember: NetworkMember | null;
  removalMember: NetworkMember | null;
  comparisonSource: string;
  comparisons: BasketComparison[];
  comparisonBusy: boolean;
  comparisonError: string;
  comparisonLoaded: boolean;
  exportListIds: string[];
}

const model: AppModel = {
  incompleteReceipts: 0,
  conflicts: [],
  conflictReview: null,
  resolvingConflict: false,
  tab: "planer",
  stores: [],
  selectedStoreId: 0,
  cart: [],
  receiptTotalInput: "",
  products: [],
  receipts: [],
  lists: [],
  pocketbaseUrl: "http://unraid.local:8090",
  toast: null,
  productSearch: "",
  draftPhotoDataUrl: null,
  ledgerStats: null,
  members: [],
  pendingSasCode: "482-915",
  pairingRole: "family_member",
  pairingAdmit: true,
  scannerOpen: false,
  selectedProduct: null,
  selectedProductPrices: [],
  draftBarcode: "",
  draftName: "",
  draftQty: "1",
  draftUnit: "kom",
  draftPrice: "",
  draftCatBarcode: "",
  draftCatName: "",
  draftNewList: "",
  draftPlanName: "",
  draftPlanQty: "1",
  draftPlanUnit: "kom",
  draftPlanPrice: "",
  draftPlanStore: null,
  draftStoreName: "",
  draftStoreLoc: "",
  draftNetworkName: null,
  draftMemberName: "",
  draftMemberLists: null,
  draftModalBarcode: "",
  selectedListId: null,
  newListOpen: false,
  newListBusy: false,
  newListError: "",
  draftNewListStoreId: null,
  draftNewListShared: false,
  canShareLists: false,
  shareBusy: false,
  confirmDeleteListId: null,
  selectedReceipt: null,
  receiptSearch: "",
  receiptStore: "",
  pairingOpen: false,
  pairingConfirmed: false,
  pairingBusy: false,
  pairingAction: null,
  pairMode: "lan",
  pairStatus: null,
  draftPairAddr: "",
  draftDeviceName: "",
  lanStatus: null,
  lanPeersDiscovered: [],
  lanBusy: false,
  draftManualAddrs: {},
  accessMember: null,
  removalMember: null,
  comparisonSource: "cart",
  comparisons: [],
  comparisonBusy: false,
  comparisonError: "",
  comparisonLoaded: false,
  exportListIds: [],
};

let pairingOperation = 0;
let syncDetailsOpen = false;
let editingCartItemId: string | null = null;
let editingPlanItemId: number | null = null;

let scannerDecodeTimer: number | null = null;
let pairPollTimer: number | null = null;
let nativeScannerActive = false;
/** Set when the user left the phone scanner; the web scanner must not open in its place. */
let nativeScanCancelled = false;

/** Cancel native work before dismissing the dialog; ignore stale IPC completions. */
async function cancelPairing(): Promise<void> {
  if (model.pairingAction === "cancelling") return;
  if (model.pairingBusy && model.pairingAction !== "confirming") return;
  const wasConfirming = model.pairingAction === "confirming";
  ++pairingOperation;
  if (pairPollTimer !== null) {
    window.clearInterval(pairPollTimer);
    pairPollTimer = null;
  }
  model.pairingBusy = true;
  model.pairingAction = "cancelling";
  render();
  try {
    if (model.pairMode === "lan" && (wasConfirming || model.pairStatus?.waiting || model.pairStatus?.pending)) {
      model.pairStatus = await stopPairListening();
    }
    model.pairingConfirmed = false;
    model.pairingOpen = false;
    // Cancellation cannot retract a confirmation already sent to the peer.
    // Refresh actual membership instead of assuming that no pairing took place.
    try {
      model.members = await listNetworkMembers();
      model.ledgerStats = await getLedgerStats();
    } catch (error) {
      model.toast = `Čekanje je prekinuto, ali pregled uređaja nije osvježen: ${error}`;
    }
    model.pairingAction = null;
    model.pairingBusy = false;
  } catch (error) {
    model.pairingAction = wasConfirming ? "confirming" : null;
    model.pairingBusy = wasConfirming;
    model.toast = `Prekid povezivanja nije potvrđen. Pokušajte ponovno: ${error}`;
  }
  render();
}

function renderToastOnly(): void {
  const container = document.getElementById("toast-container");
  if (!container) return;
  container.innerHTML = model.toast ? `<div class="toast">${escapeHtml(model.toast)}</div>` : "";
}

function showToast(msg: string) {
  model.toast = msg;
  if (document.getElementById("toast-container")) {
    renderToastOnly();
  } else {
    render();
  }
  setTimeout(() => {
    if (model.toast === msg) {
      model.toast = null;
      renderToastOnly();
    }
  }, 3200);
}

/** The store an empty purchase starts with: the only store, or none so the user chooses. */
const defaultStoreId = (stores: readonly Store[]) => stores.length === 1 ? stores[0].id : 0;

/** After stores were read again: a purchase store that is gone is not replaced silently. */
function keepPurchaseStore(stores: readonly Store[]): void {
  if (stores.some(s => s.id === model.selectedStoreId)) return;
  const lost = model.cart.length > 0 && model.selectedStoreId !== 0;
  model.selectedStoreId = model.cart.length ? 0 : defaultStoreId(stores);
  if (lost) showToast("Trgovina ove kupnje više nije među tvojim trgovinama (maknuta je, možda na drugom uređaju). Odaberi u kojoj si.");
}

/** The store of the purchase in progress; none until it is chosen, never a silent first store. */
function purchaseStore(): Store | undefined {
  return model.stores.find((s) => s.id === model.selectedStoreId);
}

function cartTotalCents(): number {
  return model.cart.reduce((acc, i) => acc + i.total_cents, 0);
}

/** A quantity as typed ("1,5" or "2"); null when it is not above zero. */
function parseQuantity(raw: string): number | null {
  const text = raw.trim().replace(",", ".");
  if (!text) return 1;
  const value = Number(text);
  return /^\d+(\.\d{1,3})?$/.test(text) && value > 0 && value <= 1e9 ? value : null;
}

/** The amount typed from the till: 0 when none, null when it is no amount. */
function typedReceiptCents(): number | null {
  return parseEuroCents(model.receiptTotalInput);
}

function receiptMatchHtml(): string {
  if (!model.receiptTotalInput.trim()) return '<p class="item-sub">Upiši iznos s računa za usporedbu.</p>';
  const typed = typedReceiptCents();
  if (typed === null) return '<div class="match-status unmatched" role="status">Iznos nije ispravan. Upiši ga ovako: 12,49</div>';
  const diff = cartTotalCents() - typed;
  return `<div class="match-status ${diff === 0 ? "matched" : "unmatched"}" role="status">${diff === 0 ? "Zbroj se podudara · razlika 0,00 €" : `Razlika: ${escapeHtml(formatCents(diff))}`}</div>`;
}

function renderSidebar(): string {
  return renderNavigation(model.tab);
}

function pageHeader(title: string, description: string, action = ""): string {
  const secondary = ["pregled", "napredno"].includes(model.tab);
  return `<header class="page-header">
    <div>${secondary ? `<button class="back-link mobile-only no-print" data-goto="sync">${icon("back")} Obitelj i više</button>` : ""}
      <h1>${title}</h1>${description ? `<p>${description}</p>` : ""}</div>${action}</header>`;
}

function currentList(): ShoppingList | undefined {
  const chosen = model.lists.find(l => l.id === model.selectedListId);
  if (chosen) return chosen;
  // Without a choice, the first list that still has something to buy. It then stays
  // the open one, so finishing it does not put another list in front of the user.
  const first = openListsFirst(model.lists)[0];
  model.selectedListId = first?.id ?? null;
  return first;
}

/** The list item each cart line was made from, by cart line id; a saved receipt marks those items bought. */
const cartOrigins = new Map<string, number>();

const CART_KEY = "list2cart.kosarica";
let cartRestored = false;
const UNITS: readonly Unit[] = ["kom", "kg", "g", "l", "ml"];

function isCartItem(value: unknown): value is CartItem {
  const v = value as CartItem | null;
  return !!v && typeof v.id === "string" && typeof v.name === "string" && typeof v.barcode === "string"
    && typeof v.quantity === "number" && v.quantity > 0 && UNITS.includes(v.unit)
    && Number.isSafeInteger(v.unit_price_cents) && Number.isSafeInteger(v.total_cents);
}

/** Keeps the cart on this device, so closing the app in the shop does not lose it. */
function persistCart(): void {
  // Before the saved cart is read back, an empty one must not overwrite it.
  if (!cartRestored) return;
  try {
    if (!model.cart.length && !model.receiptTotalInput) {
      localStorage.removeItem(CART_KEY);
      return;
    }
    localStorage.setItem(CART_KEY, JSON.stringify({ cart: model.cart, origins: [...cartOrigins], taken: [...cartTaken], removed: [...removedFromCart], dismissed: [...pairDismissed], receipt: model.receiptTotalInput, storeId: model.selectedStoreId }));
  } catch {
    // Full or blocked storage: no stale copy may come back later; the cart stays in memory.
    try { localStorage.removeItem(CART_KEY); } catch { /* storage unusable */ }
  }
}

function restoreCart(): void {
  try {
    const raw = localStorage.getItem(CART_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as { cart?: unknown; origins?: unknown; taken?: unknown; removed?: unknown; dismissed?: unknown; receipt?: unknown; storeId?: unknown };
    if (!Array.isArray(saved.cart)) return;
    model.cart = saved.cart.filter(isCartItem);
    cartOrigins.clear();
    if (Array.isArray(saved.origins)) {
      for (const pair of saved.origins) {
        if (Array.isArray(pair) && typeof pair[0] === "string" && Number.isSafeInteger(pair[1]) && model.cart.some(i => i.id === pair[0])) cartOrigins.set(pair[0], pair[1]);
      }
    }
    cartTaken.clear();
    if (Array.isArray(saved.taken)) for (const id of saved.taken) if (typeof id === "string" && model.cart.some(i => i.id === id)) cartTaken.add(id);
    removedFromCart.clear();
    if (Array.isArray(saved.removed)) for (const id of saved.removed) if (Number.isSafeInteger(id)) removedFromCart.add(id);
    pairDismissed.clear();
    if (Array.isArray(saved.dismissed)) for (const id of saved.dismissed) if (typeof id === "string") pairDismissed.add(id);
    if (typeof saved.receipt === "string") model.receiptTotalInput = saved.receipt;
    if (typeof saved.storeId === "number") model.selectedStoreId = saved.storeId;
  } catch {
    // Unreadable: start with an empty cart.
  } finally {
    cartRestored = true;
  }
}

/** List lines the user has taken in the shop (scanned or matched); the others still wait. */
const cartTaken = new Set<string>();
/** List items the user took out of the cart in this purchase; starting it again leaves them out. */
const removedFromCart = new Set<number>();
/** Own cart lines the user said are not a list item; the question beside them is gone. */
const pairDismissed = new Set<string>();

const cartState = () => ({ cart: model.cart, origins: cartOrigins, taken: cartTaken });

/**
 * Puts an article into the cart. The same article (same barcode, or a list line of
 * the same name) is not counted twice: a list line takes the real price, a line
 * already taken counts one more. When the new line may be a hand-written list item,
 * a question appears, but the article is in the cart whatever the answer.
 * Returns a note for the user.
 */
function addCartLine(line: NewLine, typedQuantity = false): string {
  const target = matchCartLine(cartState(), line);
  if (target) {
    const firstTime = cartOrigins.has(target.id) && !cartTaken.has(target.id);
    const merged = mergeInto(target, line, firstTime, typedQuantity);
    model.cart = model.cart.map(item => item.id === target.id ? merged : item);
    cartTaken.add(target.id);
    const amount = `${formatQuantity(merged.quantity)} ${merged.unit === "l" ? "L" : merged.unit}`;
    return firstTime ? `${merged.name} s popisa je u košarici: ${amount} po ${formatCents(merged.unit_price_cents)}.`
      : `${merged.name} je već bio u košarici; sad ${amount}.`;
  }
  model.cart.push(newCartLine(line, crypto.randomUUID()));
  return "";
}

/** "Da, Mlijeko": the own line is that hand-written list line; one line remains. */
function pairLine(ownId: string, listLineId: string): void {
  const own = model.cart.find(item => item.id === ownId);
  const listed = model.cart.find(item => item.id === listLineId);
  if (!own || !listed) return;
  const merged = pairInto(listed, own, cartTaken.has(own.id));
  model.cart = model.cart.filter(item => item.id !== own.id).map(item => item.id === listed.id ? merged : item);
  cartTaken.add(listed.id);
  renderInPlace();
  showToast(`${merged.name} je stavka s popisa; u košarici je jednom.`);
}

/** The question beside an own line that may be a hand-written list item. */
function pairQuestion(item: CartItem): string {
  if (pairDismissed.has(item.id)) return "";
  const candidates = pairCandidates(cartState(), item);
  if (!candidates.length) return "";
  return `<div class="pair-question no-print"><span class="item-sub">Je li to s popisa?</span>${candidates.map(c => `<button class="btn btn-outline" type="button" data-pair-own="${escapeHtml(item.id)}" data-pair-line="${escapeHtml(c.id)}">Da, ${escapeHtml(c.name)}</button>`).join("")}<button class="btn btn-subtle" type="button" data-pair-no="${escapeHtml(item.id)}">Ne</button></div>`;
}

/** How a cart line from the list stands now, as a short note beside it. */
function listLineNote(item: CartItem): string {
  const planned = cartOrigins.get(item.id);
  if (planned === undefined) return "";
  const status = listLineStatus(planned, model.lists.flatMap(l => l.items));
  if (status === "bought") return ' · <strong class="error-inline">na popisu već kupljeno</strong>';
  if (status === "gone") return ' · <strong class="error-inline">više nije na popisu</strong>';
  if (cartTaken.has(item.id)) return "";
  const store = purchaseStore();
  const listed = model.lists.flatMap(l => l.items).find(i => i.id === planned);
  const key = storeKey(listed?.store_name);
  if (store && key && key !== storeKey(store.name)) return ` · <strong class="error-inline">na popisu za ${escapeHtml(listed!.store_name)}</strong>`;
  return " · s popisa";
}

/**
 * List lines still waiting in the cart follow the list as it is now: its amount, and
 * a price for the store of the purchase — the planned one when the item was planned
 * for that store or for none, else the last price there, else none. A price from
 * another store is never carried over.
 */
async function syncWaitingLines(): Promise<void> {
  const store = purchaseStore();
  const items = new Map(model.lists.flatMap(l => l.items).map(i => [i.id, i]));
  for (const line of [...model.cart]) {
    const planned = cartOrigins.get(line.id);
    const item = planned === undefined ? undefined : items.get(planned);
    if (!item || item.checked || cartTaken.has(line.id)) continue;
    const key = storeKey(item.store_name);
    const price = !store ? line.unit_price_cents
      : !key || key === storeKey(store.name) ? item.estimated_price_cents
      : line.barcode ? parseEuroCents(await storePriceText(line.barcode)) ?? 0 : 0;
    // The store may have changed while a price was read; the newer call settles it.
    if (store && purchaseStore()?.id !== store.id) return;
    model.cart = model.cart.map(l => l.id === line.id && !cartTaken.has(l.id)
      ? { ...withPrice({ ...l, quantity: item.quantity, unit: item.unit }, price) } : l);
  }
}

/** Redraws the page where the user is; a plain render starts at the top. */
function renderInPlace(): void {
  const top = document.querySelector(".main-content")?.scrollTop ?? 0;
  const pageTop = window.scrollY;
  render();
  const main = document.querySelector(".main-content");
  if (main) main.scrollTop = top;
  window.scrollTo(0, pageTop);
}

/** The names of lists that were open in `before` and are finished now. */
function newlyFinished(before: readonly ShoppingList[]): string[] {
  const wasDone = new Map(before.map(l => [l.id, isListDone(l.items)]));
  return model.lists.filter(l => isListDone(l.items) && wasDone.get(l.id) === false).map(l => l.name);
}

const finishedNote = (names: readonly string[]) => names.map(name => ` Popis „${name}” je završen: sve je kupljeno.`).join("");

/**
 * Puts what is left to buy in one store (without a group, on the whole list) into
 * the cart and opens the purchase for that store. One purchase is one store.
 */
/**
 * Where a purchase from this list can happen: stores with items left first, then the
 * user's other stores. Each own store is its own choice, also two of one chain.
 */
function shopOptions(list: ShoppingList): { key: string; label: string; left: number; storeId: number | null }[] {
  const options: { key: string; label: string; left: number; storeId: number | null }[] = [];
  for (const group of storesLeft(list.items)) {
    const own = model.stores.filter(store => storeKey(store.name) === group.key);
    if (!own.length) options.push({ key: group.key, label: group.label, left: group.remaining, storeId: null });
    for (const store of own) options.push({ key: group.key, label: store.name, left: group.remaining, storeId: store.id });
  }
  for (const store of model.stores) {
    if (!options.some(o => o.storeId === store.id)) options.push({ key: storeKey(store.name), label: store.name, left: 0, storeId: store.id });
  }
  return options;
}

/**
 * Puts into the cart what is left to buy in one store (its items and those without
 * a store; in a store the list does not name, everything left) and opens the
 * purchase there. One purchase is one store and one receipt.
 */
async function startShopping(listId: number, key: string | null, label = "", storeId: number | null = null): Promise<void> {
  shopChooserListId = null;
  // The list as it is now: a family member may have bought or added something meanwhile.
  model.lists = await listShoppingLists().catch(() => model.lists);
  const list = model.lists.find(l => l.id === listId);
  if (!list) { render(); showToast("Taj popis više ne postoji."); return; }
  const current = purchaseStore();
  if (model.cart.length && current && key && storeKey(current.name) !== key) {
    model.tab = "kosarica";
    render();
    showToast(`U košarici su još artikli za trgovinu ${current.name}. Spremi taj račun ili isprazni košaricu (gumb ispod košarice) pa kreni dalje.`);
    return;
  }
  let store = storeId !== null ? model.stores.find(s => s.id === storeId)
    : key ? (current && storeKey(current.name) === key ? current : storeForGroup(model.stores, key))
    : model.stores.find(s => s.id === list.store_id);
  let added = "";
  if (key && !store) {
    // A receipt needs one of the user's own stores; a chain known only from a price list is not one yet.
    try {
      store = await addStore(label, "", "#1768D1");
      model.stores = await listStores();
      added = ` Trgovina ${label} dodana je među tvoje trgovine.`;
    } catch (error) {
      showToast(`Trgovina ${label} nije dodana, pa kupnja nije otvorena: ${error}`);
      return;
    }
  }
  const planned = key && !storesLeft(list.items).some(g => g.key === key) ? null : key;
  const inCart = new Set(model.cart.flatMap(line => cartOrigins.get(line.id) ?? []));
  const wanted = itemsForPurchase(list.items, planned).filter(item => !removedFromCart.has(item.id));
  const lines = cartLinesFor(wanted, inCart, () => crypto.randomUUID());
  for (const line of lines) {
    model.cart.push(line.item);
    cartOrigins.set(line.item.id, line.plannedId);
  }
  if (store) model.selectedStoreId = store.id;
  await syncWaitingLines();
  if (model.tab !== "kosarica") leavePage("kosarica");
  model.tab = "kosarica";
  render();
  const left = wanted.filter(item => !item.checked).length;
  const what = lines.length ? `Dodano u košaricu: ${countItems(lines.length)}.`
    : left ? "Artikli s popisa već su u košarici."
    : "S popisa nema ničega za ovu kupnju; dodaj artikle skeniranjem ili upisom.";
  const anywhere = key && planned === null && lines.length && storesLeft(list.items).length ? ` ${label || store?.name} nema svojih artikala na popisu, pa su u košarici svi preostali.` : "";
  const skipped = removedFromCart.size ? " Artikli koje si maknuo iz košarice ostali su vani." : "";
  const where = store ? ` Kupnja u trgovini ${store.name}.` : " Odaberi trgovinu kupnje na vrhu.";
  showToast(what + anywhere + skipped + where + added);
}

/**
 * Marks the list items of a saved receipt bought. Returns how many were marked and
 * how many could not be (removed meanwhile, or a list this device may no longer write).
 */
async function markBought(plannedIds: readonly number[]): Promise<{ marked: number; failed: number }> {
  // Fresh lists: an item a family member removed or ticked meanwhile is not marked again.
  model.lists = await listShoppingLists().catch(() => model.lists);
  const open = new Set(model.lists.flatMap(l => l.items).filter(i => !i.checked).map(i => i.id));
  let marked = 0, failed = 0;
  for (const id of plannedIds) {
    if (!open.has(id)) continue;
    try { await togglePlannedItem(id, true); marked++; } catch { failed++; }
  }
  if (marked) model.lists = await listShoppingLists();
  return { marked, failed };
}

function renderPregled(): string {
  const total = cartTotalCents();
  const store = purchaseStore();
  const lastReceipt = model.receipts[0];
  const hasReceipt = model.receiptTotalInput.trim().length > 0;
  const diff = total - (typedReceiptCents() ?? 0);
  return `${pageHeader("Vaša kupnja na jednom mjestu", "Popisi, košarica i spremljeni računi — na vašim uređajima.",
    '<button class="btn btn-outline" data-goto="kosarica">Otvori kupnju</button>')}
    <section class="card overview-card">
      <div class="item-sub">${store ? escapeHtml(store.name) : "Odaberite trgovinu"} · Aktivna košarica</div>
      <div class="big-stat">${escapeHtml(formatCents(total))} u košarici</div>
      <div class="item-sub">${model.cart.length} stavki u ovoj kupnji</div>
      <div class="highlight-box">
        <span class="pill">${hasReceipt && model.cart.length ? "USPOREDBA S RAČUNOM" : "VAŠA SLJEDEĆA KUPNJA"}</span>
        <h2>${hasReceipt && model.cart.length ? (diff === 0 ? "Zbroj se podudara · razlika 0,00 €" : `Razlika unesenih iznosa: ${escapeHtml(formatCents(diff))}`) : "Pripremite popis i krenite u kupnju"}</h2>
        <p class="item-sub">${hasReceipt && model.cart.length ? "Usporedba se odnosi na unesene iznose." : "Skenirajte artikle ili ih dodajte ručno, a na blagajni usporedite zbroj."}</p>
        <div><button class="btn btn-primary" data-goto="kosarica">Otvori košaricu →</button></div>
      </div>
    </section>
    <h2 class="section-title">Što još možete učiniti</h2>
    <div class="grid-2">
      <button class="card action-card" data-goto="planer"><strong>Pripremi sljedeći popis →</strong><span class="item-sub">${model.lists.length} popisa za vašu sljedeću kupnju.</span></button>
      <button class="card action-card" data-goto="racuni"><strong>Pregledaj spremljene račune →</strong><span class="item-sub">${lastReceipt ? `${escapeHtml(lastReceipt.store_name)} · ${escapeHtml(formatCents(lastReceipt.receipt_total_cents))} · ${escapeHtml(formatDate(lastReceipt.created_at))}` : "Računi i njihove stavke čuvaju se na uređaju."}</span></button>
    </div>`;
}

function unitOptions(unit: Unit): string {
  return (["kom", "kg", "g", "l", "ml"] as Unit[]).map(u => `<option value="${u}" ${unit === u ? "selected" : ""}>${u === "l" ? "L" : u}</option>`).join("");
}

/** Open list items for this purchase that are not in the cart (added meanwhile, maybe at home), per list. */
function moreFromLists(): { listId: number; name: string; count: number }[] {
  const store = purchaseStore();
  if (!store) return [];
  const inCart = new Set(model.cart.flatMap(line => cartOrigins.get(line.id) ?? []));
  const lists = model.lists.filter(list => list.items.some(item => inCart.has(item.id)));
  return lists.map(list => ({
    listId: list.id, name: list.name,
    count: itemsForPurchase(list.items, storesLeft(list.items).some(g => g.key === storeKey(store.name)) ? storeKey(store.name) : null)
      .filter(item => !item.checked && !inCart.has(item.id) && !removedFromCart.has(item.id)).length,
  })).filter(entry => entry.count > 0);
}

function renderKosarica(): string {
  const total = cartTotalCents();
  const store = purchaseStore();
  const storeSelect = `<select id="cart-store-select" aria-label="Trgovina kupnje">${store ? "" : `<option value="" selected>${model.stores.length ? "Odaberi trgovinu" : "Nema trgovina"}</option>`}${model.stores.map(s => `<option value="${s.id}" ${s.id === model.selectedStoreId ? "selected" : ""}>${escapeHtml(s.name)}</option>`).join("")}</select>`;
  const unpriced = model.cart.filter(item => !item.unit_price_cents).length;
  const doubtful = model.cart.filter(item => listLineNote(item).includes("error-inline")).length;
  const saveHint = !model.cart.length ? "" : !model.stores.length ? '<p class="item-sub">Za račun treba trgovina. <button class="text-button" type="button" data-qf-setup>Dodaj trgovinu</button></p>'
    : !store ? '<p class="item-sub">Odaberi trgovinu kupnje na vrhu stranice.</p>' : "";
  return `${pageHeader("Kupnja", "Dodaj artikle i na blagajni usporedi iznos.", storeSelect)}
    <section class="card cart-entry no-print" aria-label="Dodaj artikl u košaricu">
      <button class="btn btn-primary scan-button" id="btn-camera-scan">${icon("scan")} Skeniraj barkod</button>
      <div class="cart-inputs">
        <label class="field field-barcode">Barkod<input id="inp-barcode" value="${escapeHtml(model.draftBarcode)}" placeholder="EAN barkod" inputmode="numeric" /></label>
        <label class="field field-name">Naziv artikla<input id="inp-name" value="${escapeHtml(model.draftName)}" placeholder="Naziv artikla" /></label>
        <label class="field field-qty">Količina<input id="inp-qty" inputmode="decimal" value="${escapeHtml(model.draftQty)}" /></label>
        <label class="field field-unit">Jedinica<select id="inp-unit">${unitOptions(model.draftUnit)}</select></label>
        <label class="field field-price">Cijena (€)<input id="inp-price" inputmode="decimal" value="${escapeHtml(model.draftPrice)}" placeholder="0,00" /></label>
      </div>
      <div id="quick-find-slot" aria-live="polite">${quickFindHtml()}</div>
      <button class="btn btn-outline add-cart-button" id="btn-add-cart">${icon("plus")} Dodaj u košaricu</button>
      <div class="entry-tools"><button class="text-button" id="btn-online-lookup">Dohvati naziv po barkodu</button></div>
    </section>
    ${moreFromLists().map(m => `<section class="card no-print more-from-list" role="status"><p>Na popisu „${escapeHtml(m.name)}” ima još ${countItems(m.count)} za ovu kupnju.</p><button class="btn btn-outline" type="button" data-shop-more="${m.listId}">Dodaj u košaricu</button></section>`).join("")}
    <div class="cart-layout">
      <section class="card basket-items" aria-label="Stavke u košarici">
        ${model.cart.length === 0 ? `<div class="empty-state">${icon("kosarica")}<h2>Košarica je prazna</h2><p>Skeniraj barkod ili upiši prvi artikl.</p>${!model.stores.length ? '<button class="btn btn-outline" type="button" data-qf-setup>Dodaj trgovinu</button>' : ""}</div>` : model.cart.map(item => {
          const img = sanitizeImageUrl(item.image_data_url);
          return `<div class="basket-row">
            ${img ? `<div class="item-thumb"><img src="${escapeHtml(img)}" alt="" /></div>` : ""}
            <div class="item-copy"><div class="item-title">${escapeHtml(item.name)}</div><div class="item-sub">${formatQuantity(item.quantity)} ${item.unit === "l" ? "L" : item.unit} × ${item.unit_price_cents ? `${escapeHtml(formatCents(item.unit_price_cents))}${item.unit === "g" || item.unit === "kg" ? "/kg" : item.unit === "ml" || item.unit === "l" ? "/L" : ""}` : '<strong class="error-inline">bez cijene</strong>'}${listLineNote(item)}</div>${pairQuestion(item)}</div>
            <button class="text-button cart-edit-trigger" data-edit-cart="${escapeHtml(item.id)}" aria-label="Uredi količinu i cijenu za ${escapeHtml(item.name)}">${escapeHtml(formatCents(item.total_cents))}<span>Uredi</span></button>
            <button class="icon-button btn-danger-ghost no-print" data-remove-cart="${escapeHtml(item.id)}" aria-label="Ukloni ${escapeHtml(item.name)}" ${receiptSaving ? "disabled" : ""}>${icon("close")}</button>
          </div>`;
        }).join("")}
      </section>
      <section class="card checkout-card" aria-label="Provjera računa">
        <div class="row space-between"><span class="item-sub">Ukupno u košarici</span><strong class="checkout-total">${escapeHtml(formatCents(total))}</strong></div>
        <label class="receipt-input"><span>Iznos računa</span><input id="inp-receipt-total" inputmode="decimal" value="${escapeHtml(model.receiptTotalInput)}" placeholder="0,00 €" /></label>
        <div id="receipt-match">${receiptMatchHtml()}</div>
        ${doubtful ? `<p class="item-sub error-inline">${doubtful === 1 ? "Jedan artikl u košarici je" : `${doubtful} artikla u košarici su`} na popisu već kupljen, maknut ili za drugu trgovinu. Makni ga ako ga nisi uzeo; inače ide na račun.</p>` : ""}
        ${unpriced ? `<p class="item-sub">${unpriced === 1 ? "Jedan artikl nema cijenu" : `${unpriced} artikla nemaju cijenu`}; upiši je preko Uredi da zbroj bude točan.</p>` : ""}
        <button class="btn btn-primary no-print" id="btn-save-receipt" ${!model.cart.length || !store || receiptSaving ? "disabled" : ""}>${receiptSaving ? "Spremam…" : store ? `Spremi račun · ${escapeHtml(store.name)}` : "Spremi račun"}</button>
        ${saveHint}
        ${model.cart.length ? confirmEmptyCart
          ? `<div class="delete-confirm no-print" role="alert"><p>Isprazniti košaricu? Artikli s popisa ostaju nekupljeni.</p><div class="row-wrap"><button class="btn btn-danger" id="btn-empty-cart-confirm">Isprazni</button><button class="btn btn-outline" id="btn-empty-cart-cancel">Odustani</button></div></div>`
          : '<button class="text-button btn-danger-ghost no-print" id="btn-empty-cart">Isprazni košaricu</button>' : ""}
        <div class="row-wrap no-print"><button class="text-button" id="btn-print-receipt">Ispis</button><button class="text-button" id="btn-export-excel" ${model.cart.length ? "" : "disabled"}>Izvezi u Excel</button></div>
      </section>
    </div>`;
}

/** The latest pairing status knows best; before it loads, the value read at start. */
function canShareLists(): boolean {
  return model.pairStatus?.can_admit ?? model.canShareLists;
}

/** Questions left open on a page do not wait for the user on the next visit. */
function leavePage(nextTab: Tab): void {
  resetQuickFind();
  confirmEmptyCart = false;
  confirmRemoveStore = null;
  shopChooserListId = null;
  if (nextTab !== "trgovine") branchSetupReturnTab = null;
}

/** In Kupnja the suggestions go into the cart; elsewhere onto the open list. */
const quickFindForCart = () => model.tab === "kosarica";

/** The saved branches searched: all of them for a list, only the purchase store's for the cart. */
function quickFindBranches(): HomeBranch[] {
  if (!quickFindForCart()) return homeBranches;
  const store = purchaseStore();
  const branch = store ? homeBranchFor(store.name, homeBranches) : undefined;
  return branch ? [branch] : [];
}

function quickFindHtml(): string {
  const store = purchaseStore();
  return renderQuickFind(quickFind, {
    local: matchLocalProducts(model.products, quickFind.query),
    home: quickFindBranches(),
    escape: escapeHtml,
    // A purchase in a shop without a public price list has nothing to search.
    offerSetup: !quickFindForCart() || !!(store && chainForStoreName(store.name)),
  });
}

/** Redraws only the suggestions, so typing in the field keeps its focus and caret. */
function refreshQuickFind(): void {
  const slot = document.getElementById("quick-find-slot");
  if (!slot) return;
  slot.innerHTML = quickFindHtml();
  bindQuickFind();
}

function resetQuickFind(): void {
  window.clearTimeout(quickFindTimer);
  quickFindSeq++;
  Object.assign(quickFind, { query: "", busy: false, error: "", results: null, searchedQuery: "" });
}

/** Looks the typed name up in the saved branches once the user stops typing. */
function scheduleQuickSearch(): void {
  window.clearTimeout(quickFindTimer);
  if (!quickFindBranches().length || quickFind.query.trim().length < 2) return;
  quickFindTimer = window.setTimeout(() => void runQuickSearch(), 600);
}

async function runQuickSearch(): Promise<void> {
  const query = quickFind.query.trim();
  if (query.length < 2) return;
  const seq = ++quickFindSeq;
  Object.assign(quickFind, { busy: true, error: "", results: null });
  refreshQuickFind();
  // One search at a time, so a price list that is still downloading is not fetched twice.
  const chains = quickFindForCart() ? quickFindBranches().map(b => b.chain) : null;
  const run = quickFindRunning.then(() => seq === quickFindSeq ? retailSearchHome(query, chains) : null);
  quickFindRunning = run.catch(() => null);
  try {
    const results = await run;
    if (seq !== quickFindSeq || !results) return;
    Object.assign(quickFind, { results, searchedQuery: quickFind.query });
  } catch (error) {
    if (seq !== quickFindSeq) return;
    quickFind.error = `Cijene nisu dohvaćene: ${error}`;
  } finally {
    if (seq === quickFindSeq) {
      quickFind.busy = false;
      refreshQuickFind();
    }
  }
}

async function addSuggestedItem(item: { barcode: string | null; name: string; unit: Unit; priceCents: number; storeName: string; unitPriceCents?: number | null; basis?: string | null }, toast: string): Promise<void> {
  const list = currentList();
  if (!list || addingPlanned) return;
  // A quantity typed under "Količina, cijena i trgovina" holds for the picked article too;
  // a weight only with a price per kg, never multiplied by a package price.
  const typed = parseQuantity(model.draftPlanQty);
  const custom = typed !== null && (typed !== 1 || model.draftPlanUnit !== "kom");
  const sold = item.basis && item.unit !== "kom" ? { quantity: 1, unit: item.unit } : null;
  const amount = item.basis !== undefined
    ? offerAmount(custom ? { quantity: typed, unit: model.draftPlanUnit } : sold, { priceCents: item.priceCents, unitPriceCents: item.unitPriceCents ?? null, basis: item.basis ?? null })
    : { quantity: custom ? typed : 1, unit: custom ? model.draftPlanUnit : item.unit, priceCents: item.priceCents };
  addingPlanned = true;
  try {
    await addPlannedItem({ listId: list.id, barcode: item.barcode, name: item.name, quantity: amount.quantity, unit: amount.unit, estimatedPriceCents: amount.priceCents, storeName: item.storeName });
  } catch (error) {
    addingPlanned = false;
    showToast(`${item.name} nije dodan na popis: ${error}`);
    return;
  }
  if (custom && amount.unit !== model.draftPlanUnit) toast += ` ${item.name} se prodaje na komad, pa je dodan ${formatQuantity(amount.quantity)} kom.`;
  resetQuickFind();
  Object.assign(model, { draftPlanName: "", draftPlanQty: "1", draftPlanUnit: "kom", draftPlanPrice: "" });
  model.lists = await listShoppingLists().catch(() => model.lists);
  addingPlanned = false;
  render();
  document.getElementById("inp-plan-name")?.focus();
  showToast(toast);
}

/** A suggestion tapped in Kupnja: into the cart, or into the fields when its price is unknown. */
function addToCartFromSuggestion(item: { barcode: string; name: string; unit: Unit; priceCents: number; image: string | null; unitPriceCents?: number | null; basis?: string | null }): void {
  if (receiptSaving) return showToast("Račun se upravo sprema; dodaj artikl za trenutak.");
  resetQuickFind();
  if (!item.priceCents) {
    Object.assign(model, { draftBarcode: item.barcode, draftName: item.name, draftUnit: item.unit, draftQty: "1", draftPrice: "" });
    cartAmountTyped = false;
    render();
    document.getElementById("inp-price")?.focus();
    showToast(`Upiši cijenu za ${item.name} pa dodaj u košaricu.`);
    return;
  }
  const typed = cartAmountTyped ? parseQuantity(model.draftQty) : null;
  // On a list line still waiting, its planned amount decides which price fits (per kg or per piece).
  const planned = typed === null ? matchCartLine(cartState(), { barcode: item.barcode, name: item.name, quantity: 1, unit: item.unit, priceCents: 0, image: null }) : undefined;
  const plan = planned && cartOrigins.has(planned.id) && !cartTaken.has(planned.id) ? { quantity: planned.quantity, unit: planned.unit }
    // An own article sold per kg or L counts one kg or L, not one piece at the price per kg.
    : item.basis && item.unit !== "kom" ? { quantity: 1, unit: item.unit } : null;
  const amount = item.basis !== undefined
    ? offerAmount(typed === null ? plan : { quantity: typed, unit: model.draftUnit }, { priceCents: item.priceCents, unitPriceCents: item.unitPriceCents ?? null, basis: item.basis ?? null })
    : { quantity: typed ?? 1, unit: typed === null ? item.unit : model.draftUnit, priceCents: item.priceCents };
  const typedUnit = model.draftUnit;
  const note = addCartLine({ barcode: item.barcode, name: item.name, quantity: amount.quantity, unit: amount.unit, priceCents: amount.priceCents, image: item.image }, typed !== null);
  // A typed amount on a new line of the user's own is a change that pairing must keep.
  const own = !note && typed !== null ? model.cart[model.cart.length - 1] : undefined;
  if (own && !cartOrigins.has(own.id)) cartTaken.add(own.id);
  const piece = typed !== null && amount.unit !== typedUnit ? ` ${item.name} se prodaje na komad, pa je dodan ${formatQuantity(amount.quantity)} kom.` : "";
  cartAmountTyped = false;
  Object.assign(model, { draftName: "", draftBarcode: "", draftPrice: "", draftQty: "1", draftUnit: "kom" });
  renderInPlace();
  document.getElementById("inp-name")?.focus();
  showToast((note || `U košarici: ${item.name} · ${formatQuantity(amount.quantity)} ${amount.unit === "l" ? "L" : amount.unit} po ${formatCents(amount.priceCents)}`) + piece);
}

function bindQuickFind(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-qf-setup]").forEach(button => {
    button.onclick = () => {
      const from = model.tab === "kosarica" ? "kosarica" : "planer";
      const typed = from === "kosarica" ? model.draftName : model.draftPlanName;
      leavePage("trgovine");
      branchSetupReturnTab = from;
      if (from === "kosarica") model.draftName = typed; else model.draftPlanName = typed;
      model.tab = "trgovine";
      render();
      document.getElementById("branch-setup")?.scrollIntoView({ block: "start" });
      document.getElementById("branch-place")?.focus();
    };
  });
  document.querySelectorAll<HTMLButtonElement>("[data-qf-local]").forEach(button => {
    button.onclick = () => {
      const product = model.products.find(p => p.barcode === button.dataset.qfLocal);
      if (!product) return;
      const basis = ["kg", "g"].includes(product.default_unit) ? "kg" : ["l", "ml"].includes(product.default_unit) ? "L" : null;
      if (quickFindForCart()) {
        void storePriceText(product.barcode).then(price => {
          const cents = parseEuroCents(price) ?? 0;
          addToCartFromSuggestion({ barcode: product.barcode, name: product.name, unit: product.default_unit, priceCents: cents, image: product.image_data_url ?? null, unitPriceCents: basis ? cents : null, basis });
        });
        return;
      }
      const where = product.last_store_name ? ` · ${product.last_store_name} ${formatCents(product.last_price_cents)}` : "";
      // The store is the one the remembered price comes from; without a price there is none to name.
      void addSuggestedItem({ barcode: product.barcode, name: product.name, unit: product.default_unit, priceCents: product.last_price_cents, storeName: product.last_price_cents ? product.last_store_name : "", unitPriceCents: basis ? product.last_price_cents : null, basis }, `Dodano: ${product.name}${where}`);
    };
  });
  document.querySelectorAll<HTMLButtonElement>("[data-qf-offer]").forEach(button => {
    button.onclick = () => {
      const offer = quickFind.results ? rankOffers(quickFind.results)[Number(button.dataset.qfOffer)] : undefined;
      if (!offer) return;
      if (quickFindForCart()) {
        addToCartFromSuggestion({ barcode: offer.product.barcode ?? "", name: offer.product.name, unit: "kom", priceCents: offer.priceCents, image: null, unitPriceCents: offer.unitPriceCents, basis: offer.product.unit_basis ?? null });
        return;
      }
      void addSuggestedItem({ barcode: offer.product.barcode, name: offer.product.name, unit: "kom", priceCents: offer.priceCents, storeName: chainName(offer.chain), unitPriceCents: offer.unitPriceCents, basis: offer.product.unit_basis ?? null }, formatOfferToast(offer));
    };
  });
}

/** Redraws the page and keeps the branch picker in view; a full render starts at the top. */
function renderSetup(): void {
  render();
  document.getElementById("branch-setup")?.scrollIntoView({ block: "nearest" });
}

/**
 * A saved branch becomes one of the user's stores, so it is offered for lists,
 * purchases and receipts across the app. Returns a note for the toast.
 */
async function addStoresForBranches(): Promise<string> {
  const missing = chainsWithoutStore(model.stores, homeBranches);
  if (!missing.length) return "";
  const failed: string[] = [];
  for (const chain of missing) {
    const branch = homeBranches.find(h => h.chain === chain);
    try { await addStore(chainName(chain), branch ? branchName(branch.label) : "", "#1768D1"); }
    catch { failed.push(chainName(chain)); }
  }
  model.stores = await listStores();
  return failed.length ? ` Nisu dodane među trgovine: ${failed.join(", ")}. Dodaj ih ručno ispod.` : "";
}

function bindBranchSetup(): void {
  const form = document.getElementById("branch-place-form") as HTMLFormElement | null;
  const place = document.getElementById("branch-place") as HTMLInputElement | null;
  if (place) place.oninput = () => { branchSetup.place = place.value; };
  if (form) form.onsubmit = async event => {
    event.preventDefault();
    if (branchSetup.busy) return;
    branchSetup.place = place?.value ?? branchSetup.place;
    if (!branchSetup.place.trim()) { branchSetup.error = "Upiši grad ili poštanski broj."; renderSetup(); return; }
    branchSetup.error = "";
    if (!branchSetup.all || branchSetup.all.some(c => c.error)) {
      branchSetup.busy = true;
      renderSetup();
      try { branchSetup.all = await retailAllSources(); }
      catch (error) { branchSetup.error = `Poslovnice nisu učitane: ${error}`; }
      finally { branchSetup.busy = false; }
    }
    if (branchSetup.all) {
      // Chains the user already shops at (own stores) get their nearest branch picked in advance.
      const ownChains = model.stores.map(st => chainForStoreName(st.name)).filter((c): c is string => !!c);
      branchSetup.picked = suggestPicks(branchSetup.all, branchSetup.place, homeBranches, ownChains);
      const near = branchesNear(branchSetup.all, branchSetup.place);
      if (![...near.values()].some(sources => sources.length)) branchSetup.error = "Za to mjesto nije nađena nijedna poslovnica. Probaj drugi grad ili poštanski broj.";
    }
    renderSetup();
  };
  document.querySelectorAll<HTMLSelectElement>("[data-branch-pick]").forEach(select => {
    select.onchange = () => { branchSetup.picked[select.dataset.branchPick!] = select.value; renderSetup(); };
  });
  const save = document.querySelector<HTMLButtonElement>("[data-branch-save]");
  if (save) save.onclick = async () => {
    const urls = Object.values(branchSetup.picked).filter(Boolean);
    // "Ne koristim" for a chain already saved removes its branch.
    const dropped = Object.entries(branchSetup.picked).filter(([chain, url]) => !url && homeBranches.some(h => h.chain === chain)).map(([chain]) => chain);
    if ((!urls.length && !dropped.length) || branchSetup.busy) return;
    try {
      for (const chain of dropped) homeBranches = await removeRetailHomeBranch(chain);
      if (urls.length) homeBranches = await setRetailHomeBranches(urls);
      Object.assign(branchSetup, { error: "", picked: {} });
      const added = await addStoresForBranches();
      keepPurchaseStore(model.stores);
      const back = branchSetupReturnTab;
      branchSetupReturnTab = null;
      if (back) {
        // Back where the stores were chosen from, and the typed name is looked up at once.
        model.tab = back;
        if (back === "kosarica" && !purchaseStore()) {
          model.selectedStoreId = defaultStoreId(model.stores);
          await syncWaitingLines();
        }
        resetQuickFind();
        quickFind.query = back === "kosarica" ? model.draftName : model.draftPlanName;
      }
      render();
      if (back) {
        document.getElementById(back === "kosarica" ? "inp-name" : "inp-plan-name")?.focus();
        scheduleQuickSearch();
      }
      showToast(homeBranches.length ? `Tvoje poslovnice: ${homeBranches.map(h => chainName(h.chain)).join(", ")}.${added}` : "Nema spremljenih poslovnica; cijene se neće tražiti same.");
    } catch (error) {
      branchSetup.error = `Poslovnice nisu spremljene: ${error}`;
      renderSetup();
    }
  };
  document.querySelectorAll<HTMLButtonElement>("[data-store-remove]").forEach(button => {
    button.onclick = () => { confirmRemoveStore = button.dataset.storeRemove!; renderInPlace(); };
  });
  document.querySelectorAll<HTMLButtonElement>("[data-store-remove-cancel]").forEach(button => {
    button.onclick = () => { confirmRemoveStore = null; renderInPlace(); };
  });
  document.querySelectorAll<HTMLButtonElement>("[data-store-remove-confirm]").forEach(button => {
    button.onclick = async () => {
      const row = myStoreRows(model.stores, homeBranches).find(r => r.name === button.dataset.storeRemoveConfirm);
      if (!row) return;
      if (row.store && row.store.id === model.selectedStoreId && model.cart.length) {
        confirmRemoveStore = null;
        renderInPlace();
        showToast(`U košarici je kupnja u trgovini ${row.name}. Spremi račun ili isprazni košaricu, pa makni trgovinu.`);
        return;
      }
      button.disabled = true;
      try {
        if (row.branch) homeBranches = await removeRetailHomeBranch(row.branch.chain);
        if (row.store) await archiveStore(row.store.sync_id);
      } catch (error) {
        homeBranches = await retailHomeBranches().catch(() => homeBranches);
        model.stores = await listStores().catch(() => model.stores);
        confirmRemoveStore = null;
        renderInPlace();
        showToast(`${row.name} nije do kraja maknut: ${error}`);
        return;
      }
      model.stores = await listStores().catch(() => model.stores);
      if (!model.stores.some(s => s.id === model.selectedStoreId)) model.selectedStoreId = model.cart.length ? 0 : defaultStoreId(model.stores);
      confirmRemoveStore = null;
      renderInPlace();
      showToast(`${row.name} više nije među tvojim trgovinama. Spremljeni računi ostaju.`);
    };
  });
}

/** The store a hand-typed item gets: the one chosen, else the open list's own store. */
function planStore(list: ShoppingList | undefined): string {
  return model.draftPlanStore ?? list?.store_name ?? "";
}

/** Stores offered for a list item, in a steady order; `current` is always among them. */
function storeNamesWith(current: string): string[] {
  return storeChoices([...model.stores.map(s => s.name), ...homeBranches.map(h => chainName(h.chain)), current], []);
}

/** Stores offered for a hand-typed item. */
function planStoreChoices(list: ShoppingList | undefined): string[] {
  return storeNamesWith(planStore(list));
}

/** The list item whose dialog is open. */
function editingPlanItem(): PlannedItem | undefined {
  return editingPlanItemId === null ? undefined : currentList()?.items.find(item => item.id === editingPlanItemId);
}

function renderPlaner(): string {
  const list = currentList();
  const items = list?.items ?? [];
  const checked = items.filter(i => i.checked).length;
  const remaining = items.filter(i => !i.checked);
  const lineTotal = (item: typeof items[number]) => calcLineCents(item.quantity, item.unit, item.estimated_price_cents);
  const total = items.reduce((sum, i) => sum + lineTotal(i), 0);
  const remainingTotal = remaining.reduce((sum, i) => sum + lineTotal(i), 0);
  return `${pageHeader("Popisi", "Pripremite kupnju i označite kupljene artikle.", `<div class="header-actions"><button class="btn btn-outline" id="btn-new-list" aria-expanded="${model.newListOpen}" ${model.newListBusy ? "disabled" : ""}>${icon("plus")} Novi popis</button></div>`)}
    ${renderListCards(model.lists, list?.id, escapeHtml)}
    ${model.newListOpen ? `<section class="card no-print" aria-label="Novi popis" aria-busy="${model.newListBusy}"><h2>Novi popis za kupnju</h2><form id="new-list-form" class="row-wrap">
      <label class="field grow">Naziv popisa<input id="inp-new-list" value="${escapeHtml(model.draftNewList)}" placeholder="Npr. Tjedna nabavka" required ${model.newListBusy ? "disabled" : ""} /></label>
      <label class="field">Trgovina<select id="sel-list-store" ${model.newListBusy ? "disabled" : ""}><option value="" ${model.draftNewListStoreId === null ? "selected" : ""}>Sve trgovine</option>${model.stores.map(s => `<option value="${s.id}" ${s.id === model.draftNewListStoreId ? "selected" : ""}>${escapeHtml(s.name)}</option>`).join("")}</select></label>
      ${canShareLists() ? `<label class="field shared-toggle"><span><input type="checkbox" id="chk-list-shared" ${model.draftNewListShared ? "checked" : ""} ${model.newListBusy ? "disabled" : ""} /> Zajednički popis</span><span class="item-sub">Vide ga i uređuju svi članovi obitelji i tvoji uređaji.</span></label>` : ""}
      <button class="btn btn-primary" id="btn-create-list" type="submit" ${model.newListBusy ? "disabled" : ""}>${model.newListBusy ? "Spremanje…" : "Kreiraj popis"}</button></form>
      ${model.newListError ? `<p class="error-inline" role="alert">${escapeHtml(model.newListError)}</p>` : ""}</section>` : ""}
    ${list ? `<section class="card plan-add no-print"><div class="row"><input id="inp-plan-name" aria-label="Artikl za popis" value="${escapeHtml(model.draftPlanName)}" placeholder="Traži ili upiši artikl… (npr. linolada)" autocomplete="off" /><button class="btn btn-primary" id="btn-add-planned">Dodaj</button></div>
      <div id="quick-find-slot" aria-live="polite">${quickFindHtml()}</div>
      <details class="plan-details" id="plan-details" ${planDetailsOpen || model.draftPlanPrice || model.draftPlanQty !== "1" || model.draftPlanUnit !== "kom" || model.draftPlanStore !== null ? "open" : ""}><summary>Količina, cijena i trgovina</summary><div class="row-wrap">
        <label class="field grow">Količina<input id="inp-plan-qty" inputmode="decimal" value="${escapeHtml(model.draftPlanQty)}" /></label>
        <label class="field grow">Jedinica<select id="inp-plan-unit">${unitOptions(model.draftPlanUnit)}</select></label>
        <label class="field grow">Cijena (€)<input id="inp-plan-price" inputmode="decimal" value="${escapeHtml(model.draftPlanPrice)}" placeholder="0,00" /></label>
        <label class="field grow">Trgovina<select id="inp-plan-store"><option value="">${NO_STORE_LABEL}</option>${planStoreChoices(list).map(name => `<option value="${escapeHtml(name)}" ${storeKey(name) === storeKey(planStore(list)) ? "selected" : ""}>${escapeHtml(name)}</option>`).join("")}</select></label>
      </div></details></section>
      <section class="card plan-progress"><div class="row space-between plan-title"><h2>${escapeHtml(list.name)}</h2>${(!list.shared || canShareLists()) && model.confirmDeleteListId !== list.id ? `<button class="text-button btn-danger-ghost no-print" id="btn-delete-list">Obriši popis</button>` : ""}</div>
      ${model.confirmDeleteListId === list.id ? `<div class="delete-confirm" id="delete-list-confirm" role="alert"><p>Sigurno obrisati „${escapeHtml(list.name)}”?${list.shared ? " Nestat će i svim članovima obitelji." : ""}</p><div class="row-wrap"><button class="btn btn-danger" id="btn-delete-list-confirm">Obriši popis</button><button class="btn btn-outline" id="btn-delete-list-cancel">Odustani</button></div></div>` : ""}
      <div class="row space-between"><span class="item-sub">${isListDone(items) ? "Sve je kupljeno · popis je završen" : `${checked} od ${items.length} kupljeno`}</span><strong class="item-price">${escapeHtml(formatCents(total))}</strong></div><div class="progress-track" role="progressbar" aria-label="Kupljeni artikli" aria-valuemin="0" aria-valuemax="${Math.max(items.length, 1)}" aria-valuenow="${checked}"><div class="progress-fill" style="width:${items.length ? checked / items.length * 100 : 0}%"></div></div></section>
      <div class="plan-layout"><section class="card plan-items" aria-label="Stavke popisa ${escapeHtml(list.name)}">
        ${items.length ? renderPlanItems(items, escapeHtml) : '<div class="empty-state"><h2>Što trebate kupiti?</h2><p>Dodajte prvi artikl na ovaj popis.</p></div>'}
      </section><section class="card plan-summary"><div class="row space-between"><span class="item-sub">Preostalo · ${remaining.length} artikala</span><strong class="checkout-total">${escapeHtml(formatCents(remainingTotal))}</strong></div>
        <button class="btn btn-primary" id="btn-transfer-cart" ${remaining.length ? "" : "disabled"} aria-expanded="${shopChooserListId === list.id}">Kreni u kupnju</button>
        ${shopChooserListId === list.id ? `<div class="shop-chooser" role="group" aria-label="U kojoj si trgovini?"><p class="item-sub">U kojoj si trgovini?</p><div class="row-wrap">${shopOptions(list).map(o => `<button class="btn btn-outline" type="button" data-shop-at="${escapeHtml(o.key)}" data-shop-label="${escapeHtml(o.label)}" data-shop-store="${o.storeId ?? ""}">${escapeHtml(o.label)}${o.left ? ` · ${o.left}` : ""}</button>`).join("")}</div>${model.stores.length ? "" : `<form id="shop-new-store" class="row-wrap"><input id="shop-new-store-name" aria-label="Naziv trgovine" placeholder="Naziv trgovine, npr. Konzum" style="flex:1 1 180px;" value="${escapeHtml(shopNewStoreName)}" /><button class="btn btn-primary" type="submit">Kreni</button></form>`}</div>` : ""}
        <p class="item-sub">${storesLeft(items).length ? "U košaricu idu artikli te trgovine i oni bez trgovine." : "Preostali artikli idu u košaricu."} Spremljen račun ih označi kupljenima.</p><button class="text-button" data-goto="cijene">Usporedi cijene popisa →</button>
        <button class="text-button no-print" id="btn-export-list" ${items.length ? "" : "disabled"}>Izvezi u Excel</button>
        ${canShareLists() ? `<button class="text-button no-print" id="btn-toggle-shared" ${model.shareBusy ? "disabled" : ""}>${list.shared ? "Prestani dijeliti" : "Podijeli s obitelji"}</button><p class="item-sub">${list.shared ? "Popis vide i uređuju svi članovi obitelji. Ako prestaneš dijeliti, vraća se među tvoje privatne popise sa svim artiklima." : "Popis će vidjeti i uređivati svi članovi obitelji."}</p>` : ""}
      </section></div>` : `<section class="card empty-state">${icon("planer")}<h2>Vaš prvi popis za kupnju</h2><p>Odaberite Novi popis i zapišite što trebate.</p></section>`}`;
}

/** The receipts the Računi view shows for its search and store filter. */
function visibleReceipts(): ReceiptSummary[] {
  const query = model.receiptSearch.trim().toLocaleLowerCase("hr");
  return model.receipts.filter(r => (!model.receiptStore || r.store_name === model.receiptStore)
    && `${r.store_name} ${r.items.map(i => i.name).join(" ")} ${formatDate(r.created_at)}`.toLocaleLowerCase("hr").includes(query));
}

/** What the export holds, in words, for the top of the spreadsheet. */
function receiptSelectionText(): string {
  const parts = [model.receiptStore || "Sve trgovine"];
  if (model.receiptSearch.trim()) parts.push(`pretraga „${model.receiptSearch.trim()}”`);
  return parts.join(", ");
}

function renderReceipts(): string {
  const query = model.receiptSearch.trim().toLocaleLowerCase("hr");
  const receipts = visibleReceipts();
  const total = receipts.reduce((sum, r) => sum + r.receipt_total_cents, 0);
  return `${pageHeader("Računi", "Povijest kupnje i spremljene stavke na jednom mjestu.", `<button class="btn btn-outline no-print" id="btn-export-receipts" ${receipts.length ? "" : "disabled"}>Izvezi u Excel</button>`)}
    <div class="receipt-filters no-print"><input id="receipt-search" aria-label="Pretraži račune" placeholder="Trgovina, artikl ili datum…" value="${escapeHtml(model.receiptSearch)}" /><select id="receipt-store" aria-label="Filtriraj račune po trgovini"><option value="">Sve trgovine</option>${[...new Set(model.receipts.map(r => r.store_name))].map(name => `<option ${model.receiptStore === name ? "selected" : ""} value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join("")}</select></div>
    <section class="card receipt-summary"><div><span class="item-sub">${receipts.length} spremljenih računa${query || model.receiptStore ? " u odabiru" : ""}</span><div class="big-stat">${escapeHtml(formatCents(total))}</div></div><p class="item-sub">Zbroj unesenih iznosa računa.</p></section>
    <div class="receipt-list">${receipts.length ? receipts.map(r => `<button class="card receipt-card" data-receipt-id="${r.id}"><div class="receipt-icon">${icon("racuni")}</div><div class="item-copy"><strong>${escapeHtml(r.store_name)}</strong><span class="item-sub">${escapeHtml(formatDate(r.created_at))} · ${r.items.length} stavki</span>${r.difference_cents === 0 ? "" : `<span class="item-sub">Razlika ${escapeHtml(formatCents(r.difference_cents))}</span>`}</div><div class="receipt-amount"><strong>${escapeHtml(formatCents(r.receipt_total_cents))}</strong><span class="item-sub">Otvori račun →</span></div></button>`).join("") : `<section class="card empty-state">${icon("racuni")}<h2>${model.receipts.length ? "Nema računa za ovaj odabir" : "Još nema spremljenih računa"}</h2><p>${model.receipts.length ? "Promijenite pretragu ili trgovinu." : "Nakon kupnje spremite račun iz košarice."}</p><button class="btn btn-outline" data-goto="kosarica">Otvori kupnju</button></section>`}</div>`;
}

function renderReceiptDialog(): string {
  const r = model.selectedReceipt;
  if (!r) return "";
  return `<div class="modal-backdrop receipt-dialog"><section class="modal-card" role="dialog" aria-modal="true" aria-labelledby="receipt-title"><div class="row space-between no-print"><span class="pill">SPREMLJEN RAČUN</span><button class="icon-button" data-close-dialog aria-label="Zatvori račun">${icon("close")}</button></div><div><h2 id="receipt-title">${escapeHtml(r.store_name)}</h2><p class="item-sub">${escapeHtml(formatDate(r.created_at))} · ${r.items.length} stavki</p></div>
    <div class="receipt-lines">${r.items.map(i => `<div class="basket-row"><div class="item-copy"><strong>${escapeHtml(i.name)}</strong><span class="item-sub">${formatQuantity(i.quantity)} ${i.unit === "l" ? "L" : i.unit} × ${escapeHtml(formatCents(i.unit_price_cents))}${["g", "kg"].includes(i.unit) ? "/kg" : ["l", "ml"].includes(i.unit) ? "/L" : ""}</span></div><strong>${escapeHtml(formatCents(i.total_cents))}</strong></div>`).join("")}</div>
    <dl class="receipt-totals"><div><dt>Zbroj stavki</dt><dd>${escapeHtml(formatCents(r.cart_total_cents))}</dd></div><div><dt>Iznos računa</dt><dd>${escapeHtml(formatCents(r.receipt_total_cents))}</dd></div><div><dt>Razlika</dt><dd>${escapeHtml(formatCents(r.difference_cents))}</dd></div></dl>
    ${r.difference_cents === 0 ? "" : '<p class="match-status unmatched">Zabilježena je razlika između zbroja stavki i iznosa računa.</p>'}<p class="caption">Uspoređuju se uneseni iznosi.</p>
    ${confirmDeleteReceipt ? `<div class="delete-confirm no-print" role="alert"><p>Obrisati ovaj račun? Nestat će iz Računa i iz zbroja potrošnje.</p><div class="row-wrap"><button class="btn btn-danger" id="btn-delete-receipt-confirm">Obriši račun</button><button class="btn btn-outline" id="btn-delete-receipt-cancel">Odustani</button></div></div>` : ""}
    <div class="dialog-actions no-print">${confirmDeleteReceipt ? "" : '<button class="text-button btn-danger-ghost" id="btn-delete-receipt">Obriši račun</button>'}<button class="btn btn-outline" id="btn-print-saved">Ispis</button><button class="btn btn-primary" id="btn-export-saved">Izvezi u Excel</button></div></section></div>`;
}

function renderKatalog(): string {
  const selectedImg = sanitizeImageUrl(model.selectedProduct?.image_data_url);
  return `
    ${pageHeader("Katalog artikala", "Pretražite bazu barkodova, dodajte fotografiju proizvoda i pratite zadnje cijene.")}

    <div class="card">
      <div class="row-wrap" style="margin-bottom: 12px;">
        <input id="inp-cat-barcode" value="${escapeHtml(model.draftCatBarcode)}" placeholder="Barkod" style="width:140px;" />
        <input id="inp-cat-name" value="${escapeHtml(model.draftCatName)}" placeholder="Naziv artikla" style="flex:1;" />
        <label class="btn btn-outline" style="cursor:pointer;">
          📷 Uslikaj / Slika
          <input id="inp-cat-photo" type="file" accept="image/*" capture="environment" style="display:none;" />
        </label>
        <button class="btn btn-primary" id="btn-save-product">Spremi artikl →</button>
      </div>
      <input id="inp-cat-search" value="${escapeHtml(model.productSearch)}" placeholder="Pretraži po nazivu ili barkodu..." style="width:100%;" />
    </div>

    ${
      model.selectedProduct
        ? `
      <div class="card">
        <div class="row space-between" style="margin-bottom:10px;">
          <div class="row">
            <div class="item-thumb">
              ${
                selectedImg
                  ? `<img src="${escapeHtml(selectedImg)}" alt="" />`
                  : escapeHtml(model.selectedProduct.name.slice(0, 1).toUpperCase())
              }
            </div>
            <div>
              <span class="pill">DETALJ ARTIKLA I USPOREDBA CIJENA PO TRGOVINAMA</span>
              <div class="item-title" style="font-size:17px;margin-top:4px;">${escapeHtml(model.selectedProduct.name)} (${escapeHtml(model.selectedProduct.barcode)})</div>
            </div>
          </div>
          <button class="btn btn-outline" id="btn-close-detail">Zatvori detalj</button>
        </div>
        <div class="list-container">
          ${
            model.selectedProductPrices.length === 0
              ? `<div class="item-sub">Za ovaj artikl zabilježena je zadnja cijena: ${escapeHtml(formatCents(model.selectedProduct.last_price_cents))} (${escapeHtml(model.selectedProduct.last_store_name || "Trgovina")}).</div>`
              : model.selectedProductPrices
                  .map(
                    (sp) => `
              <div class="list-row">
                <div>
                  <div class="item-title">${escapeHtml(sp.store_name)}</div>
                  <div class="item-sub">Ažurirano: ${escapeHtml(sp.updated_at.slice(0, 10))}</div>
                </div>
                <div class="row">
                  ${sp.is_cheapest ? `<span class="pill success">★ NAJJEFTINIJE</span>` : ""}
                  <div class="item-price">${escapeHtml(formatCents(sp.price_cents))}</div>
                </div>
              </div>`,
                  )
                  .join("")
          }
        </div>
      </div>`
        : ""
    }

    <div class="list-container">
      ${
        model.products.length === 0
          ? `<div class="card item-sub">Nema pronađenih artikala. Dodajte proizvod skeniranjem ili unosom iznad.</div>`
          : model.products
              .map((p) => {
                const safeImg = sanitizeImageUrl(p.image_data_url);
                return `
          <div class="list-row" style="cursor:pointer;" data-inspect-product="${escapeHtml(p.barcode)}">
            <div class="list-row-left">
              <div class="item-thumb">
                ${safeImg ? `<img src="${escapeHtml(safeImg)}" alt="" />` : escapeHtml(p.name.slice(0, 1).toUpperCase())}
              </div>
              <div>
                <div class="item-title">${escapeHtml(p.name)}</div>
                <div class="item-sub">${escapeHtml(p.category)} • Barkod: ${escapeHtml(p.barcode)} • ${escapeHtml(p.last_store_name || "Nepoznato")}</div>
              </div>
            </div>
            <div class="row">
              <span class="btn btn-subtle" style="padding:5px 10px;font-size:11px;">Usporedi cijene →</span>
              <div class="item-price">${escapeHtml(formatCents(p.last_price_cents))}</div>
            </div>
          </div>`;
              })
              .join("")
      }
    </div>
  `;
}

function renderTrgovine(): string {
  return `
    ${pageHeader("Moje trgovine", "Trgovine u kojima kupuješ. Nude se na popisima, u kupnji i na računima; poslovnice s cjenikom pamte se na ovom uređaju.")}

    <div class="list-container">
      ${myStoreRows(model.stores, homeBranches)
        .map(({ name, store, branch }) => {
          const safeColor = sanitizeColor(store?.color ?? "#1768D1");
          const where = branch ? `Poslovnica: ${escapeHtml(branchName(branch.label))} · cijene se traže same`
            : "Bez poslovnice s cjenikom";
          return `
        <div class="list-row">
          <div class="list-row-left">
            <div class="item-thumb" style="background:${safeColor}18;color:${safeColor};">
              ${escapeHtml(name.slice(0, 1).toUpperCase())}
            </div>
            <div>
              <div class="item-title">${escapeHtml(name)}</div>
              <div class="item-sub">${where}</div>
            </div>
          </div>
          ${confirmRemoveStore === name
            ? `<div class="row-wrap" role="alert"><span class="item-sub">Maknuti iz tvojih trgovina?</span><button class="btn btn-danger" type="button" data-store-remove-confirm="${escapeHtml(name)}">Makni</button><button class="btn btn-outline" type="button" data-store-remove-cancel>Odustani</button></div>`
            : `<div class="row-wrap">
            ${store ? `<button class="btn btn-subtle" data-store-plan="${escapeHtml(store.id)}">Kreiraj popis →</button>` : ""}
            <button class="icon-button btn-danger-ghost" type="button" data-store-remove="${escapeHtml(name)}" aria-label="Makni ${escapeHtml(name)} iz mojih trgovina">×</button>
          </div>`}
        </div>`;
        })
        .join("") || '<section class="card empty-state"><h2>Još nemaš trgovina</h2><p>Odaberi poslovnice u svom mjestu ili dodaj trgovinu ručno.</p></section>'}
    </div>

    ${renderBranchSetup(branchSetup, escapeHtml, homeBranches.map(h => h.chain))}

    <section class="card" aria-label="Dodaj drugu trgovinu">
      <h2>Dodaj drugu trgovinu</h2>
      <p class="item-sub">Za trgovinu bez javnog cjenika, npr. pekaru ili tržnicu.</p>
      <div class="row-wrap">
        <input id="inp-store-name" aria-label="Naziv trgovine" value="${escapeHtml(model.draftStoreName)}" placeholder="Naziv trgovine (npr. Pekara)" style="flex:2 1 200px;" />
        <input id="inp-store-loc" aria-label="Mjesto" value="${escapeHtml(model.draftStoreLoc)}" placeholder="Mjesto (neobvezno)" style="flex:1 1 140px;" />
        <button class="btn btn-outline" id="btn-add-store">Dodaj trgovinu</button>
      </div>
    </section>
  `;
}

function peerSyncRecord(peerId: string): PeerSyncRecord | undefined {
  return model.lanStatus?.peers.find(peer => peer.peer_public_key === peerId);
}

const viewHelpers: ViewHelpers = { escapeHtml, formatDate, sharedListNames };

function familyState(): FamilyViewState {
  return { ...model, progress: syncTracker.progress };
}

function renderSync(): string {
  if (syncDetailsOpen) return renderSyncOverview(familyState(), viewHelpers);
  return renderFamily(familyState(), viewHelpers)
    + '<div class="family-footer"><button class="btn btn-outline" data-show-sync-status>Tijek sinkronizacije</button><button class="text-button" data-goto="pregled">Pregled potrošnje</button></div>';
}

function renderPairingDialog(): string {
  return renderPairingView(model, viewHelpers);
}

function renderMemberDialog(): string {
  return renderMemberView(familyState(), viewHelpers);
}

function renderAdvanced(): string {
  const st = model.ledgerStats;
  return `${pageHeader("Napredne postavke", "Postavke mreže, održavanje i tehnički podaci.", '<button class="btn btn-outline" data-goto="sync">Natrag na obitelj</button>')}
    <section class="card"><h2>Naziv mreže</h2><div class="row-wrap"><label class="field grow">Naziv<input id="inp-network-name" value="${escapeHtml(model.draftNetworkName ?? st?.network_name ?? "Obiteljska mreža")}" /></label><button class="btn btn-primary" id="btn-save-net-name">Spremi naziv</button></div></section>
    <section class="card"><h2>Knjiga verzija</h2><dl class="technical-stats"><div><dt>Identitet uređaja</dt><dd>${escapeHtml(st?.node_id ?? "—")}</dd></div><div><dt>Aktivni zapisi</dt><dd>${st?.unique_records ?? 0}</dd></div><div><dt>Verzije</dt><dd>${st?.total_versions ?? 0}</dd></div><div><dt>Oznake arhiviranja</dt><dd>${st?.tombstones ?? 0}</dd></div><div><dt>Poznati čvorovi (Frontier)</dt><dd>${st?.frontier_nodes ?? 0}</dd></div><div><dt>Veličina baze</dt><dd>${formatQuantity((st?.db_size_bytes ?? 0) / 1024)} KB</dd></div></dl>
    <details><summary>Kako radi održavanje</summary><p class="item-sub">Pri pokretanju i svakog sata provjerava se održavanje. Najviše jednom dnevno sažimaju se suvišne međuv­erzije starije od 30 dana ili iznad zadnje 3 verzije. Posljednje verzije, oznake arhiviranja, dokazi ovlasti i zapisi koji čekaju primjenu ostaju sačuvani. Nakon sažimanja SQLite VACUUM oslobađa prostor.</p></details><button class="btn btn-outline" id="btn-compact-ledger">Očisti stare verzije</button></section>
    <section class="card"><h2>Način razmjene</h2><p>Automatska TLS 1.3 LAN razmjena i potpisani .list2cart paketi.</p><p class="item-sub">LAN servis: ${model.lanStatus?.running ? (model.lanStatus.paused ? "pauziran" : `aktivan (${escapeHtml(model.lanStatus.exchange_addr || "—")})`) : "zaustavljen"}. Legacy PocketBase uvoz služi samo za stari uvoz trgovina i sve promjene zapisuje kroz potpisani zapis promjena.</p></section>
    ${renderIdentityConflicts()}`;
}

function comparisonLines() {
  const listId = model.comparisonSource.startsWith("list:") ? Number(model.comparisonSource.slice(5)) : null;
  return listId === null ? model.cart : model.lists.find(l => l.id === listId)?.items ?? [];
}

async function refreshComparisons(): Promise<void> {
  if (model.comparisonBusy) return;
  model.comparisonBusy = true; model.comparisonError = ""; model.comparisonLoaded = false; render();
  try {
    const lines = comparisonLines();
    const products = await listProducts();
    const barcodes = [...new Set(lines.map(line => resolveBasketProduct(line, products)?.barcode).filter((v): v is string => !!v))];
    const prices = new Map(await Promise.all(barcodes.map(async barcode => [barcode, await getProductStorePrices(barcode)] as const)));
    model.comparisons = compareBasket(lines, products, prices);
    model.comparisonLoaded = true;
  } catch (e) { model.comparisonError = `Cijene nisu dohvaćene: ${e}`; model.comparisons = []; }
  finally { model.comparisonBusy = false; render(); }
}

function renderPrices(): string {
  const lines = comparisonLines();
  const complete = model.comparisons.filter(c => c.missing.length === 0);
  const partial = model.comparisons.filter(c => c.missing.length > 0);
  const row = (c: BasketComparison, best = false) => `<div class="comparison-row ${best ? "best-price" : ""}"><div class="item-copy"><strong>${escapeHtml(c.store)}</strong><span class="item-sub">${c.matched}/${c.count} artikala · ${c.missing.length ? "podzbroj poznatih cijena" : "isti artikli i količine"}</span><span class="item-sub">Najstarija cijena: ${escapeHtml(formatDate(c.oldestPrice))}</span>${c.missing.length ? `<span class="item-sub">Nedostaje: ${escapeHtml(c.missing.join(", "))}</span>` : ""}</div><strong class="comparison-price">${escapeHtml(formatCents(c.totalCents))}</strong></div>`;
  return `${pageHeader("Cijene iste košarice", "Usporedba istih artikala i količina prema zabilježenim cijenama.")}
    <section class="card comparison-controls"><label class="field grow">Popis za usporedbu<select id="comparison-source" ${model.comparisonBusy ? "disabled" : ""}><option value="cart" ${model.comparisonSource === "cart" ? "selected" : ""}>Aktivna košarica</option>${model.lists.map(l => `<option value="list:${l.id}" ${model.comparisonSource === `list:${l.id}` ? "selected" : ""}>${escapeHtml(l.name)}</option>`).join("")}</select></label><button class="btn btn-primary" id="btn-refresh-prices" ${model.comparisonBusy ? "disabled" : ""}>${model.comparisonBusy ? "Dohvaćanje…" : "Usporedi cijene"}</button></section>
    <div role="status" aria-live="polite">${model.comparisonError ? `<div class="card error-message">${escapeHtml(model.comparisonError)}</div>` : ""}${model.comparisonBusy ? '<p class="item-sub">Učitavanje zabilježenih cijena…</p>' : ""}</div>
    ${model.comparisonLoaded ? complete.length ? `<section class="card"><h2>Potpune košarice · ${lines.length}/${lines.length} artikala</h2>${complete.map((c, i) => row(c, i === 0 && complete.length > 1)).join("")}</section>` : '<section class="card"><h2>Još nema potpune košarice za usporedbu</h2><p class="item-sub">Potrebna je cijena svakog artikla u istoj trgovini. Artikl prepoznajemo po barkodu ili jedinstvenom nazivu iz kataloga.</p></section>' : ""}
    ${model.comparisonLoaded && partial.length ? `<section class="card"><h2>Nepotpune košarice · izvan poretka</h2><p class="item-sub">Podzbrojevi nisu cijena cijelog popisa.</p>${partial.map(c => row(c)).join("")}</section>` : ""}
    ${complete.length > 1 && model.comparisonLoaded ? `<p class="savings-note">Razlika između najviše i najniže potpune košarice: ${escapeHtml(formatCents(complete.at(-1)!.totalCents - complete[0].totalCents))} (${escapeHtml(formatCents(complete.at(-1)!.totalCents))} − ${escapeHtml(formatCents(complete[0].totalCents))}).</p>` : ""}
    ${!lines.length ? '<section class="card empty-state"><h2>Odaberite popis s artiklima</h2><p>Dodajte artikle na popis ili u košaricu pa usporedite cijene.</p><button class="btn btn-outline" data-goto="planer">Otvori popise</button></section>' : ""}
    <p class="item-sub">Cijene ne potvrđuju dostupnost na polici. Uvjeti kartica vjernosti nisu evidentirani u ovim podacima.</p>`;
}

function conflictLabel(group: IdentityConflict, id: string): string {
  const store = model.stores.find(s => s.sync_id === id);
  const product = model.products.find(p => p.sync_id === id);
  return group.entity === "stores"
    ? `${store?.name ?? group.value} · ${store?.location || "Bez lokacije"}`
    : `${product?.name ?? group.value} · ${product ? formatCents(product.last_price_cents) : ""}`;
}

function renderIdentityConflicts(): string {
  return renderConflictView(model, viewHelpers, conflictLabel);
}

async function refreshConflictData(): Promise<void> {
  const [conflicts, stores, products, receipts, lists, stats, incomplete] = await Promise.all([
    identityConflicts(), listStores(), listProducts(), listReceipts(), listShoppingLists(), getLedgerStats(), incompleteReceiptCount(),
  ]);
  model.conflicts = conflicts; model.stores = stores; model.products = products;
  model.receipts = receipts; model.lists = lists;
  model.ledgerStats = stats;
  model.incompleteReceipts = incomplete;
  // A purchase in progress keeps no silent replacement store; it asks for one instead.
  keepPurchaseStore(stores);
}

function renderSyncProgress(): string {
  return renderProgressView(syncTracker.progress, viewHelpers);
}

function offerPackageDownload(json: string, prefix: string): void {
  const url = URL.createObjectURL(new Blob([json], {type:"application/json"}));
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = `${prefix}_${new Date().toISOString().slice(0,10)}.list2cart.json`;
    link.click();
  } finally { URL.revokeObjectURL(url); }
}

async function trackPackageExport(role: PeerRole, filter?: string | null): Promise<void> {
  let json = "";
  let savedPath: string | null = null;
  await syncTracker.run(role === "own_device" ? "Izvoz osobnog paketa" : "Izvoz obiteljskih popisa",[
    {label:"Priprema podataka i izrada paketa",action:async () => {json=await exportSyncBundleJson(role,filter);}},
    {label:"Spremanje datoteke paketa",action:async () => {
      savedPath = await saveSyncPackage(json,role === "family_member");
      if (!savedPath) offerPackageDownload(json,role === "own_device" ? "List2Cart_SVE" : "List2Cart_OBITELJ_LISTE");
    }},
  ],() => `${savedPath ? `Paket spremljen: ${savedPath}.` : "Paket je pripremljen za spremanje."} Primitak na drugom uređaju još nije potvrđen.`);
}

function render(): void {
  const root = document.getElementById("app");
  if (!root) return;
  viewStale = false;

  let content = "";
  switch (model.tab) {
    case "pregled":
      content = renderPregled();
      break;
    case "kosarica":
      content = renderKosarica();
      break;
    case "planer":
      content = renderPlaner();
      break;
    case "racuni":
      content = renderReceipts();
      break;
    case "katalog":
      content = renderKatalog();
      break;
    case "cijene":
      content = renderPrices();
      break;
    case "trgovine":
      content = renderTrgovine();
      break;
    case "sync":
      content = renderSync();
      break;
    case "about":
      content = renderAbout(appMetadata, viewHelpers);
      break;
    case "napredno":
      content = renderAdvanced();
      break;
  }

  root.innerHTML = `
    <div class="app-shell">
      ${renderSidebar()}
      <main class="main-content">
          ${renderProductTabs(model.tab)}
          <div role="status" aria-live="polite" aria-atomic="true">${model.tab === "sync" && syncDetailsOpen ? "" : renderSyncProgress()}</div>
          ${model.incompleteReceipts ? `<div class="card" role="status">Računi koji čekaju dovršetak prijenosa: ${model.incompleteReceipts}. Prikazat će se kada stignu sve potvrđene stavke i zbrojevi budu usklađeni.</div>` : ""}
          ${(model.conflicts.length || model.conflictReview) && model.tab !== "napredno" ? renderIdentityConflicts() : ""}
        ${content}
      </main>
    </div>
    ${editingCartItemId && model.cart.find(item => item.id === editingCartItemId) ? renderCartEditor(model.cart.find(item => item.id === editingCartItemId)!, escapeHtml) : ""}
    ${model.tab === "planer" && editingPlanItem() ? renderPlanEditor(editingPlanItem()!, storeNamesWith(editingPlanItem()!.store_name), escapeHtml) : ""}
    ${renderReceiptDialog()}
    ${renderPairingDialog()}
    ${renderMemberDialog()}
    ${
      model.scannerOpen
        ? `
      <div class="modal-backdrop">
        <div class="modal-card">
          <div class="row space-between">
            <div>
              <span class="pill">BARKOD SKENER I FOTOGRAFIJA PROIZVODA</span>
              <div class="item-title" style="font-size:17px;margin-top:4px;">Usmjerite kameru prema EAN-13 barkodu</div>
            </div>
            <button class="btn btn-outline" id="btn-close-scanner">✕</button>
          </div>
          <div class="scanner-viewfinder">
            <video id="scanner-video" autoplay playsinline muted></video>
            <div class="scanner-laser"></div>
          </div>
          <div class="row-wrap">
            <button class="btn btn-outline" id="btn-capture-frame" style="flex:1;">📸 Uslikaj proizvod kao ikonu</button>
            <label class="btn btn-subtle" style="cursor:pointer;">
              🖼️ Barkod sa slike
              <input id="inp-modal-photo" type="file" accept="image/*" style="display:none;" />
            </label>
          </div>
          <div class="row">
            <input id="inp-modal-barcode" value="${escapeHtml(model.draftModalBarcode)}" placeholder="Ili upišite / potvrdite barkod (npr. 3850102...)" style="flex:1;" />
            <button class="btn btn-primary" id="btn-confirm-scan">Primijeni →</button>
          </div>
        </div>
      </div>`
        : ""
    }
    <div id="toast-container">${model.toast ? `<div class="toast">${escapeHtml(model.toast)}</div>` : ""}</div>
  `;

  persistCart();
  bindEvents();
}

function stopScannerCamera(): void {
  if (scannerDecodeTimer !== null) {
    window.clearInterval(scannerDecodeTimer);
    scannerDecodeTimer = null;
  }
  if (nativeScannerActive) {
    nativeScannerActive = false;
    void cancelNativeBarcodeScan().catch(() => {});
  }
  const video = document.getElementById("scanner-video") as HTMLVideoElement | null;
  const stream = video?.srcObject as MediaStream | null;
  stream?.getTracks().forEach((t) => t.stop());
}

/**
 * The last price of an article in the store of this purchase, as the price field
 * shows it; empty when it was not bought there, since another store's price would be wrong.
 */
async function storePriceText(barcode: string): Promise<string> {
  const store = purchaseStore();
  if (!store) return "";
  const prices = await getProductStorePrices(barcode).catch(() => []);
  const here = prices.find(p => storeKey(p.store_name) === storeKey(store.name));
  return here?.price_cents ? (here.price_cents / 100).toFixed(2).replace(".", ",") : "";
}

async function applyScannedBarcode(rawCode: string): Promise<void> {
  const code = rawCode.trim();
  if (!code) return;
  if (receiptSaving) { showToast("Račun se upravo sprema; skeniraj ponovno za trenutak."); return; }

  stopScannerCamera();
  model.scannerOpen = false;
  model.draftBarcode = code;
  model.draftModalBarcode = "";

  // Already in the cart (from the list or scanned before): show that line instead of adding it again.
  const inCart = model.cart.find(item => item.barcode === code);
  if (inCart) {
    model.draftBarcode = "";
    cartTaken.add(inCart.id);
    editingCartItemId = inCart.id;
    renderInPlace();
    showToast(`${inCart.name} je već u košarici. Provjeri količinu i cijenu pa spremi.`);
    return;
  }

  const found = await getProduct(code).catch(() => null);
  if (found) {
    model.draftName = found.name;
    model.draftUnit = found.default_unit;
    model.draftPrice = await storePriceText(code);
    if (found.image_data_url && !model.draftPhotoDataUrl) {
      model.draftPhotoDataUrl = found.image_data_url;
    }
    render();
    showToast(`Skenirano iz kataloga: ${found.name}`);
    return;
  }

  const online = await lookupBarcodeOnline(code).catch(() => null);
  if (online) {
    model.draftName = online.name;
    render();
    showToast(`Skenirano online: ${online.name}`);
    return;
  }

  render();
  showToast(`Skeniran barkod: ${code}`);
}

function startVideoBarcodeDetection(video: HTMLVideoElement): void {
  if (!window.BarcodeDetector) return;
  let detector: BarcodeDetectorLike;
  try {
    detector = new window.BarcodeDetector({
      formats: ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "qr_code"],
    });
  } catch {
    return;
  }

  if (scannerDecodeTimer !== null) {
    window.clearInterval(scannerDecodeTimer);
  }

  scannerDecodeTimer = window.setInterval(async () => {
    if (!model.scannerOpen || video.readyState < 2) return;
    try {
      const results = await detector.detect(video);
      const hit = results.find((r) => r.rawValue && r.rawValue.trim().length > 0);
      if (hit?.rawValue) {
        await applyScannedBarcode(hit.rawValue);
      }
    } catch {
      // Frame decode failed; continue on next interval.
    }
  }, 250);
}

function bindEvents(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-show-sync-status]").forEach(button => {
    button.onclick = () => { leavePage("sync"); syncDetailsOpen = true; model.tab = "sync"; render(); };
  });
  document.querySelectorAll<HTMLButtonElement>("[data-open-list]").forEach(button => {
    button.onclick = () => {
      const id = Number(button.dataset.openList);
      if (!model.lists.some(list => list.id === id)) return;
      model.selectedListId = id;
      model.draftPlanStore = null;
      shopChooserListId = null;
      render();
      // On a phone the list cards fill the screen; show the opened list, not the top again.
      document.querySelector(".plan-add")?.scrollIntoView({ block: "start" });
    };
  });
  document.querySelectorAll<HTMLButtonElement>("[data-edit-cart]").forEach(button => {
    button.onclick = () => {
      if (receiptSaving) return;
      editingCartItemId = button.dataset.editCart ?? null;
      renderInPlace();
      document.getElementById("cart-edit-quantity")?.focus();
    };
  });
  document.querySelectorAll<HTMLButtonElement>("[data-cancel-cart-edit]").forEach(button => {
    button.onclick = () => { editingCartItemId = null; renderInPlace(); };
  });
  const editor = document.getElementById("cart-edit-form") as HTMLFormElement | null;
  if (editor) {
    const readEdit = () => {
      const item = model.cart.find(item => item.id === editingCartItemId);
      return item ? editCartItem(item, {
        quantity: (document.getElementById("cart-edit-quantity") as HTMLInputElement).value,
        unit: (document.getElementById("cart-edit-unit") as HTMLSelectElement).value as Unit,
        price: (document.getElementById("cart-edit-price") as HTMLInputElement).value,
      }) : null;
    };
    editor.oninput = () => {
      const result = readEdit();
      const total = document.getElementById("cart-edit-total");
      if (total) total.textContent = result?.ok ? formatCents(result.item.total_cents) : "—";
    };
    editor.onsubmit = event => {
      event.preventDefault();
      const result = readEdit();
      if (!result) { editingCartItemId = null; renderInPlace(); return; }
      if (!result.ok) {
        const error = document.getElementById("cart-edit-error");
        if (error) error.textContent = result.error;
        return;
      }
      model.cart = model.cart.map(item => item.id === editingCartItemId ? result.item : item);
      if (editingCartItemId) cartTaken.add(editingCartItemId);
      editingCartItemId = null;
      renderInPlace();
    };
  }
  document.querySelectorAll<HTMLButtonElement>("[data-fs-open-pairing]").forEach(button => {
    button.onclick = async () => {
      model.pairingAdmit = false;
      model.pairMode = "lan";
      model.pairingOpen = true;
      model.pairingConfirmed = false;
      model.pairStatus = await getPairStatus().catch(() => null);
      render();
    };
  });
  const busy = syncTracker.progress?.state === "running";
  for (const id of ["btn-export-bundle", "btn-export-family-bundle", "inp-import-bundle"]) {
    const control = document.getElementById(id) as HTMLButtonElement | HTMLInputElement | null;
    if (control) control.disabled = busy;
  }
  document.querySelectorAll<HTMLButtonElement>("[data-conflict-keep]").forEach(btn => {
    btn.onclick = () => {
      const group = model.conflicts[Number(btn.dataset.conflictGroup)];
      const keepId = btn.dataset.conflictKeep;
      if (group && keepId && group.sync_ids.includes(keepId)) {
        model.conflictReview = {group,keepId}; render();
      }
    };
  });
  const cancelConflict = document.getElementById("cancel-conflict");
  if (cancelConflict) cancelConflict.onclick = () => { model.conflictReview = null; render(); };
  const refreshConflicts = document.getElementById("refresh-conflicts");
  if (refreshConflicts) refreshConflicts.onclick = async () => {
    try { await refreshConflictData(); model.conflictReview = null; render(); }
    catch (e) { showToast(`Dohvat duplikata nije uspio: ${e}`); }
  };
  const confirmConflict = document.getElementById("confirm-conflict");
  if (confirmConflict) confirmConflict.onclick = async () => {
    const review = model.conflictReview;
    if (!review || model.resolvingConflict) return;
    model.resolvingConflict = true; render();
    try {
      await resolveIdentityConflict(review.group,review.keepId);
      model.conflictReview = null;
      model.selectedProduct = null; model.selectedProductPrices = [];
      await refreshConflictData();
      showToast("Odabrani zapis ostaje aktivan. Duplikati su arhivirani.");
    } catch (e) { showToast(`Spremanje nije uspjelo: ${e}`); }
    finally { model.resolvingConflict = false; render(); }
  };
  document.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((btn) => {
    btn.onclick = () => {
      const nextTab = btn.dataset.tab as Tab;
      if (nextTab === "sync") syncDetailsOpen = false;
      if (nextTab !== model.tab) leavePage(nextTab);
      model.tab = nextTab;
      if (nextTab === "cijene" && !model.comparisonLoaded && !model.comparisonBusy) {
        void refreshComparisons();
        return;
      }
      render();
    };
  });

  document.querySelectorAll<HTMLButtonElement>("[data-goto]").forEach((btn) => {
    btn.onclick = () => {
      const nextTab = btn.dataset.goto as Tab;
      if (nextTab === "sync") syncDetailsOpen = false;
      if (nextTab !== model.tab) leavePage(nextTab);
      if (nextTab === "cijene" && model.tab === "planer") {
        const list = currentList();
        model.comparisonSource = list ? `list:${list.id}` : "cart";
        model.tab = nextTab;
        void refreshComparisons();
        return;
      }
      model.tab = nextTab;
      if (nextTab === "cijene" && !model.comparisonLoaded && !model.comparisonBusy) {
        void refreshComparisons();
        return;
      }
      render();
    };
  });

  document.querySelectorAll<HTMLButtonElement>("[data-close-dialog]").forEach((btn) => {
    btn.onclick = async () => {
      if (model.pairingOpen) {
        await cancelPairing();
        return;
      }
      model.selectedReceipt = null;
      confirmDeleteReceipt = false;
      model.accessMember = null;
      model.removalMember = null;
      render();
    };
  });

  document.querySelectorAll<HTMLButtonElement>("[data-store-plan]").forEach((btn) => {
    btn.onclick = () => {
      // Only the new list's store; the store of a purchase in progress stays as it is.
      model.draftNewListStoreId = Number(btn.dataset.storePlan);
      model.newListError = "";
      model.newListOpen = true;
      leavePage("planer");
      model.tab = "planer";
      render();
    };
  });

  document.querySelectorAll<HTMLButtonElement>("[data-pair-own]").forEach(button => {
    button.onclick = () => pairLine(button.dataset.pairOwn!, button.dataset.pairLine!);
  });
  document.querySelectorAll<HTMLButtonElement>("[data-pair-no]").forEach(button => {
    button.onclick = () => { pairDismissed.add(button.dataset.pairNo!); renderInPlace(); };
  });

  document.querySelectorAll<HTMLButtonElement>("[data-shop-more]").forEach(button => {
    button.onclick = () => {
      const store = purchaseStore();
      if (store) void startShopping(Number(button.dataset.shopMore), storeKey(store.name), store.name, store.id);
    };
  });

  const btnEmptyCart = document.getElementById("btn-empty-cart");
  if (btnEmptyCart) btnEmptyCart.onclick = () => { if (!receiptSaving) { confirmEmptyCart = true; renderInPlace(); } };
  const btnEmptyCartCancel = document.getElementById("btn-empty-cart-cancel");
  if (btnEmptyCartCancel) btnEmptyCartCancel.onclick = () => { confirmEmptyCart = false; renderInPlace(); };
  const btnEmptyCartConfirm = document.getElementById("btn-empty-cart-confirm");
  if (btnEmptyCartConfirm) btnEmptyCartConfirm.onclick = () => {
    if (receiptSaving) return;
    model.cart = [];
    cartOrigins.clear();
    cartTaken.clear();
    removedFromCart.clear();
    pairDismissed.clear();
    model.selectedStoreId = defaultStoreId(model.stores);
    model.receiptTotalInput = "";
    confirmEmptyCart = false;
    render();
    showToast("Košarica je prazna. Artikli s popisa ostali su nekupljeni.");
  };

  const btnDeleteReceipt = document.getElementById("btn-delete-receipt");
  if (btnDeleteReceipt) btnDeleteReceipt.onclick = () => { confirmDeleteReceipt = true; render(); };
  const btnDeleteReceiptCancel = document.getElementById("btn-delete-receipt-cancel");
  if (btnDeleteReceiptCancel) btnDeleteReceiptCancel.onclick = () => { confirmDeleteReceipt = false; render(); };
  const btnDeleteReceiptConfirm = document.getElementById("btn-delete-receipt-confirm") as HTMLButtonElement | null;
  if (btnDeleteReceiptConfirm && model.selectedReceipt) {
    const target = model.selectedReceipt;
    btnDeleteReceiptConfirm.onclick = async () => {
      btnDeleteReceiptConfirm.disabled = true;
      try {
        await archiveReceipt(target.sync_id);
        model.receipts = await listReceipts();
        model.products = await listProducts(model.productSearch).catch(() => model.products);
        model.selectedReceipt = null;
        confirmDeleteReceipt = false;
        render();
        showToast(`Račun za ${target.store_name} od ${formatDate(target.created_at)} je obrisan.`);
      } catch (error) {
        btnDeleteReceiptConfirm.disabled = false;
        showToast(`Račun nije obrisan: ${error}`);
      }
    };
  }

  const btnCameraScan = document.getElementById("btn-camera-scan");
  if (btnCameraScan) {
    btnCameraScan.onclick = async () => {
      // 1. Pokušaj izvorni Tauri mobilni skener barkoda (Android / iOS plugin)
      try {
        let perm = await checkBarcodePermissions();
        if (perm !== "granted") {
          perm = await requestBarcodePermissions();
        }
        if (perm === "granted") {
          nativeScanCancelled = false;
          nativeScannerActive = true;
          const scanned = await scanNativeBarcode({
            windowed: false,
            formats: [Format.EAN13, Format.EAN8, Format.UPC_A, Format.UPC_E, Format.Code128],
          });
          nativeScannerActive = false;
          if (scanned?.content) {
            await applyScannedBarcode(scanned.content);
            return;
          }
        }
      } catch {
        nativeScannerActive = false;
        if (nativeScanCancelled) { nativeScanCancelled = false; return; }
      }

      // 2. Web / Desktop tok s kamerom i BarcodeDetector dekodiranjem uživo
      model.scannerOpen = true;
      render();
      try {
        const video = document.getElementById("scanner-video") as HTMLVideoElement | null;
        if (video && navigator.mediaDevices?.getUserMedia) {
          const stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: "environment" },
          });
          video.srcObject = stream;
          startVideoBarcodeDetection(video);
        }
      } catch {
        // Kamera nije dostupna na ovom uređaju; korisnik može učitati sliku ili upisati barkod.
      }
    };
  }

  const btnCloseScanner = document.getElementById("btn-close-scanner");
  if (btnCloseScanner) {
    btnCloseScanner.onclick = () => {
      stopScannerCamera();
      model.scannerOpen = false;
      render();
    };
  }

  const btnCaptureFrame = document.getElementById("btn-capture-frame");
  if (btnCaptureFrame) {
    btnCaptureFrame.onclick = () => {
      const video = document.getElementById("scanner-video") as HTMLVideoElement | null;
      if (!video || !video.videoWidth) {
        return showToast("Kamera nije aktivna — odaberite sliku pomoću gumba pokraj.");
      }
      const canvas = document.createElement("canvas");
      canvas.width = 160;
      canvas.height = 160;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(video, 0, 0, 160, 160);
        model.draftPhotoDataUrl = canvas.toDataURL("image/webp", 0.8);
        showToast("Fotografija proizvoda spremljena kao ikona!");
      }
    };
  }

  const inpModalPhoto = document.getElementById("inp-modal-photo") as HTMLInputElement | null;
  if (inpModalPhoto) {
    inpModalPhoto.onchange = async () => {
      // The photo is only read for its barcode; it does not become the article's picture.
      const file = inpModalPhoto.files?.[0];
      if (!file) return;
      if (!window.BarcodeDetector) return showToast("Na ovom uređaju barkod se ne može pročitati sa slike. Upiši ga.");
      try {
        const bitmap = await createImageBitmap(file);
        const detector = new window.BarcodeDetector({
          formats: ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "qr_code"],
        });
        const code = (await detector.detect(bitmap)).find((h) => h.rawValue?.trim())?.rawValue?.trim();
        bitmap.close();
        if (!code) return showToast("Na slici nije pronađen barkod. Upiši ga.");
        await applyScannedBarcode(code);
      } catch {
        showToast("Na slici nije pronađen barkod. Upiši ga.");
      }
    };
  }

  const inpModalBarcode = document.getElementById("inp-modal-barcode") as HTMLInputElement | null;
  if (inpModalBarcode) {
    inpModalBarcode.oninput = () => {
      model.draftModalBarcode = inpModalBarcode.value;
    };
  }

  const btnConfirmScan = document.getElementById("btn-confirm-scan");
  if (btnConfirmScan) {
    btnConfirmScan.onclick = async () => {
      const code =
        (document.getElementById("inp-modal-barcode") as HTMLInputElement | null)?.value.trim() ||
        model.draftModalBarcode.trim();
      if (!code) {
        stopScannerCamera();
        model.scannerOpen = false;
        render();
        return;
      }
      await applyScannedBarcode(code);
    };
  }

  const storeSelect = document.getElementById("cart-store-select") as HTMLSelectElement | null;
  if (storeSelect) {
    storeSelect.onchange = () => {
      model.selectedStoreId = Number(storeSelect.value);
      persistCart();
      // Prices of the old store no longer hold: the price field and the suggestions follow the new one.
      void (async () => {
        if (model.draftBarcode) model.draftPrice = await storePriceText(model.draftBarcode);
        await syncWaitingLines();
        renderInPlace();
        const own = model.cart.filter(line => !cartOrigins.has(line.id) || cartTaken.has(line.id)).length;
        if (own) showToast(`Trgovina kupnje je sad ${purchaseStore()?.name ?? "nepoznata"}. Provjeri cijene artikala koje si već dodao (${own}); one su iz prethodne trgovine.`);
      })();
      quickFind.results = null;
      quickFind.searchedQuery = "";
      scheduleQuickSearch();
      renderInPlace();
    };
  }

  const barcodeInp = document.getElementById("inp-barcode") as HTMLInputElement | null;
  const nameInp = document.getElementById("inp-name") as HTMLInputElement | null;
  const qtyInp = document.getElementById("inp-qty") as HTMLInputElement | null;
  const unitInp = document.getElementById("inp-unit") as HTMLSelectElement | null;
  const priceInp = document.getElementById("inp-price") as HTMLInputElement | null;

  if (nameInp) {
    nameInp.oninput = () => {
      model.draftName = nameInp.value;
      if (quickFind.query !== nameInp.value) {
        quickFindSeq++;
        Object.assign(quickFind, { query: nameInp.value, busy: false, error: "" });
        scheduleQuickSearch();
        refreshQuickFind();
      }
    };
  }
  if (qtyInp) {
    qtyInp.oninput = () => {
      cartAmountTyped = true;
      model.draftQty = qtyInp.value;
    };
  }
  if (unitInp) {
    unitInp.onchange = () => {
      cartAmountTyped = true;
      model.draftUnit = unitInp.value as Unit;
    };
  }
  if (priceInp) {
    priceInp.oninput = () => {
      model.draftPrice = priceInp.value;
    };
  }

  if (barcodeInp) {
    barcodeInp.oninput = () => {
      model.draftBarcode = barcodeInp.value;
    };
    barcodeInp.onchange = async () => {
      const code = barcodeInp.value.trim();
      model.draftBarcode = code;
      if (!code) return;
      const found = await getProduct(code).catch(() => null);
      if (found) {
        model.draftName = found.name;
        model.draftUnit = found.default_unit;
        model.draftPrice = await storePriceText(code);
        model.draftPhotoDataUrl = found.image_data_url ?? null;
        if (nameInp) nameInp.value = model.draftName;
        if (unitInp) unitInp.value = model.draftUnit;
        if (priceInp && model.draftPrice) priceInp.value = model.draftPrice;
        showToast(`Prepoznat artikl iz baze: ${found.name}`);
      }
    };
  }

  const btnOnline = document.getElementById("btn-online-lookup");
  if (btnOnline && barcodeInp) {
    btnOnline.onclick = async () => {
      const code = barcodeInp.value.trim();
      model.draftBarcode = code;
      if (!code) return showToast("Unesite barkod za online pretragu.");
      try {
        const info = await lookupBarcodeOnline(code);
        if (info) {
          model.draftName = info.name;
          if (nameInp) nameInp.value = info.name;
          showToast(`Pronađeno online (${info.source}): ${info.name}`);
        } else {
          showToast("Artikl nije pronađen u Open Food Facts bazi.");
        }
      } catch (e) {
        showToast(`Greška online pretrage: ${e}`);
      }
    };
  }

  const btnAddCart = document.getElementById("btn-add-cart");
  if (btnAddCart) {
    btnAddCart.onclick = () => {
      const barcode = (barcodeInp?.value ?? model.draftBarcode).trim();
      const name = (nameInp?.value ?? model.draftName).trim();
      const qty = parseQuantity(qtyInp?.value ?? model.draftQty);
      const unit = ((unitInp?.value as Unit) ?? model.draftUnit) || "kom";
      const priceCents = parseEuroCents(priceInp?.value ?? model.draftPrice);

      if (!name || !priceCents) {
        return showToast("Upiši naziv artikla i cijenu, npr. 2,49.");
      }
      if (qty === null) return showToast("Količina mora biti veća od nule, npr. 1 ili 0,5.");
      if (receiptSaving) return showToast("Račun se upravo sprema; dodaj artikl za trenutak.");

      const note = addCartLine({ barcode, name, quantity: qty, unit, priceCents, image: model.draftPhotoDataUrl }, cartAmountTyped);
      // A typed amount on a line of the user's own is a change that pairing must keep.
      const own = !note && cartAmountTyped ? model.cart[model.cart.length - 1] : undefined;
      if (own && !cartOrigins.has(own.id)) cartTaken.add(own.id);
      if (note) showToast(note);
      cartAmountTyped = false;
      resetQuickFind();
      model.draftBarcode = "";
      model.draftName = "";
      model.draftQty = "1";
      model.draftUnit = "kom";
      model.draftPrice = "";
      model.draftPhotoDataUrl = null;
      render();
    };
  }

  document.querySelectorAll<HTMLButtonElement>("[data-remove-cart]").forEach((btn) => {
    btn.onclick = () => {
      if (receiptSaving) return;
      const id = btn.dataset.removeCart;
      model.cart = model.cart.filter((i) => i.id !== id);
      if (id) {
        const planned = cartOrigins.get(id);
        if (planned !== undefined) removedFromCart.add(planned);
        cartOrigins.delete(id);
        cartTaken.delete(id);
      }
      // With nothing left, the next "Kreni u kupnju" starts afresh, in a store chosen again.
      if (!model.cart.length) { removedFromCart.clear(); pairDismissed.clear(); model.selectedStoreId = defaultStoreId(model.stores); }
      renderInPlace();
    };
  });

  const inpReceiptTotal = document.getElementById("inp-receipt-total") as HTMLInputElement | null;
  if (inpReceiptTotal) {
    inpReceiptTotal.oninput = () => {
      model.receiptTotalInput = inpReceiptTotal.value;
      const slot = document.getElementById("receipt-match");
      if (slot) slot.innerHTML = receiptMatchHtml();
      persistCart();
    };
  }

  const btnPrint = document.getElementById("btn-print-receipt");
  if (btnPrint) btnPrint.onclick = () => window.print();

  const btnSaveReceipt = document.getElementById("btn-save-receipt");
  if (btnSaveReceipt) {
    btnSaveReceipt.onclick = async () => {
      if (receiptSaving) return;
      if (model.cart.length === 0) return showToast("Košarica je prazna.");
      const store = purchaseStore();
      if (!store) return showToast("Odaberi trgovinu kupnje na vrhu stranice.");
      const typed = typedReceiptCents();
      if (typed === null) return showToast("Iznos računa nije ispravan. Upiši ga ovako: 12,49");
      // An unanswered "Je li to s popisa?" would put one article on the receipt twice.
      const asking = model.cart.find(line => pairQuestion(line));
      if (asking) return showToast(`Prvo odgovori je li „${asking.name}” artikl s popisa (pitanje je uz taj redak u košarici).`);
      const entered = model.receiptTotalInput.trim().length > 0;
      receiptSaving = true;
      renderInPlace();
      // The receipt is exactly what the cart shows; exactly that is cleared afterwards.
      const sent = [...model.cart];
      const sentIds = new Set(sent.map(line => line.id));
      let saved: ReceiptSummary;
      try {
        saved = await saveReceipt(store.id, store.name, sent, entered ? typed : cartTotalCents());
      } catch (e) {
        receiptSaving = false;
        model.stores = await listStores().catch(() => model.stores);
        keepPurchaseStore(model.stores);
        renderInPlace();
        showToast(`Račun nije spremljen: ${e}`);
        return;
      }
      // The receipt is saved: empty the cart at once, so a second tap cannot save it again.
      const fromLists = sent.flatMap(line => cartOrigins.get(line.id) ?? []);
      model.cart = model.cart.filter(line => !sentIds.has(line.id));
      for (const id of sentIds) { cartOrigins.delete(id); cartTaken.delete(id); }
      if (!model.cart.length) { removedFromCart.clear(); pairDismissed.clear(); }
      // The next purchase asks for its store again, unless there is only one.
      if (!model.cart.length && model.stores.length !== 1) model.selectedStoreId = 0;
      confirmEmptyCart = false;
      model.receiptTotalInput = "";
      model.receipts.unshift(saved);
      receiptSaving = false;
      render();
      // Marking the list and refreshing the catalog are further steps that must not undo the receipt.
      const listsBefore = model.lists;
      let listNote = "";
      try {
        const { marked, failed } = await markBought(fromLists);
        if (marked) listNote += ` Na popisu je označeno kupljenim: ${countItems(marked)}.`;
        if (failed) listNote += ` ${countItems(failed)} nije označeno; označi ih na popisu.`;
        listNote += finishedNote(newlyFinished(listsBefore));
      } catch (error) {
        listNote = ` Popis nije osvježen: ${error}`;
      }
      model.products = await listProducts().catch(() => model.products);
      render();
      const check = !entered ? " Iznos s blagajne nije upisan, pa zbroj nije provjeren."
        : saved.difference_cents === 0 ? " Zbroj se podudara s iznosom s blagajne."
        : ` Razlika prema iznosu s blagajne: ${formatCents(saved.difference_cents)}.`;
      showToast(`Račun za ${store.name} je spremljen.${check}${listNote}`);
    };
  }

  const btnExcel = document.getElementById("btn-export-excel");
  if (btnExcel) {
    btnExcel.onclick = async () => {
      const store = purchaseStore();
      const receipt: ReceiptSummary = {
        id: Date.now(),
        sync_id: crypto.randomUUID(),
        store_id: store?.id ?? 1,
        store_name: store?.name ?? "Trgovina",
        created_at: new Date().toISOString(),
        items: model.cart,
        cart_total_cents: cartTotalCents(),
        receipt_total_cents: model.receiptTotalInput.trim() ? typedReceiptCents() ?? cartTotalCents() : cartTotalCents(),
        difference_cents: 0,
      };
      try {
        const path = await exportReceiptXlsx(receipt);
        showToast(`Excel spremljen: ${path}`);
      } catch (e) {
        showToast(`Excel izvoz nije uspio: ${e}`);
      }
    };
  }

  const inpStoreName = document.getElementById("inp-store-name") as HTMLInputElement | null;
  const inpStoreLoc = document.getElementById("inp-store-loc") as HTMLInputElement | null;
  if (inpStoreName) {
    inpStoreName.oninput = () => {
      model.draftStoreName = inpStoreName.value;
    };
  }
  if (inpStoreLoc) {
    inpStoreLoc.oninput = () => {
      model.draftStoreLoc = inpStoreLoc.value;
    };
  }

  const btnAddStore = document.getElementById("btn-add-store");
  if (btnAddStore) {
    btnAddStore.onclick = async () => {
      const name = (inpStoreName?.value ?? model.draftStoreName).trim();
      const loc = (inpStoreLoc?.value ?? model.draftStoreLoc).trim();
      if (!name) return showToast("Unesite naziv trgovine.");
      try {
        const existed = model.stores.some(s => s.name.trim().toLocaleLowerCase("hr") === name.toLocaleLowerCase("hr"));
        const store = await addStore(name, loc, "#1768D1");
        await refreshConflictData();
        model.draftStoreName = "";
        model.draftStoreLoc = "";
        const back = branchSetupReturnTab;
        if (back) {
          // Back to the purchase or list the store was missing for.
          branchSetupReturnTab = null;
          model.tab = back;
          if (back === "kosarica" && !purchaseStore()) {
            model.selectedStoreId = store.id;
            await syncWaitingLines();
          }
        }
        render();
        showToast(existed ? `${store.name} je već među tvojim trgovinama.` : `${store.name} je dodana među tvoje trgovine.`);
      } catch (e) {
        showToast(`Greška: ${e}`);
      }
    };
  }

  const inpCatBarcode = document.getElementById("inp-cat-barcode") as HTMLInputElement | null;
  const inpCatName = document.getElementById("inp-cat-name") as HTMLInputElement | null;
  if (inpCatBarcode) {
    inpCatBarcode.oninput = () => {
      model.draftCatBarcode = inpCatBarcode.value;
    };
  }
  if (inpCatName) {
    inpCatName.oninput = () => {
      model.draftCatName = inpCatName.value;
    };
  }

  const photoInput = document.getElementById("inp-cat-photo") as HTMLInputElement | null;
  if (photoInput) {
    photoInput.onchange = async () => {
      const file = photoInput.files?.[0];
      if (!file) return;
      try {
        draftCatPhoto = await shrinkImage(file);
        showToast("Slika je spremna. Spremi artikl.");
      } catch {
        showToast("Ta se slika ne može otvoriti. Probaj drugu.");
      }
    };
  }

  const btnSaveProduct = document.getElementById("btn-save-product");
  if (btnSaveProduct) {
    btnSaveProduct.onclick = async () => {
      const barcode = (inpCatBarcode?.value ?? model.draftCatBarcode).trim();
      const name = (inpCatName?.value ?? model.draftCatName).trim();
      if (!barcode || !name) return showToast("Upiši barkod i naziv artikla.");
      try {
        // An article that exists keeps its unit, category, last price and photo; prices come from receipts.
        const existing = model.products.find(p => p.barcode === barcode) ?? await getProduct(barcode).catch(() => null);
        await upsertProduct({
          barcode,
          name,
          category: existing?.category ?? "Opće",
          defaultUnit: existing?.default_unit ?? "kom",
          priceCents: 0,
          storeName: "",
          imageDataUrl: draftCatPhoto ?? existing?.image_data_url ?? null,
        });
        model.draftCatBarcode = "";
        model.draftCatName = "";
        draftCatPhoto = null;
        model.products = await listProducts(model.productSearch);
        render();
        showToast(`Artikl "${name}" spremljen!`);
      } catch (e) {
        showToast(`Greška: ${e}`);
      }
    };
  }


  const btnNewList = document.getElementById("btn-new-list");
  if (btnNewList) {
    btnNewList.onclick = () => {
      if (model.newListBusy) return;
      model.newListOpen = !model.newListOpen;
      model.newListError = "";
      render();
      if (model.newListOpen) document.getElementById("inp-new-list")?.focus();
    };
  }

  const inpNewList = document.getElementById("inp-new-list") as HTMLInputElement | null;
  if (inpNewList) {
    inpNewList.oninput = () => {
      model.draftNewList = inpNewList.value;
    };
  }

  const newListStore = document.getElementById("sel-list-store") as HTMLSelectElement | null;
  if (newListStore) newListStore.onchange = () => {
    model.draftNewListStoreId = newListStore.value ? Number(newListStore.value) : null;
  };
  const exportTarget = currentList();
  const btnExportList = document.getElementById("btn-export-list") as HTMLButtonElement | null;
  if (btnExportList && exportTarget) btnExportList.onclick = async () => {
    btnExportList.disabled = true;
    try {
      showToast(`Excel spremljen: ${await exportListXlsx(exportTarget.id)}`);
    } catch (error) {
      showToast(`Excel izvoz nije uspio: ${error}`);
    } finally {
      btnExportList.disabled = false;
    }
  };
  const deleteTarget = currentList();
  const btnDeleteList = document.getElementById("btn-delete-list");
  if (btnDeleteList && deleteTarget) btnDeleteList.onclick = () => {
    model.confirmDeleteListId = deleteTarget.id;
    render();
    // A full render starts at the top; keep the question where it was asked.
    document.getElementById("delete-list-confirm")?.scrollIntoView({ block: "nearest" });
  };
  const btnDeleteCancel = document.getElementById("btn-delete-list-cancel");
  if (btnDeleteCancel) btnDeleteCancel.onclick = () => {
    model.confirmDeleteListId = null;
    render();
  };
  const btnDeleteConfirm = document.getElementById("btn-delete-list-confirm") as HTMLButtonElement | null;
  if (btnDeleteConfirm && deleteTarget) btnDeleteConfirm.onclick = async () => {
    btnDeleteConfirm.disabled = true;
    try {
      await deleteShoppingList(deleteTarget.id);
      model.confirmDeleteListId = null;
      model.selectedListId = null;
      model.lists = await listShoppingLists();
      render();
      showToast(`Popis „${deleteTarget.name}” je obrisan.`);
    } catch (error) {
      model.confirmDeleteListId = null;
      render();
      showToast(`Popis nije obrisan: ${listCreationError(error).replace(/^Popis nije spremljen: /, "")}`);
    }
  };
  const btnToggleShared = document.getElementById("btn-toggle-shared");
  const sharedTarget = currentList();
  if (btnToggleShared && sharedTarget) {
    btnToggleShared.onclick = async () => {
      if (model.shareBusy) return;
      // Sharing makes a new copy of the list; cart lines of the old one would no longer mark it bought.
      const ids = new Set(sharedTarget.items.map(i => i.id));
      if (model.cart.some(line => ids.has(cartOrigins.get(line.id) ?? -1))) {
        showToast("U košarici su artikli s ovog popisa. Spremi račun ili isprazni košaricu, pa onda promijeni dijeljenje.");
        return;
      }
      const share = !sharedTarget.shared;
      model.shareBusy = true;
      render();
      try {
        const result = await setListShared(sharedTarget.id, share);
        model.selectedListId = result.id;
        model.lists = await listShoppingLists();
        showToast(share
          ? `Popis „${result.name}” sad vide svi članovi obitelji.`
          : `Popis „${result.name}” više nije zajednički i vraćen je među tvoje popise.`);
      } catch (error) {
        showToast(`${share ? "Popis nije podijeljen" : "Dijeljenje nije prekinuto"}: ${listCreationError(error).replace(/^Popis nije spremljen: /, "")}`);
      } finally {
        model.shareBusy = false;
        render();
      }
    };
  }
  const newListShared = document.getElementById("chk-list-shared") as HTMLInputElement | null;
  if (newListShared) newListShared.onchange = () => {
    model.draftNewListShared = newListShared.checked;
  };
  const newListForm = document.getElementById("new-list-form") as HTMLFormElement | null;
  if (newListForm) {
    newListForm.onsubmit = async event => {
      event.preventDefault();
      if (model.newListBusy) return;
      const name = (inpNewList?.value ?? model.draftNewList).trim();
      const storeId = model.draftNewListStoreId;
      if (!name) return showToast("Unesite naziv popisa.");
      model.draftNewList = name;
      let refreshNote = "";
      model.newListBusy = true;
      model.newListError = "";
      render();
      try {
        const result = await createListWithRefresh(name, storeId, {
          create: createShoppingList, refresh: listShoppingLists,
        }, canShareLists() && model.draftNewListShared);
        model.selectedListId = result.created.id;
        model.lists = result.lists ?? [result.created, ...model.lists.filter(list => list.id !== result.created.id)];
        model.draftNewList = "";
        model.draftNewListShared = false;
        model.draftNewListStoreId = null;
        model.draftPlanStore = null;
        model.newListOpen = false;
        refreshNote = result.refreshError ? "Popis je spremljen. Ostale popise trenutačno nije moguće osvježiti." : "";
      } catch (error) {
        model.newListError = listCreationError(error);
      } finally {
        model.newListBusy = false;
        render();
      }
      // Through showToast, so the note also goes away again.
      if (refreshNote) showToast(refreshNote);
    };
  }

  const inpPlanName = document.getElementById("inp-plan-name") as HTMLInputElement | null;
  const inpPlanQty = document.getElementById("inp-plan-qty") as HTMLInputElement | null;
  const inpPlanUnit = document.getElementById("inp-plan-unit") as HTMLSelectElement | null;
  const inpPlanPrice = document.getElementById("inp-plan-price") as HTMLInputElement | null;
  if (inpPlanName) {
    inpPlanName.oninput = () => {
      model.draftPlanName = inpPlanName.value;
      if (quickFind.query !== inpPlanName.value) {
        quickFindSeq++;
        Object.assign(quickFind, { query: inpPlanName.value, busy: false, error: "" });
        scheduleQuickSearch();
        refreshQuickFind();
      }
    };
    inpPlanName.onkeydown = event => {
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        document.getElementById("btn-add-planned")?.click();
      } else if (event.key === "Escape" && quickFind.query) {
        resetQuickFind();
        refreshQuickFind();
      }
    };
  }
  bindQuickFind();
  bindBranchSetup();
  if (inpPlanQty) {
    inpPlanQty.oninput = () => {
      model.draftPlanQty = inpPlanQty.value;
    };
  }
  if (inpPlanUnit) {
    inpPlanUnit.onchange = () => {
      model.draftPlanUnit = inpPlanUnit.value as Unit;
    };
  }
  if (inpPlanPrice) {
    inpPlanPrice.oninput = () => {
      model.draftPlanPrice = inpPlanPrice.value;
    };
  }
  const inpPlanStore = document.getElementById("inp-plan-store") as HTMLSelectElement | null;
  if (inpPlanStore) {
    inpPlanStore.onchange = () => {
      model.draftPlanStore = inpPlanStore.value;
    };
  }

  const btnAddPlanned = document.getElementById("btn-add-planned");
  const activePlanList = currentList();
  if (btnAddPlanned && activePlanList) {
    btnAddPlanned.onclick = async () => {
      const name = (inpPlanName?.value ?? model.draftPlanName).trim();
      const qty = parseQuantity(inpPlanQty?.value ?? model.draftPlanQty);
      const unit = ((inpPlanUnit?.value as Unit) ?? model.draftPlanUnit) || "kom";
      const priceCents = parseEuroCents(inpPlanPrice?.value ?? model.draftPlanPrice);
      if (!name) return;
      if (qty === null) return showToast("Količina mora biti veća od nule, npr. 1 ili 0,5.");
      if (priceCents === null) return showToast("Cijena nije ispravna. Upiši je ovako: 2,49");
      if (addingPlanned) return;
      addingPlanned = true;
      if (inpPlanName) inpPlanName.value = "";
      try {
        await addPlannedItem({
          listId: activePlanList.id,
          name,
          quantity: qty,
          unit,
          estimatedPriceCents: priceCents,
          storeName: inpPlanStore?.value ?? planStore(activePlanList),
        });
      } catch (error) {
        addingPlanned = false;
        if (inpPlanName) inpPlanName.value = name;
        showToast(`${name} nije dodan na popis: ${error}`);
        return;
      }
      model.draftPlanName = "";
      model.draftPlanQty = "1";
      model.draftPlanUnit = "kom";
      model.draftPlanPrice = "";
      resetQuickFind();
      model.lists = await listShoppingLists().catch(() => model.lists);
      addingPlanned = false;
      render();
      document.getElementById("inp-plan-name")?.focus();
    };
  }

  document.querySelectorAll<HTMLInputElement>("[data-toggle-plan]").forEach((chk) => {
    chk.onchange = async () => {
      const before = model.lists;
      try {
        await togglePlannedItem(Number(chk.dataset.togglePlan), chk.checked);
      } catch (error) {
        chk.checked = !chk.checked;
        showToast(`Kvačica nije spremljena: ${error}`);
        return;
      }
      model.lists = await listShoppingLists();
      renderInPlace();
      const finished = newlyFinished(before);
      if (finished.length) showToast(finishedNote(finished).trim());
    };
  });

  document.querySelectorAll<HTMLButtonElement>("[data-edit-plan]").forEach(button => {
    button.onclick = () => {
      editingPlanItemId = Number(button.dataset.editPlan);
      renderInPlace();
      document.getElementById("plan-edit-quantity")?.focus();
    };
  });
  document.querySelectorAll<HTMLButtonElement>("[data-cancel-plan-edit]").forEach(button => {
    button.onclick = () => { editingPlanItemId = null; renderInPlace(); };
  });
  const planEditForm = document.getElementById("plan-edit-form") as HTMLFormElement | null;
  const afterPlanEdit = async () => { await syncWaitingLines(); persistCart(); };
  const planEditItem = editingPlanItem();
  if (planEditForm && planEditItem) planEditForm.onsubmit = async event => {
    event.preventDefault();
    const value = (id: string) => (document.getElementById(id) as HTMLInputElement | HTMLSelectElement).value;
    const fail = (message: string) => { document.getElementById("plan-edit-error")!.textContent = message; };
    const result = editPlannedItem(planEditItem, { quantity: value("plan-edit-quantity"), unit: value("plan-edit-unit") as Unit, price: value("plan-edit-price"), store: value("plan-edit-store") });
    if (!result.ok) return fail(result.error);
    try {
      await updatePlannedItem({ itemId: planEditItem.id, quantity: result.quantity, unit: result.unit, estimatedPriceCents: result.priceCents, storeName: result.storeName });
    } catch (error) {
      return fail(`Izmjena nije spremljena: ${error}`);
    }
    editingPlanItemId = null;
    model.lists = await listShoppingLists();
    await afterPlanEdit();
    renderInPlace();
  };

  document.querySelectorAll<HTMLButtonElement>("[data-remove-plan]").forEach((btn) => {
    btn.onclick = async () => {
      const syncId = btn.dataset.removePlan;
      if (!syncId) return;
      btn.disabled = true;
      try {
        await removePlannedItem(syncId);
      } catch (error) {
        btn.disabled = false;
        showToast(`Artikl nije uklonjen: ${error}`);
        return;
      }
      editingPlanItemId = null;
      model.lists = await listShoppingLists();
      renderInPlace();
    };
  });

  const btnTransferCart = document.getElementById("btn-transfer-cart");
  if (btnTransferCart && activePlanList) {
    btnTransferCart.onclick = () => {
      const left = storesLeft(activePlanList.items);
      const listStore = model.stores.find(s => s.id === activePlanList.store_id);
      // Items of one store, or a list made for one store: straight there. Otherwise ask where.
      const ownOf = (key: string) => model.stores.filter(s => storeKey(s.name) === key);
      const single = left.length === 1 && ownOf(left[0].key).length === 1 ? ownOf(left[0].key)[0] : undefined;
      const only = single ? { key: left[0].key, label: single.name, storeId: single.id }
        : !left.length && listStore ? { key: storeKey(listStore.name), label: listStore.name, storeId: listStore.id }
        : !left.length && model.stores.length === 1 ? { key: storeKey(model.stores[0].name), label: model.stores[0].name, storeId: model.stores[0].id }
        : null;
      if (only) {
        void startShopping(activePlanList.id, only.key, only.label, only.storeId);
        return;
      }
      shopChooserListId = shopChooserListId === activePlanList.id ? null : activePlanList.id;
      renderInPlace();
    };
  }
  if (activePlanList) {
    document.querySelectorAll<HTMLButtonElement>("[data-shop-at]").forEach(button => {
      button.onclick = () => void startShopping(activePlanList.id, button.dataset.shopAt || null, button.dataset.shopLabel ?? "", button.dataset.shopStore ? Number(button.dataset.shopStore) : null);
    });
    const newStoreName = document.getElementById("shop-new-store-name") as HTMLInputElement | null;
    if (newStoreName) newStoreName.oninput = () => { shopNewStoreName = newStoreName.value; };
    const details = document.getElementById("plan-details") as HTMLDetailsElement | null;
    if (details) details.ontoggle = () => { planDetailsOpen = details.open; };
    const newStoreForm = document.getElementById("shop-new-store") as HTMLFormElement | null;
    if (newStoreForm) newStoreForm.onsubmit = event => {
      event.preventDefault();
      const name = (document.getElementById("shop-new-store-name") as HTMLInputElement).value.trim();
      if (!name) return showToast("Upiši naziv trgovine u kojoj si.");
      shopNewStoreName = "";
      void startShopping(activePlanList.id, storeKey(name), name);
    };
  }

  const receiptSearchInp = document.getElementById("receipt-search") as HTMLInputElement | null;
  if (receiptSearchInp) {
    receiptSearchInp.oninput = () => {
      model.receiptSearch = receiptSearchInp.value;
      render();
      const restored = document.getElementById("receipt-search") as HTMLInputElement | null;
      if (restored) {
        restored.focus();
        restored.setSelectionRange(restored.value.length, restored.value.length);
      }
    };
  }

  const btnExportReceipts = document.getElementById("btn-export-receipts") as HTMLButtonElement | null;
  if (btnExportReceipts) btnExportReceipts.onclick = async () => {
    const receipts = visibleReceipts();
    if (!receipts.length) return;
    btnExportReceipts.disabled = true;
    try {
      const path = await exportReceiptsXlsx(receipts.map(r => r.id), receiptSelectionText());
      showToast(`Excel s ${receipts.length} ${receipts.length === 1 ? "računom" : "računa"} spremljen: ${path}`);
    } catch (error) {
      showToast(`Excel izvoz nije uspio: ${error}`);
    } finally {
      btnExportReceipts.disabled = false;
    }
  };
  const receiptStoreSel = document.getElementById("receipt-store") as HTMLSelectElement | null;
  if (receiptStoreSel) {
    receiptStoreSel.onchange = () => {
      model.receiptStore = receiptStoreSel.value;
      render();
    };
  }

  document.querySelectorAll<HTMLButtonElement>("[data-receipt-id]").forEach((btn) => {
    btn.onclick = () => {
      const id = Number(btn.dataset.receiptId);
      model.selectedReceipt = model.receipts.find((r) => r.id === id) ?? null;
      confirmDeleteReceipt = false;
      render();
    };
  });

  const btnPrintSaved = document.getElementById("btn-print-saved");
  if (btnPrintSaved) {
    btnPrintSaved.onclick = () => window.print();
  }

  const btnExportSaved = document.getElementById("btn-export-saved");
  if (btnExportSaved && model.selectedReceipt) {
    btnExportSaved.onclick = async () => {
      if (!model.selectedReceipt) return;
      try {
        const path = await exportReceiptXlsx(model.selectedReceipt);
        showToast(`Excel spremljen: ${path}`);
      } catch (e) {
        showToast(`Excel izvoz nije uspio: ${e}`);
      }
    };
  }

  const comparisonSourceSel = document.getElementById("comparison-source") as HTMLSelectElement | null;
  if (comparisonSourceSel) {
    comparisonSourceSel.onchange = () => {
      model.comparisonSource = comparisonSourceSel.value;
      void refreshComparisons();
    };
  }

  const btnRefreshPrices = document.getElementById("btn-refresh-prices");
  if (btnRefreshPrices) {
    btnRefreshPrices.onclick = () => {
      void refreshComparisons();
    };
  }

  const inpCatSearch = document.getElementById("inp-cat-search") as HTMLInputElement | null;
  if (inpCatSearch) {
    inpCatSearch.oninput = async () => {
      model.productSearch = inpCatSearch.value;
      model.products = await listProducts(model.productSearch);
      render();
      const restored = document.getElementById("inp-cat-search") as HTMLInputElement | null;
      if (restored) {
        restored.focus();
        restored.setSelectionRange(restored.value.length, restored.value.length);
      }
    };
  }

  document.querySelectorAll<HTMLElement>("[data-inspect-product]").forEach((row) => {
    row.onclick = async () => {
      const barcode = row.dataset.inspectProduct;
      if (!barcode) return;
        try {
          const prices = await getProductStorePrices(barcode);
          model.selectedProduct = model.products.find((p) => p.barcode === barcode) ?? null;
          model.selectedProductPrices = prices;
          render();
        } catch (e) { showToast(`Odaberi zapis u pregledu duplikata: ${e}`); }
    };
  });

  const btnCloseDetail = document.getElementById("btn-close-detail");
  if (btnCloseDetail) {
    btnCloseDetail.onclick = () => {
      model.selectedProduct = null;
      model.selectedProductPrices = [];
      render();
    };
  }

  const btnSavePb = document.getElementById("btn-save-pb");
  if (btnSavePb) {
    btnSavePb.onclick = async () => {
      const url = (document.getElementById("inp-pb-url") as HTMLInputElement).value.trim();
      model.pocketbaseUrl = url;
      await savePocketbaseUrl(url);
      showToast("PocketBase adresa spremljena.");
    };
  }

  const btnSyncPb = document.getElementById("btn-sync-pb");
  if (btnSyncPb) {
    btnSyncPb.onclick = async () => {
      const url = (document.getElementById("inp-pb-url") as HTMLInputElement).value.trim();
      try {
        const rep = await syncPocketbase(url);
        model.stores = await listStores();
        render();
        showToast(`Sinkronizirano! Poslano ${rep.pushed_stores} trgovina, ${rep.pushed_products} artikala.`);
      } catch (e) {
        showToast(`Sinkronizacija nije uspjela: ${e}`);
      }
    };
  }

  const inpNetworkName = document.getElementById("inp-network-name") as HTMLInputElement | null;
  const inpMemberName = document.getElementById("inp-member-name") as HTMLInputElement | null;
  const selMemberRole = document.getElementById("sel-member-role") as HTMLSelectElement | null;

  if (inpNetworkName) {
    inpNetworkName.oninput = () => {
      model.draftNetworkName = inpNetworkName.value;
    };
  }
  if (inpMemberName) {
    inpMemberName.oninput = () => {
      model.draftMemberName = inpMemberName.value;
    };
  }
  if (selMemberRole) {
    selMemberRole.onchange = () => {
      model.pairingRole = selMemberRole.value as PeerRole;
      render();
    };
  }
  const selPairDirection = document.getElementById("sel-pair-direction") as HTMLSelectElement | null;
  if (selPairDirection) {
    selPairDirection.onchange = () => {
      model.pairingAdmit = selPairDirection.value === "admit";
      render();
    };
  }

  const btnOpenPairing = document.getElementById("btn-open-pairing");
  if (btnOpenPairing) {
    btnOpenPairing.onclick = async () => {
      model.pairingAdmit = true;
      model.pairingOpen = true;
      model.pairingConfirmed = false;
      if (model.draftMemberLists === null) {
        model.draftMemberLists = model.lists.map((l) => l.sync_id).join(",");
      }
      model.pairStatus = await getPairStatus().catch(() => null);
      render();
    };
  }

  document.querySelectorAll<HTMLButtonElement>("[data-pair-mode]").forEach((btn) => {
    btn.onclick = () => {
      const mode = btn.dataset.pairMode;
      if (mode === "lan" || mode === "offline") {
        model.pairMode = mode;
        render();
      }
    };
  });

  const inpDeviceName = document.getElementById("inp-device-name") as HTMLInputElement | null;
  if (inpDeviceName) {
    inpDeviceName.oninput = () => {
      model.draftDeviceName = inpDeviceName.value;
    };
  }

  const inpPairAddr = document.getElementById("inp-pair-addr") as HTMLInputElement | null;
  if (inpPairAddr) {
    inpPairAddr.oninput = () => {
      model.draftPairAddr = inpPairAddr.value;
    };
  }

  const stopPairPoll = () => {
    if (pairPollTimer !== null) {
      window.clearInterval(pairPollTimer);
      pairPollTimer = null;
    }
  };

  const ensurePairPoll = () => {
    if (pairPollTimer !== null) return;
    pairPollTimer = window.setInterval(async () => {
      if (!model.pairingOpen) {
        stopPairPoll();
        return;
      }
      const operation = pairingOperation;
      const next = await getPairStatus().catch(() => null);
      if (!next || operation !== pairingOperation || !model.pairingOpen || model.pairingAction === "cancelling") return;
      const changed =
        next.pending !== model.pairStatus?.pending ||
        next.waiting !== model.pairStatus?.waiting ||
        next.sas !== model.pairStatus?.sas ||
        next.error !== model.pairStatus?.error;
      if (changed) {
        model.pairStatus = next;
        if (next.pending || !next.waiting) stopPairPoll();
        render();
      }
    }, 600);
  };

  const btnStartPairListen = document.getElementById("btn-start-pair-listen");
  if (btnStartPairListen) {
    btnStartPairListen.onclick = async () => {
      model.pairingAdmit = true;
      model.pairingBusy = true;
      render();
      try {
        model.pairStatus = await startPairListening({
          deviceName: model.draftDeviceName || null,
        });
        ensurePairPoll();
      } catch (e) {
        showToast(`Greška pokretanja uparivanja: ${e}`);
      } finally {
        model.pairingBusy = false;
        render();
      }
    };
  }

  const btnStopPairListen = document.getElementById("btn-stop-pair-listen");
  if (btnStopPairListen) {
    btnStopPairListen.onclick = async () => {
      stopPairPoll();
      model.pairStatus = await stopPairListening().catch(() => null);
      render();
    };
  }

  const btnDiscoverPairPeers = document.getElementById("btn-discover-pair-peers");
  if (btnDiscoverPairPeers) {
    btnDiscoverPairPeers.onclick = async () => {
      model.pairingBusy = true;
      render();
      try {
        model.lanPeersDiscovered = await discoverLanPeers();
        if (!model.lanPeersDiscovered.some((p) => (p.pairPort ?? 0) > 0)) {
          showToast("Nije pronađen nijedan uređaj koji čeka uparivanje na LAN-u.");
        }
      } catch (e) {
        showToast(`Greška LAN pretrage: ${e}`);
      } finally {
        model.pairingBusy = false;
        render();
      }
    };
  }

  const startLiveDial = async (addr: string) => {
    if (!addr.trim()) return showToast("Unesite IP:port drugog uređaja.");
    model.pairingAdmit = model.members.length > 0;
    model.pairingBusy = true;
    render();
    try {
      model.pairStatus = await dialPairPeer({
        addr: addr.trim(),
        deviceName: model.draftDeviceName || null,
      });
      model.pairingConfirmed = false;
    } catch (e) {
      showToast(`Greška spajanja na uređaj: ${e}`);
    } finally {
      model.pairingBusy = false;
      render();
    }
  };

  document.querySelectorAll<HTMLButtonElement>("[data-dial-discovered]").forEach((btn) => {
    btn.onclick = () => {
      const addr = btn.dataset.dialDiscovered;
      if (addr) void startLiveDial(addr);
    };
  });

  const btnDialPair = document.getElementById("btn-dial-pair");
  if (btnDialPair) {
    btnDialPair.onclick = () => {
      void startLiveDial(inpPairAddr?.value ?? model.draftPairAddr);
    };
  }

  const btnConfirmLivePairing = document.getElementById("btn-confirm-live-pairing");
  if (btnConfirmLivePairing) {
    btnConfirmLivePairing.onclick = async () => {
      if (!model.pairingConfirmed || model.pairingBusy) return;
      const canAdmit = model.pairStatus?.can_admit ?? false;
      const admit = canAdmit && model.pairingAdmit;
      const role = ((selMemberRole?.value as PeerRole) ?? model.pairingRole) || "family_member";
      const sharedLists =
        !admit || role === "own_device"
          ? "*"
          : (model.draftMemberLists ?? "").split(",").filter(Boolean).join(",");
      if (admit && role === "family_member" && !sharedLists) {
        return showToast("Odaberite barem jedan popis za dijeljenje.");
      }
      const operation = ++pairingOperation;
      model.pairingBusy = true;
      model.pairingAction = "confirming";
      render();
      try {
        const outcome = await confirmPairPeer({
          approved: true,
          role,
          sharedLists,
          admit,
        });
        if (operation !== pairingOperation) return;
        stopPairPoll();
        const [status, members, lanStatus, ledgerStats] = await Promise.all([
          getPairStatus().catch(() => null),
          listNetworkMembers(),
          getLanStatus().catch(() => model.lanStatus),
          getLedgerStats().catch(() => model.ledgerStats),
        ]);
        if (operation !== pairingOperation) return;
        model.pairStatus = status;
        model.pairingOpen = false;
        model.pairingConfirmed = false;
        model.draftMemberLists = null;
        model.members = members;
        model.lanStatus = lanStatus;
        model.ledgerStats = ledgerStats;
        if (model.ledgerStats?.network_name) {
          model.draftNetworkName = model.ledgerStats.network_name;
        }
        showToast(outcome.message);
      } catch (e) {
        if (operation === pairingOperation) showToast(`Greška potvrde uparivanja: ${e}`);
      } finally {
        if (operation === pairingOperation) {
          model.pairingBusy = false;
          model.pairingAction = null;
          render();
        }
      }
    };
  }

  const btnRejectLivePairing = document.getElementById("btn-reject-live-pairing");
  if (btnRejectLivePairing) {
    btnRejectLivePairing.onclick = () => { void cancelPairing(); };
  }

  const btnLanStart = document.getElementById("btn-lan-start");
  if (btnLanStart) {
    btnLanStart.onclick = async () => {
      model.lanBusy = true;
      render();
      try {
        model.lanStatus = await startLanSync();
        showToast("LAN servis pokrenut.");
      } catch (e) {
        showToast(`Greška pokretanja LAN servisa: ${e}`);
      } finally {
        model.lanBusy = false;
        render();
      }
    };
  }

  const btnLanStop = document.getElementById("btn-lan-stop");
  if (btnLanStop) {
    btnLanStop.onclick = async () => {
      model.lanBusy = true;
      render();
      try {
        model.lanStatus = await stopLanSync();
        showToast("LAN servis zaustavljen.");
      } catch (e) {
        showToast(`Greška zaustavljanja LAN servisa: ${e}`);
      } finally {
        model.lanBusy = false;
        render();
      }
    };
  }

  const btnLanPause = document.getElementById("btn-lan-pause");
  if (btnLanPause) {
    btnLanPause.onclick = async () => {
      const nextPaused = !(model.lanStatus?.paused ?? false);
      try {
        model.lanStatus = await setLanPaused(nextPaused);
        render();
        showToast(nextPaused ? "LAN razmjena pauzirana." : "LAN razmjena nastavljena.");
      } catch (e) {
        showToast(`Greška promjene stanja LAN servisa: ${e}`);
      }
    };
  }

  const btnLanSyncNow = document.getElementById("btn-lan-sync-now");
  if (btnLanSyncNow) {
    btnLanSyncNow.onclick = async () => {
      model.lanBusy = true;
      render();
      try {
        const synced = await triggerLanSync();
        await refreshConflictData();
        model.members = await listNetworkMembers();
        model.lanStatus = await getLanStatus().catch(() => model.lanStatus);
        showToast(`LAN razmjena dovršena (sinkroniziranih partnera: ${synced}).`);
      } catch (e) {
        showToast(`Greška LAN razmjene: ${e}`);
      } finally {
        model.lanBusy = false;
        render();
      }
    };
  }

  document.querySelectorAll<HTMLInputElement>("[data-manual-addr-input]").forEach((inp) => {
    inp.oninput = () => {
      const key = inp.dataset.manualAddrInput;
      if (key) model.draftManualAddrs[key] = inp.value;
    };
  });

  document.querySelectorAll<HTMLButtonElement>("[data-save-manual-addr]").forEach((btn) => {
    btn.onclick = async () => {
      const key = btn.dataset.saveManualAddr;
      if (!key) return;
      const addr = (model.draftManualAddrs[key] ?? "").trim();
      try {
        await setManualPeerAddr(key, addr || null);
        model.lanStatus = await getLanStatus().catch(() => model.lanStatus);
        render();
        showToast(addr ? `Ručna adresa spremljena: ${addr}` : "Ručna adresa uklonjena.");
      } catch (e) {
        showToast(`Greška adrese partnera: ${e}`);
      }
    };
  });

  document.querySelectorAll<HTMLButtonElement>("[data-sync-peer-at]").forEach((btn) => {
    btn.onclick = async () => {
      const key = btn.dataset.syncPeerAt;
      if (!key) return;
      const rec = peerSyncRecord(key);
      const addr = (model.draftManualAddrs[key] ?? rec?.manual_addr ?? rec?.last_addr ?? "").trim();
      if (!addr) return showToast("Unesite IP:port adresu partnera.");
      model.lanBusy = true;
      render();
      try {
        const res = await syncLanPeerAt(key, addr);
        await refreshConflictData();
        model.members = await listNetworkMembers();
        model.lanStatus = await getLanStatus().catch(() => model.lanStatus);
        showToast(`Razmjena dovršena: primljeno ${res.total_applied_versions}, poslano ${res.total_peer_applied_versions}.`);
      } catch (e) {
        model.lanStatus = await getLanStatus().catch(() => model.lanStatus);
        showToast(`Greška razmjene s partnerom: ${e}`);
      } finally {
        model.lanBusy = false;
        render();
      }
    };
  });

  document.querySelectorAll<HTMLInputElement>("[data-pair-list]").forEach((chk) => {
    chk.onchange = () => {
      const syncId = chk.dataset.pairList;
      if (!syncId) return;
      const current = new Set((model.draftMemberLists ?? "").split(",").filter(Boolean));
      if (chk.checked) {
        current.add(syncId);
      } else {
        current.delete(syncId);
      }
      model.draftMemberLists = [...current].join(",");
      render();
    };
  });

  const pairingConfirmedChk = document.getElementById("pairing-confirmed") as HTMLInputElement | null;
  if (pairingConfirmedChk) {
    pairingConfirmedChk.onchange = () => {
      model.pairingConfirmed = pairingConfirmedChk.checked;
      render();
    };
  }

  const btnRejectPairing = document.getElementById("btn-reject-pairing");
  if (btnRejectPairing) {
    btnRejectPairing.onclick = async () => {
      model.pairingConfirmed = false;
      model.pairingOpen = false;
      model.pendingSasCode = await newSasCode();
      render();
      showToast("Uparivanje odbijeno — generiran je novi kod.");
    };
  }

  document.querySelectorAll<HTMLInputElement>("[data-export-list]").forEach((chk) => {
    chk.onchange = () => {
      const syncId = chk.dataset.exportList;
      if (!syncId) return;
      if (chk.checked) {
        if (!model.exportListIds.includes(syncId)) {
          model.exportListIds = [...model.exportListIds, syncId];
        }
      } else {
        model.exportListIds = model.exportListIds.filter((id) => id !== syncId);
      }
      render();
    };
  });

  const btnExportBundle = document.getElementById("btn-export-bundle");
  if (btnExportBundle) {
    btnExportBundle.onclick = async () => {
      await trackPackageExport("own_device");
    };
  }

  const btnExportFamilyBundle = document.getElementById("btn-export-family-bundle");
  if (btnExportFamilyBundle) {
    btnExportFamilyBundle.onclick = async () => {
      const sharedFilter = model.exportListIds.join(",") || null;
      await trackPackageExport("family_member", sharedFilter);
    };
  }

  const btnSaveNetName = document.getElementById("btn-save-net-name");
  if (btnSaveNetName) {
    btnSaveNetName.onclick = async () => {
      const val = inpNetworkName?.value ?? model.draftNetworkName ?? "";
      await setNetworkName(val);
      model.draftNetworkName = null;
      model.ledgerStats = await getLedgerStats();
      render();
      showToast(`Naziv mreže spremljen: ${model.ledgerStats.network_name}`);
    };
  }

  const btnAddMember = document.getElementById("btn-add-member");
  if (btnAddMember) {
    btnAddMember.onclick = async () => {
      if (!model.pairingConfirmed || model.pairingBusy) return;
      const name = (inpMemberName?.value ?? model.draftMemberName).trim();
      const role = ((selMemberRole?.value as PeerRole) ?? model.pairingRole) || "family_member";
      const sharedLists =
        role === "own_device"
          ? "*"
          : (model.draftMemberLists ?? "").split(",").filter(Boolean).join(",");
      if (!name) return showToast("Unesite naziv uređaja ili člana obitelji.");
      if (role === "family_member" && !sharedLists) {
        return showToast("Odaberite barem jedan popis za dijeljenje.");
      }
      model.pairingBusy = true;
      render();
      try {
        await addNetworkMember({
          name,
          role,
          sasCode: model.pendingSasCode,
          sharedLists,
        });
        model.draftMemberName = "";
        model.draftMemberLists = null;
        model.pairingOpen = false;
        model.pairingConfirmed = false;
        model.members = await listNetworkMembers();
        model.pendingSasCode = await newSasCode();
        showToast(
          role === "own_device"
            ? `Uređaj "${name}" dodan u evidenciju.`
            : `Član obitelji "${name}" dodan u evidenciju.`,
        );
      } catch (e) {
        showToast(`Greška dodavanja u mrežu: ${e}`);
      } finally {
        model.pairingBusy = false;
        render();
      }
    };
  }

  document.querySelectorAll<HTMLButtonElement>("[data-member-access]").forEach((btn) => {
    btn.onclick = () => {
      const peerId = btn.dataset.memberAccess;
      model.accessMember = model.members.find((m) => m.peer_id === peerId) ?? null;
      model.removalMember = null;
      render();
    };
  });

  const btnReviewRemoveMember = document.getElementById("btn-review-remove-member");
  if (btnReviewRemoveMember) {
    btnReviewRemoveMember.onclick = () => {
      model.removalMember = model.accessMember;
      render();
    };
  }

  document.querySelectorAll<HTMLButtonElement>("[data-remove-member]").forEach((btn) => {
    btn.onclick = async () => {
      const peerId = btn.dataset.removeMember;
      if (!peerId) return;
      await removeNetworkMember(peerId);
      model.removalMember = null;
      model.accessMember = null;
      model.members = await listNetworkMembers();
      model.conflicts = await identityConflicts();
      render();
      showToast("Član/uređaj uklonjen iz evidencije.");
    };
  });

  const inpImportBundle = document.getElementById("inp-import-bundle") as HTMLInputElement | null;
  if (inpImportBundle) {
    inpImportBundle.onchange = async () => {
      const file = inpImportBundle.files?.[0];
      if (!file) return;
      let text = "";
      let counts: [number,number,number] = [0,0,0];
      await syncTracker.run("Uvoz paketa",[
        {label:"Čitanje datoteke",action:async () => {text=await file.text();}},
        {label:"Provjera i primjena podataka u bazu",commitsData:true,action:async () => {counts=await importSyncBundleJson(text);}},
        {label:"Provjera cjelovitosti računa i osvježavanje prikaza",action:async () => {await refreshConflictData();model.conflictReview=null;}},
      ],() => `Uvezeno: ${counts[0]} trgovina, ${counts[1]} artikala, ${counts[2]} popisa.${model.incompleteReceipts ? ` Računi koji još čekaju potpune podatke: ${model.incompleteReceipts}.` : ""}`);
    };
  }

  const btnCompact = document.getElementById("btn-compact-ledger");
  if (btnCompact) {
    btnCompact.onclick = async () => {
      try {
        const removed = await runLedgerCompact();
        model.ledgerStats = await getLedgerStats();
        render();
        showToast(`Knjiga verzija očišćena (uklonjeno ${removed} zastarjelih međukoraka).`);
      } catch (e) {
        showToast(`Greška čišćenja knjige verzija: ${e}`);
      }
    };
  }
}

/**
 * A link to another website opens in the system browser; the app window has no
 * browser of its own, so such a link would otherwise do nothing.
 */
document.addEventListener("click", event => {
  const link = (event.target as Element | null)?.closest?.('a[href^="https://"]') as HTMLAnchorElement | null;
  if (!link || !("__TAURI_INTERNALS__" in window)) return;
  event.preventDefault();
  void openUrl(link.href).catch(error => showToast(`Poveznica se nije otvorila: ${error}`));
});

/**
 * Android Natrag: first closes the camera or an open window, then returns to the
 * lists, and only from the lists leaves the app (the cart is kept on the device).
 */
async function handleBack(): Promise<void> {
  if (nativeScannerActive) { nativeScanCancelled = true; stopScannerCamera(); return; }
  if (model.scannerOpen) { stopScannerCamera(); model.scannerOpen = false; render(); return; }
  if (model.pairingOpen) { await cancelPairing(); return; }
  if (editingCartItemId || editingPlanItemId !== null || model.selectedReceipt || model.accessMember || model.removalMember
    || confirmRemoveStore !== null || model.confirmDeleteListId !== null || shopChooserListId !== null || model.newListOpen
    || confirmEmptyCart || confirmDeleteReceipt) {
    shopChooserListId = null;
    model.newListOpen = false;
    confirmEmptyCart = false;
    editingCartItemId = null;
    editingPlanItemId = null;
    model.selectedReceipt = null;
    confirmDeleteReceipt = false;
    model.accessMember = null;
    model.removalMember = null;
    confirmRemoveStore = null;
    model.confirmDeleteListId = null;
    renderInPlace();
    return;
  }
  if (model.tab !== "planer") {
    leavePage("planer");
    syncDetailsOpen = false;
    model.tab = "planer";
    render();
    return;
  }
  await exitApp(0).catch(() => {});
}

/** True when fresh data arrived while the user was typing or in a window; shown at the next chance. */
let viewStale = false;

/**
 * Reads lists and stores again (and receipts and products when asked), as a family
 * member's device may have changed them. Redraws only when the user is not typing or
 * in an open window; otherwise as soon as they leave the field.
 */
async function refreshFromOtherDevices(full = false): Promise<void> {
  // A read that started before the user's own change must not undo it on screen.
  const listsBefore = model.lists;
  let lists: ShoppingList[], stores: Store[];
  try {
    [lists, stores] = await Promise.all([listShoppingLists(), listStores()]);
    if (full) {
      const [receipts, products] = await Promise.all([listReceipts(), listProducts(model.productSearch)]);
      if (receipts.length !== model.receipts.length || receipts[0]?.sync_id !== model.receipts[0]?.sync_id) {
        model.receipts = receipts;
        viewStale = true;
      }
      model.products = products;
    }
  } catch {
    return;
  }
  if (model.lists !== listsBefore) return;
  if (JSON.stringify(lists) === JSON.stringify(model.lists) && JSON.stringify(stores) === JSON.stringify(model.stores) && !viewStale) return;
  model.lists = lists;
  model.stores = stores;
  keepPurchaseStore(stores);
  // Lines still waiting follow the list's amounts; a line whose item someone else bought only says so.
  await syncWaitingLines();
  viewStale = true;
  redrawIfIdle();
}

/** Redraws fresh data unless the user is typing or in an open window. */
function redrawIfIdle(): void {
  if (!viewStale) return;
  const active = document.activeElement;
  const typing = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement;
  const windowOpen = editingCartItemId || editingPlanItemId !== null || model.selectedReceipt || model.pairingOpen || model.scannerOpen || receiptSaving || addingPlanned;
  if (typing || windowOpen) return;
  viewStale = false;
  renderInPlace();
}

async function init() {
  // The cart first, so a failing call below cannot leave an empty cart that overwrites it.
  restoreCart();
  try {
    model.stores = await listStores();
    keepPurchaseStore(model.stores);
    model.products = await listProducts();
    model.receipts = await listReceipts();
    model.lists = await listShoppingLists();
    model.ledgerStats = await getLedgerStats();
    model.members = await listNetworkMembers();
    model.lanStatus = await getLanStatus().catch(() => null);
    model.pendingSasCode = await newSasCode();
    model.incompleteReceipts = await incompleteReceiptCount();
    model.conflicts = await identityConflicts();
    homeBranches = await retailHomeBranches().catch(() => []);
    model.canShareLists = await getPairStatus().then(status => status?.can_admit ?? false).catch(() => false);
    const pbUrl = await getPocketbaseUrl();
    if (pbUrl) model.pocketbaseUrl = pbUrl;
  } catch (e) {
    console.error("Init error:", e);
  }
  // Listeners even when a call above failed: Natrag and fresh data must keep working.
  void onBackButtonPress(() => { void handleBack(); }).catch(() => {});
  void listenLanStatusChanged((st) => {
    model.lanStatus = st;
    render();
    void refreshFromOtherDevices();
  }).catch(() => {});
  void listenDataChanged(() => void refreshFromOtherDevices(true)).catch(() => {});
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void refreshFromOtherDevices(true); });
  document.addEventListener("focusout", () => window.setTimeout(redrawIfIdle, 400));
  window.setInterval(() => { if (document.visibilityState === "visible") void refreshFromOtherDevices(); }, 15_000);
  render();
}

void init();
