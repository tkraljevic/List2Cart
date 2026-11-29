# Plan popravaka (29. 11. 2026.)

Plan je nastao iz analize aplikacije po sedam područja. Naglasak je na
jednostavnosti: što se ne koristi ili radi isto što i nešto drugo, miče se.
Faze idu redom; svaka završava provjerom (`cargo xtask provjera`, frontend
testovi, tsc i pregled u pregledniku).

## Uvjet za svaku fazu: tok popisa i kupnje radi ispravno

Faza nije gotova dok ovi slijedovi ne rade bez greške i bez zastoja:

1. Novi popis → artikli preko tražilice (s cijenom i trgovinom) i ručno →
   „Kreni u kupnju” → u trgovini skeniranje i ispravak količine → „Spremi
   račun” → artikli na popisu su označeni kupljenima, popis je završen.
2. Popis s artiklima iz dviju trgovina: kupnja u prvoj, račun, pa kupnja u
   drugoj; svaki račun ide u svoju trgovinu, a popis se označava dio po dio.
3. Artikl nije nađen u trgovini: makne se iz košarice i ostaje nekupljen na
   popisu.
4. Aplikacija se zatvori usred kupnje: nakon otvaranja košarica je ista.
5. Zajednički popis: drugi ukućanin dodaje artikl; vidi se na popisu.
6. Greška pri bilo kojem koraku javlja se jasnom porukom i ništa se ne
   sprema napola.

## Faza 1: gubitak podataka i krivi iznosi (napravljeno)

- [x] Moje trgovine: unaprijed su odabrane samo spremljene poslovnice; × miče
  trgovinu i poslovnicu; odabir s popisa ili iz Kupnje vraća natrag i traži.
  Nova instalacija nema zadanih trgovina.
- [x] Košarica se pamti na uređaju (stavke, veza s popisom, iznos, trgovina).
- [x] Spremi račun: zaključan dok sprema, sprema točno poslanu košaricu, gumb
  kaže trgovinu; bez upisanog iznosa ne piše da se zbroj podudara.
- [x] Obriši račun, s potvrdom; obrisani račun miče i svoje cijene (za račune
  spremljene od ove verzije).
- [x] Jedna tražilica cijena; ploča cjenika i CSV uvoz maknuti; u Kupnji ista
  tražilica, samo za trgovinu kupnje.
- [x] Slike se smanjuju; slika barkoda nije slika artikla; prevelika slika ne
  ruši račun.
- [x] Iznosi „1.234,56”, minus i količina „1,5” čitaju se ispravno.
- [x] Dozvola za mobilni skener; Natrag zatvara kameru, prozor ili pitanje.
- [x] Aplikacija se otvara kad članstvo istekne (spremanje tada i dalje ne
  radi; rješava obnova članstva u fazi 4).
- [x] Isti barkod u dva retka ne blokira skeniranje ni račun.
- [x] Ista trgovina ne dodaje se dvaput.
- [x] Katalog ne kvari postojeći artikl.

Tok popisa i kupnje (iz praćenja slijedova):

- [x] „Kreni u kupnju” je jedan gumb; kad nije jasno, pita „U kojoj si
  trgovini?” (svaka tvoja trgovina posebno); bez tihe zamjene trgovine.
- [x] Skeniran artikl koji je već u košarici otvara tu stavku; ručno upisana
  stavka s popisa nudi se kao „Je li to s popisa?” bez blokiranja.
- [x] Cijena se uzima samo iz trgovine kupnje; težina s cijenom po kg.
- [x] Artikl maknut iz košarice ne vraća se pri ponovnom „Kreni u kupnju”.
- [x] Popis se osvježava sam (razmjena javlja promjenu, povratak u aplikaciju,
  svakih 15 s); što je ukućanin kupio ili maknuo izlazi iz košarice.
- [x] Isprazni košaricu; uklanjanje artikla s popisa u prozoru Uredi; greške
  pri dodavanju, kvačici i uklanjanju se javljaju; bez dvostrukog dodavanja.

## Faza 2: jednostavnost i greške koje se ne vide

- [ ] Obriši i Preimenuj uz naziv popisa; kad brisanje nije dopušteno, kratko
  objašnjenje umjesto skrivenog gumba.
- [x] × uz artikl na popisu prelazi u prozor Uredi („Ukloni s popisa”).
- [x] Dodaj, kvačica i uklanjanje javljaju grešku; dvostruki dodir ne dodaje
  dvaput.
- [x] Jedan stalni gumb „Kreni u kupnju”; gumb „Isprazni košaricu”.
- [x] Ekran ne skače na vrh nakon otvaranja popisa, Uredi ili ×.
- [ ] Kupnja na mobitelu: košarica i skeniranje na vrhu, ručni unos ispod.
- [ ] Stranica „Pregled potrošnje” se miče.
- [ ] Cijene: jedna jasna poruka kad nema podataka, izvor je otvoreni popis.
- [ ] Katalog: dodir na artikl otvara uređivanje (naziv, slika, Makni).
- [ ] Poruke: greška ostaje dok je korisnik ne zatvori, hrvatski s kvačicama,
  česte greške jezgre prevedene; svuda „ti”; „1 stavka”, „2 stavke”.
- [x] Tražilica bez interneta ne kaže da proizvoda nema.
- [ ] Na računalu bez prepoznavanja barkoda nema gumba „Skeniraj”.

## Faza 3: cjenici

- [ ] Najjeftinija ponuda ne ispada zbog granice od 100 pogodaka.
- [ ] „jabuke” nalazi „JABUKA”.
- [ ] Cjenik se drži do novog dana i preživi ponovno pokretanje.
- [ ] Spor internet: rok na zastoj, a ne na cijelo preuzimanje; rezultati
  stižu po trgovini.
- [ ] Spar uzima jučerašnji cjenik dok današnji ne izađe.
- [ ] Granica veličine raspakiranog cjenika iz arhive.
- [ ] Kratke poruke o greškama cjenika; promjena poslovnice ne zapinje.

## Faza 4: Obitelj i mreža (kad se vratimo mreži)

- [x] Što stigne razmjenom u pozadini, odmah se vidi na popisu.
- [ ] Obnova članstva prije isteka (bez nje uređaj nakon godinu dana ne može spremati).
- [ ] Uparivanje bez odabira popisa; dijeli se samo s popisa.
- [ ] „Ručna evidencija” uređaja se miče.
- [ ] Stranica Obitelj: jedan gumb „Razmijeni sada”, stanje uz uređaj, rečenica
  da razmjena radi na istoj Wi-Fi mreži; tehnički gumbi se miču.
- [ ] S tri i više uređaja razmjenjuju se svi aktivni članovi.
- [ ] „Kupljeno” se ne gubi kad netko istodobno promijeni količinu.
- [ ] Tuđi uređaj ne stoji kao „Moj uređaj”; prepreka za pridruživanje javlja se
  prije koda; uvoz datoteke pita prije nego krene.
- [ ] Android: Excel i paket dijele se kroz sustavni izbornik; „Ispis” se miče.

## Faza 5: izgradnja

- [ ] Izgradnja izdanja pokreće Rust testove.
- [ ] Verzija na jednom mjestu.
- [ ] Uži CSP; potpis Androida u zasebnom poslu, tuđe akcije zaključane.
