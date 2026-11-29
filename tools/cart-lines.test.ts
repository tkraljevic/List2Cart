import {test,expect} from "bun:test";
import type {CartItem} from "../src/types";
import {listLineStatus,matchCartLine,mergeInto,offerAmount,pairCandidates,pairInto} from "../src/ui/commerce/cart-lines";

const line=(id:string,name:string,o:Partial<CartItem>={}):CartItem=>({id,barcode:"",name,quantity:1,unit:"kom",unit_price_cents:0,total_cents:0,image_data_url:null,...o});
const scan=(name:string,o:Partial<{barcode:string;quantity:number;unit:"kom"|"kg"|"g"|"l"|"ml";priceCents:number}>={})=>({barcode:"385",name,quantity:1,unit:"kom" as const,priceCents:129,image:null,...o});

test("a scanned article finds its list line by barcode, and a taken line only in the same unit",()=>{
 const milk=line("a","Mlijeko",{barcode:"385",quantity:2});
 const state={cart:[milk],origins:new Map([["a",7]]),taken:new Set<string>()};
 expect(matchCartLine(state,scan("Dukat mlijeko"))?.id).toBe("a");
 const taken={...state,taken:new Set(["a"])};
 expect(matchCartLine(taken,scan("Dukat mlijeko"))?.id).toBe("a");
 expect(matchCartLine(taken,scan("Dukat mlijeko",{unit:"l"}))).toBeUndefined();
});

test("the first scan keeps the planned amount unless one was typed; a second one counts on top",()=>{
 const milk=line("a","Mlijeko",{quantity:2,unit_price_cents:99});
 const first=mergeInto(milk,scan("Dukat svježe mlijeko"),true,false);
 expect([first.quantity,first.unit_price_cents,first.total_cents,first.barcode,first.name]).toEqual([2,129,258,"385","Dukat svježe mlijeko"]);
 expect(mergeInto(milk,scan("Dukat",{quantity:3}),true,true).quantity).toBe(3);
 expect(mergeInto(first,scan("Dukat svježe mlijeko"),false,false).quantity).toBe(3);
 expect(mergeInto(milk,scan("Dukat",{priceCents:0}),true,false).unit_price_cents).toBe(99);
 // 1,5 kg planned and a price per piece: the plan stays, the piece price does not fit it.
 const apples=line("b","Jabuke",{quantity:1.5,unit:"kg",unit_price_cents:199});
 expect(mergeInto(apples,scan("Jabuke Idared"),true,false)).toMatchObject({quantity:1.5,unit:"kg",unit_price_cents:199});
});

test("only hand-written list lines whose name fits are offered beside a scanned line",()=>{
 const own=line("x","Dukat svježe mlijeko 2,8%",{barcode:"385"});
 const cart=[line("a","Mlijeko"),line("b","Kruh"),line("c","Jaja",{barcode:"111"}),own];
 const state={cart,origins:new Map([["a",1],["b",2],["c",3]]),taken:new Set<string>()};
 expect(pairCandidates(state,own).map(i=>i.id)).toEqual(["a"]);
 expect(pairCandidates(state,line("y","Čokolada Dorina"))).toEqual([]);
 expect(pairCandidates(state,cart[0])).toEqual([]);
});

test("pairing keeps the planned amount unless the own line was changed or is priced another way",()=>{
 const listed=line("a","Mlijeko",{quantity:2});
 expect(pairInto(listed,line("x","Dukat mlijeko",{barcode:"385",unit_price_cents:129}),false)).toMatchObject({quantity:2,unit_price_cents:129,barcode:"385",name:"Dukat mlijeko"});
 expect(pairInto(listed,line("x","Dukat mlijeko",{barcode:"385",quantity:1,unit_price_cents:129}),true).quantity).toBe(1);
 const apples=line("b","Jabuke",{quantity:1.5,unit:"kg"});
 expect(pairInto(apples,line("y","Jabuke Idared 2kg",{barcode:"9",unit_price_cents:349}),false)).toMatchObject({quantity:1,unit:"kom",unit_price_cents:349});
 const bananas=line("c","Banane",{quantity:1.5,unit:"kg"});
 expect(pairInto(bananas,line("z","Banane Chiquita",{barcode:"8",unit:"kg",unit_price_cents:149}),false)).toMatchObject({quantity:1.5,unit:"kg",unit_price_cents:149});
});

test("a taken list line is not offered again, and a name match never joins two barcodes",()=>{
 const own=line("x","Kruh raženi",{barcode:"222"});
 const state={cart:[line("a","Kruh"),own],origins:new Map([["a",1]]),taken:new Set(["a"])};
 expect(pairCandidates(state,own)).toEqual([]);
 const bread=line("b","Kruh",{barcode:"111"});
 expect(matchCartLine({cart:[bread],origins:new Map([["b",2]]),taken:new Set<string>()},scan("Kruh",{barcode:"222"}))).toBeUndefined();
});

test("a typed weight goes with a price per kg; a package stays one package",()=>{
 expect(offerAmount({quantity:1.5,unit:"kg"},{priceCents:249,unitPriceCents:166,basis:"kg"})).toEqual({quantity:1.5,unit:"kg",priceCents:166});
 expect(offerAmount({quantity:1.5,unit:"kg"},{priceCents:249,unitPriceCents:null,basis:null})).toEqual({quantity:1,unit:"kom",priceCents:249});
 expect(offerAmount({quantity:3,unit:"kom"},{priceCents:249,unitPriceCents:166,basis:"kg"})).toEqual({quantity:3,unit:"kom",priceCents:249});
 expect(offerAmount(null,{priceCents:249,unitPriceCents:166,basis:"kg"})).toEqual({quantity:1,unit:"kom",priceCents:249});
});

test("a cart line knows when its list item was bought or removed meanwhile",()=>{
 const items=[{id:1,checked:false},{id:2,checked:true}];
 expect([listLineStatus(1,items),listLineStatus(2,items),listLineStatus(3,items)]).toEqual(["open","bought","gone"]);
});
