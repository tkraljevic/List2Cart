import type { CartItem, PlannedItem, ShoppingList, Store } from "../../types";
import { calcLineCents, formatCents } from "../../api";
import { formatQuantity } from "../../shopping";
import { chainForStoreName, chainName, fold } from "./quick-find";

type Escape = (value: unknown) => string;

/** The items of one list that are bought in the same store. */
export interface StoreGroup {
  /** Empty for items that name no store. */
  key: string;
  label: string;
  items: PlannedItem[];
  remaining: number;
  remainingCents: number;
}

export const NO_STORE_LABEL = "Bez trgovine";

const lineCents = (item: PlannedItem) => calcLineCents(item.quantity, item.unit, item.estimated_price_cents);

/**
 * One key for every way the same store is written: "Konzum" from a price list and
 * the user's own "Super Konzum Ilica" are one trip to Konzum.
 */
export function storeKey(storeName: string | null | undefined): string {
  const name = (storeName ?? "").trim();
  if (!name) return "";
  return chainForStoreName(name) ?? fold(name);
}

/** The name a group of items is shown under. */
export function storeLabel(storeName: string | null | undefined): string {
  const name = (storeName ?? "").trim();
  if (!name) return NO_STORE_LABEL;
  const chain = chainForStoreName(name);
  return chain ? chainName(chain) : name;
}

/** Items by store, stores in alphabetical order, items without a store last. */
export function groupByStore(items: readonly PlannedItem[]): StoreGroup[] {
  const groups = new Map<string, StoreGroup>();
  for (const item of items) {
    const key = storeKey(item.store_name);
    let group = groups.get(key);
    if (!group) {
      group = { key, label: storeLabel(item.store_name), items: [], remaining: 0, remainingCents: 0 };
      groups.set(key, group);
    }
    group.items.push(item);
    if (!item.checked) {
      group.remaining++;
      group.remainingCents += lineCents(item);
    }
  }
  return [...groups.values()].sort((a, b) => Number(!a.key) - Number(!b.key) || a.label.localeCompare(b.label, "hr"));
}

/** "1 artikl", "3 artikla", "5 artikala", "21 artikl". */
export function countItems(count: number): string {
  const last = count % 10, lastTwo = count % 100;
  const word = last === 1 && lastTwo !== 11 ? "artikl" : last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14) ? "artikla" : "artikala";
  return `${count} ${word}`;
}

/** What is left to buy in a store, for its heading. */
export function groupSummary(group: StoreGroup): string {
  if (!group.remaining) return "Sve kupljeno";
  return `Još ${countItems(group.remaining)}${group.remainingCents ? ` · ${formatCents(group.remainingCents)}` : ""}`;
}

/** Stores that still have something to buy, for a list's card: "Konzum 2 · Lidl 1". */
export function storesToVisit(items: readonly PlannedItem[]): string {
  return groupByStore(items).filter(g => g.key && g.remaining).map(g => `${g.label} ${g.remaining}`).join(" · ");
}

/** A list is finished when it holds items and every one of them is bought. */
export function isListDone(items: readonly PlannedItem[]): boolean {
  return items.length > 0 && items.every(item => item.checked);
}

/** Lists that still have something to buy first, each part in its given order. */
export function openListsFirst<T extends Pick<ShoppingList, "items">>(lists: readonly T[]): T[] {
  return [...lists.filter(l => !isListDone(l.items)), ...lists.filter(l => isListDone(l.items))];
}

/** The user's own store a group of items is bought in, by the same key that groups them. */
export function storeForGroup(stores: readonly Store[], groupKey: string): Store | undefined {
  return groupKey ? stores.find(store => storeKey(store.name) === groupKey) : undefined;
}

/**
 * What goes into the cart for a purchase in one store: that store's items and the
 * ones that name no store, since those can be bought anywhere. Without a store,
 * everything left on the list.
 */
export function itemsForPurchase(items: readonly PlannedItem[], groupKey: string | null): PlannedItem[] {
  if (!groupKey) return [...items];
  return items.filter(item => { const key = storeKey(item.store_name); return key === groupKey || !key; });
}

/** Stores of a list with something left to buy, in the order the list shows them. */
export function storesLeft(items: readonly PlannedItem[]): StoreGroup[] {
  return groupByStore(items).filter(g => g.key && g.remaining > 0);
}

/** A cart line together with the list item it was made from. */
export interface CartLine {
  item: CartItem;
  plannedId: number;
}

/**
 * Cart lines for what is still to buy among the given items. Items already in the
 * cart are left out, so asking twice does not double the cart.
 */
export function cartLinesFor(items: readonly PlannedItem[], inCart: ReadonlySet<number>, newId: () => string): CartLine[] {
  return items.filter(item => !item.checked && !inCart.has(item.id)).map(item => ({
    plannedId: item.id,
    item: {
      id: newId(),
      barcode: item.barcode ?? "",
      name: item.name,
      quantity: item.quantity,
      unit: item.unit,
      unit_price_cents: item.estimated_price_cents,
      total_cents: lineCents(item),
      image_data_url: null,
    },
  }));
}

function renderRow(item: PlannedItem, escape: Escape): string {
  return `<div class="plan-row ${item.checked ? "is-checked" : ""}"><label class="row grow"><input type="checkbox" data-toggle-plan="${item.id}" ${item.checked ? "checked" : ""} /><span class="item-copy"><span class="item-title">${escape(item.name)}</span><span class="item-sub">${formatQuantity(item.quantity)} ${item.unit === "l" ? "L" : item.unit}</span></span></label><button class="text-button cart-edit-trigger" type="button" data-edit-plan="${item.id}" aria-label="Uredi količinu, cijenu i trgovinu za ${escape(item.name)}">${escape(formatCents(lineCents(item)))}<span>Uredi</span></button></div>`;
}

/**
 * The rows of a list. As soon as one item names a store, the rows stand under
 * their stores, each with what is left to buy there.
 */
export function renderPlanItems(items: readonly PlannedItem[], escape: Escape): string {
  const groups = groupByStore(items);
  if (!groups.some(g => g.key)) return items.map(item => renderRow(item, escape)).join("");
  return groups.map(group => `<section class="plan-group ${group.remaining ? "" : "is-done"}" aria-label="${escape(group.label)}">
    <div class="plan-group-head"><h3>${escape(group.label)}</h3><span class="item-sub">${escape(groupSummary(group))}</span></div>
    ${group.items.map(item => renderRow(item, escape)).join("")}</section>`).join("");
}

/**
 * Stores offered when an item is typed in by hand: the user's own stores and the
 * chains of their saved branches, each store once.
 */
export function storeChoices(storeNames: readonly string[], chains: readonly string[]): string[] {
  const seen = new Set<string>();
  const choices: string[] = [];
  for (const name of [...storeNames, ...chains.map(chainName)]) {
    const key = storeKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    choices.push(name.trim());
  }
  return choices;
}
