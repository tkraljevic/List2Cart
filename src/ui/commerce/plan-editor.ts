import type { PlannedItem, Unit } from "../../types";
import { editCartItem } from "./cart-editor";
import { NO_STORE_LABEL, storeKey } from "./list-items";

export interface PlanEditValues { quantity: string; unit: Unit; price: string; store: string }
export type PlanEditResult =
  | { ok: true; quantity: number; unit: Unit; priceCents: number; storeName: string }
  | { ok: false; error: string };

/** Checks what was typed for a list item; the same rules as for a line in the cart. */
export function editPlannedItem(item: PlannedItem, values: PlanEditValues): PlanEditResult {
  const checked = editCartItem(
    { id: "", barcode: "", name: item.name, quantity: item.quantity, unit: item.unit, unit_price_cents: item.estimated_price_cents, total_cents: 0 },
    values,
  );
  if (!checked.ok) return checked;
  return { ok: true, quantity: checked.item.quantity, unit: checked.item.unit, priceCents: checked.item.unit_price_cents, storeName: values.store.trim() };
}

/** The dialog that changes one list item: how much, at what price, in which store. */
export function renderPlanEditor(item: PlannedItem, stores: readonly string[], escape: (value: unknown) => string): string {
  const unitOptions = (["kom", "kg", "g", "l", "ml"] as Unit[]).map(unit => `<option value="${unit}" ${unit === item.unit ? "selected" : ""}>${unit === "l" ? "L" : unit}</option>`).join("");
  const current = storeKey(item.store_name);
  const storeOptions = stores.map(name => `<option value="${escape(name)}" ${current && storeKey(name) === current ? "selected" : ""}>${escape(name)}</option>`).join("");
  return `<div class="modal-backdrop"><section class="modal-card commerce-editor" role="dialog" aria-modal="true" aria-labelledby="plan-edit-title">
    <div class="row space-between"><h2 id="plan-edit-title">${escape(item.name)}</h2><button class="icon-button" type="button" data-cancel-plan-edit aria-label="Zatvori uređivanje">×</button></div>
    <form id="plan-edit-form">
      <label class="field">Količina<input id="plan-edit-quantity" inputmode="decimal" value="${escape(String(item.quantity).replace(".", ","))}" required></label>
      <label class="field">Jedinica<select id="plan-edit-unit">${unitOptions}</select></label>
      <label class="field">Cijena po komadu / kg / L (€)<input id="plan-edit-price" inputmode="decimal" value="${escape((item.estimated_price_cents / 100).toFixed(2).replace(".", ","))}" required></label>
      <label class="field">Trgovina<select id="plan-edit-store"><option value="">${NO_STORE_LABEL}</option>${storeOptions}</select></label>
      <p id="plan-edit-error" class="error-inline" role="status"></p>
      <div class="dialog-actions"><button class="text-button btn-danger-ghost" type="button" data-remove-plan="${escape(item.sync_id)}">Ukloni s popisa</button><button class="btn btn-outline" type="button" data-cancel-plan-edit>Odustani</button><button class="btn btn-primary" type="submit">Spremi</button></div>
    </form></section></div>`;
}
