import { calcLineCents } from "../../api";
import type { CartItem, Unit } from "../../types";

/** An article being put into the cart: scanned, typed or picked from the suggestions. */
export interface NewLine {
  barcode: string;
  name: string;
  quantity: number;
  unit: Unit;
  priceCents: number;
  image: string | null;
}

export interface CartState {
  cart: readonly CartItem[];
  /** The list item each cart line was made from, by cart line id. */
  origins: ReadonlyMap<string, number>;
  /** List lines the user has already taken in the shop: scanned, picked or edited. */
  taken: ReadonlySet<string>;
}

const fold = (text: string) => text.trim().toLocaleLowerCase("hr");
const words = (text: string) => fold(text).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d")
  .split(/[^\p{L}\p{N}]+/u).filter(word => word.length >= 3);

/** A line from the list that the user has not yet taken off the shelf. */
export const waiting = (state: CartState, line: CartItem) => state.origins.has(line.id) && !state.taken.has(line.id);

/**
 * The cart line a new article belongs to: a line with the same barcode (a waiting
 * list line in any unit, a taken line only in the same unit), or a waiting list
 * line with the same name and unit. None means a new line.
 */
export function matchCartLine(state: CartState, line: NewLine): CartItem | undefined {
  if (line.barcode) {
    const same = state.cart.find(item => item.barcode === line.barcode && (waiting(state, item) || item.unit === line.unit));
    if (same) return same;
  }
  // By name only onto a line without a barcode of its own (or the same one): two barcodes are two articles.
  return state.cart.find(item => waiting(state, item) && (!item.barcode || item.barcode === line.barcode)
    && item.unit === line.unit && fold(item.name) === fold(line.name));
}

/** Units priced the same way: per kg (kg, g), per L (l, ml), or per piece. */
export const sameBasis = (a: Unit, b: Unit) => a === b || (["kg", "g"].includes(a) && ["kg", "g"].includes(b)) || (["l", "ml"].includes(a) && ["l", "ml"].includes(b));

/**
 * List lines written by hand (no barcode) that a cart line of its own may be:
 * every word of the shorter name is in the longer one ("mlijeko" and "Dukat svježe
 * mlijeko 2,8%"). Asked beside that cart line, so nothing is lost if unanswered.
 */
export function pairCandidates(state: CartState, own: CartItem): CartItem[] {
  if (state.origins.has(own.id)) return [];
  const scanned = words(own.name);
  if (!scanned.length) return [];
  return state.cart.filter(item => {
    if (item.id === own.id || !waiting(state, item) || item.barcode) return false;
    const listed = words(item.name);
    if (!listed.length) return false;
    const [short, long] = listed.length <= scanned.length ? [listed, scanned] : [scanned, listed];
    return short.every(word => long.some(other => other.startsWith(word) || word.startsWith(other)));
  });
}

/**
 * The line after the article is put onto it. A waiting list line takes the real
 * name, barcode and price; its planned amount stays unless the user typed another.
 * A line already taken counts the new quantity on top, as adding it again means one more.
 */
export function mergeInto(target: CartItem, line: NewLine, firstTime: boolean, typedQuantity: boolean): CartItem {
  const keepPlan = firstTime && !typedQuantity;
  const unit = keepPlan ? target.unit : firstTime ? line.unit : target.unit;
  const quantity = keepPlan ? target.quantity : firstTime ? line.quantity : target.quantity + line.quantity;
  // A price per piece does not fit a line planned per kg, and the other way round.
  const price = line.priceCents && sameBasis(line.unit, unit) ? line.priceCents : target.unit_price_cents;
  return {
    ...target,
    // The product's own name goes to the receipt and the catalog, not the short one from the list.
    name: line.barcode && line.name.trim() ? line.name.trim() : target.name,
    barcode: target.barcode || line.barcode,
    unit,
    quantity,
    unit_price_cents: price,
    total_cents: calcLineCents(quantity, unit, price),
    image_data_url: target.image_data_url || line.image,
  };
}

/**
 * A line of the user's own put onto the hand-written list line it is. Its own amount
 * holds when the user changed it or it is priced another way (a 2 kg bag for "1,5 kg
 * jabuka"); otherwise the planned amount stays, at the real price.
 */
export function pairInto(listLine: CartItem, own: CartItem, ownChanged: boolean): CartItem {
  return mergeInto(listLine, asNewLine(own), true, ownChanged || !sameBasis(own.unit, listLine.unit));
}

export function newCartLine(line: NewLine, id: string): CartItem {
  return {
    id, barcode: line.barcode, name: line.name, quantity: line.quantity, unit: line.unit,
    unit_price_cents: line.priceCents, total_cents: calcLineCents(line.quantity, line.unit, line.priceCents), image_data_url: line.image,
  };
}

/** A cart line seen as a new article. */
export function asNewLine(item: CartItem): NewLine {
  return { barcode: item.barcode, name: item.name, quantity: item.quantity, unit: item.unit, priceCents: item.unit_price_cents, image: item.image_data_url ?? null };
}

/** A line with another price, its total recomputed. */
export function withPrice(item: CartItem, priceCents: number): CartItem {
  return { ...item, unit_price_cents: priceCents, total_cents: calcLineCents(item.quantity, item.unit, priceCents) };
}

/**
 * The quantity, unit and price that go onto the list or into the cart for an offer
 * when the user typed an amount. A weight or volume only fits an offer priced per
 * kg or L; a packaged offer stays one package at its price.
 */
export function offerAmount(typed: { quantity: number; unit: Unit } | null, offer: { priceCents: number; unitPriceCents: number | null; basis: string | null }): { quantity: number; unit: Unit; priceCents: number } {
  const one = { quantity: 1, unit: "kom" as Unit, priceCents: offer.priceCents };
  if (!typed) return one;
  if (typed.unit === "kom") return { quantity: typed.quantity, unit: "kom", priceCents: offer.priceCents };
  const perKg = typed.unit === "kg" || typed.unit === "g";
  const fits = offer.unitPriceCents !== null && (perKg ? offer.basis === "kg" : offer.basis === "L");
  return fits ? { quantity: typed.quantity, unit: typed.unit, priceCents: offer.unitPriceCents! } : one;
}

/**
 * What a cart line from the list means now, by the lists as they are: still to buy,
 * bought or removed meanwhile (by someone else or on the list), or from a list gone.
 */
export function listLineStatus(plannedId: number, items: readonly { id: number; checked: boolean }[]): "open" | "bought" | "gone" {
  const item = items.find(i => i.id === plannedId);
  return !item ? "gone" : item.checked ? "bought" : "open";
}
