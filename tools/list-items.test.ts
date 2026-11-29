import {test,expect} from "bun:test";
import {cartLinesFor,countItems,groupByStore,groupSummary,isListDone,itemsForPurchase,openListsFirst,renderPlanItems,storeChoices,storeForGroup,storeKey,storesLeft,storesToVisit} from "../src/ui/commerce/list-items";
import {renderListCards} from "../src/ui/commerce/lists";
import {editPlannedItem,renderPlanEditor} from "../src/ui/commerce/plan-editor";
import {formatCents} from "../src/api";
import type {PlannedItem,Unit} from "../src/types";

let nextId=1;
const item=(name:string,store:string,cents=100,checked=false,quantity=1,unit:Unit="kom"):PlannedItem=>({id:nextId,sync_id:`item-${nextId++}`,list_id:1,barcode:null,name,quantity,unit,estimated_price_cents:cents,checked,updated_at:"",store_name:store});
const plain=(v:unknown)=>String(v);

test("the same store written two ways is one trip, and items without a store come last",()=>{
 const groups=groupByStore([item("Kruh",""),item("Mlijeko","Konzum",109),item("Kava","Kaufland",349),item("Linolada","Super Konzum Ilica",299),item("Sir","Pekara kod Ivana")]);
 expect(groups.map(g=>g.label)).toEqual(["Kaufland","Konzum","Pekara kod Ivana","Bez trgovine"]);
 expect(groups[1].items.map(i=>i.name)).toEqual(["Mlijeko","Linolada"]);
 expect(storeKey(" konzum ")).toBe(storeKey("Super Konzum Ilica"));
 expect(storeKey("")).toBe("");
});

test("a store's heading says what is left to buy there, not what is already bought",()=>{
 const [konzum]=groupByStore([item("Mlijeko","Konzum",109,false,2),item("Linolada","Konzum",299,true),item("Jabuke","Konzum",149,false,1.5,"kg")]);
 expect(konzum.remaining).toBe(2);
 expect(konzum.remainingCents).toBe(218+224);
 expect(groupSummary(konzum)).toBe(`Još 2 artikla · ${formatCents(442)}`);
 const [done]=groupByStore([item("Kava","Lidl",349,true)]);
 expect(groupSummary(done)).toBe("Sve kupljeno");
 const [unpriced]=groupByStore([item("Kruh","Lidl",0)]);
 expect(groupSummary(unpriced)).toBe("Još 1 artikl");
});

test("counts follow Croatian grammar",()=>{
 expect([1,2,4,5,11,12,14,21,22,25,101,112].map(countItems)).toEqual(["1 artikl","2 artikla","4 artikla","5 artikala","11 artikala","12 artikala","14 artikala","21 artikl","22 artikla","25 artikala","101 artikl","112 artikala"]);
});

test("a list's card names only the stores that still have something to buy",()=>{
 expect(storesToVisit([item("Mlijeko","Konzum"),item("Sok","Konzum"),item("Kava","Lidl",349,true),item("Sir","Kaufland"),item("Kruh","")])).toBe("Kaufland 1 · Konzum 2");
 expect(storesToVisit([item("Kruh","")])).toBe("");
});

test("rows stand under their stores once any item names one; a list without stores looks as before",()=>{
 const flat=renderPlanItems([item("Kruh",""),item("Sol","")],plain);
 expect(flat).not.toContain("plan-group");
 expect(flat.match(/class="plan-row/g)?.length).toBe(2);
 const grouped=renderPlanItems([item("Kruh",""),item("Mlijeko","Konzum",109),item("<b>Kava</b>","Lidl",349,true)],plain);
 expect(grouped.indexOf("<h3>Konzum</h3>")).toBeLessThan(grouped.indexOf("<h3>Lidl</h3>"));
 expect(grouped.indexOf("<h3>Lidl</h3>")).toBeLessThan(grouped.indexOf("<h3>Bez trgovine</h3>"));
 expect(grouped).toContain("Sve kupljeno");
 expect(grouped.match(/data-toggle-plan=/g)?.length).toBe(3);
 const escaped=renderPlanItems([item("<b>Kava</b>","<i>Lidl</i>")],v=>String(v).replace(/</g,"&lt;"));
 expect(escaped).not.toContain("<b>");
 expect(escaped).not.toContain("<i>");
});

test("stores offered for a hand-typed item hold each store once, the user's own name first",()=>{
 expect(storeChoices(["","Super Konzum Ilica","Pekara kod Ivana"],["konzum","lidl"])).toEqual(["Super Konzum Ilica","Pekara kod Ivana","Lidl"]);
});

test("a store's purchase takes only what is left to buy there, and never the same item twice",()=>{
 const items=[item("Mlijeko","Konzum",109,false,2),item("Linolada","Konzum",299,true),item("Kava","Kaufland",349),item("Jabuke","Super Konzum",149,false,1.5,"kg")];
 const konzum=groupByStore(items).find(g=>g.label==="Konzum")!;
 let n=0;
 const lines=cartLinesFor(konzum.items,new Set(),()=>`c${++n}`);
 expect(lines.map(l=>[l.item.name,l.item.total_cents,l.plannedId])).toEqual([["Mlijeko",218,items[0].id],["Jabuke",224,items[3].id]]);
 expect(lines[1].item).toMatchObject({id:"c2",barcode:"",quantity:1.5,unit:"kg",unit_price_cents:149});
 expect(cartLinesFor(konzum.items,new Set([items[0].id]),()=>"x").map(l=>l.item.name)).toEqual(["Jabuke"]);
 expect(cartLinesFor(konzum.items,new Set(lines.map(l=>l.plannedId)),()=>"x")).toEqual([]);
});

test("the purchase opens in the user's own store of that chain, when they have one",()=>{
 const store=(id:number,name:string)=>({id,sync_id:`s${id}`,name,location:"",color:"",item_count:0,updated_at:""});
 const stores=[store(1,"Lidl"),store(2,"Super Konzum Ilica")];
 expect(storeForGroup(stores,storeKey("Konzum"))?.id).toBe(2);
 expect(storeForGroup(stores,storeKey("Plodine"))).toBeUndefined();
 expect(storeForGroup(stores,"")).toBeUndefined();
});

test("a list is finished only when it has items and all are bought; finished lists go last",()=>{
 expect(isListDone([])).toBe(false);
 expect(isListDone([item("Kruh","",0,true),item("Sol","")])).toBe(false);
 expect(isListDone([item("Kruh","",0,true),item("Sol","Lidl",0,true)])).toBe(true);
 const list=(id:number,name:string,items:PlannedItem[])=>({id,sync_id:`l${id}`,name,store_id:null,store_name:null,items,total_estimated_cents:0,updated_at:"",shared:false});
 const lists=[list(1,"Gotov",[item("Kruh","",0,true)]),list(2,"Prazan",[]),list(3,"U tijeku",[item("Sol","Lidl")])];
 expect(openListsFirst(lists).map(l=>l.name)).toEqual(["Prazan","U tijeku","Gotov"]);
 const cards=renderListCards(lists,3,plain);
 expect(cards.indexOf("U tijeku")).toBeLessThan(cards.indexOf("Gotov"));
 expect(cards.match(/Završen</g)?.length).toBe(1);
});

test("store groups show what is left; the purchase starts from one button below the list",()=>{
 const html=renderPlanItems([item("Mlijeko","Konzum"),item("Kava","Lidl",349,true),item("Kruh","")],plain);
 expect(html).not.toContain("data-shop-group");
 expect(html).not.toContain("data-remove-plan");
 expect(html).toContain("<h3>Konzum</h3>");
});

test("an item is edited by the same rules as a cart line, and can move to another store",()=>{
 const milk=item("Mlijeko","Super Konzum",109);
 expect(editPlannedItem(milk,{quantity:"2,5",unit:"l",price:"0,99",store:" Lidl "})).toEqual({ok:true,quantity:2.5,unit:"l",priceCents:99,storeName:"Lidl"});
 expect(editPlannedItem(milk,{quantity:"1",unit:"kom",price:"1,09",store:""})).toMatchObject({ok:true,storeName:""});
 expect(editPlannedItem(milk,{quantity:"0",unit:"kom",price:"1,09",store:""}).ok).toBe(false);
 expect(editPlannedItem(milk,{quantity:"1",unit:"kom",price:"abc",store:""}).ok).toBe(false);
 const html=renderPlanEditor(milk,["Super Konzum","Lidl"],plain);
 expect(html).toContain(`<option value="Super Konzum" selected>`);
 expect(html).toContain(`<option value="Lidl" >`);
 expect(html).toContain(`value="1,09"`);
 expect(renderPlanItems([milk],plain)).toContain(`data-edit-plan="${milk.id}"`);
});

test("a purchase in one store takes its items and those without a store; the rest wait",()=>{
 const items=[item("Mlijeko","Konzum"),item("Kava","Lidl"),item("Kruh",""),item("Sir","Super Konzum",200,true)];
 expect(itemsForPurchase(items,"konzum").map(i=>i.name)).toEqual(["Mlijeko","Kruh","Sir"]);
 expect(itemsForPurchase(items,null).map(i=>i.name)).toEqual(["Mlijeko","Kava","Kruh","Sir"]);
 expect(storesLeft(items).map(g=>g.label)).toEqual(["Konzum","Lidl"]);
 expect(storesLeft([item("Kruh","")])).toEqual([]);
});
