# Backend asks — 2026-11-29 — toner ⇄ drum in search, and five Brother toners with no drum

From FE. NOT SENT yet. Two asks. The FE change in §1 is a stop-gap and works today; it can be deleted when you
ship §1.

---

## §1 `/api/search/smart` does not pair toners and drums. The `/shop?code=` listing does.

**Measured 2026-11-29 (GET only).**

| Request | Rows |
|---|---|
| `/api/search/smart?q=TN1070` | 2 toners (GTN1070BK, CTN1070BK) |
| `/api/search/smart?q=DR1070` | 2 drums (GDR1070BK, CDR1070BK) |
| `/api/shop?brand=brother&category=toner&code=TN1070` | 2 toners + 2 drums |

The code pages are correct. `npm run probe:toner-drum-pairing` checked every brand's toner and drum tiles
(701 GETs): 293 tiles show every partner product that shares a printer, and 0 are missing. The owner searched
`tn258` and `dr258` on www and expected the same pairing as the code pages.

**FE stop-gap (ERR-405).** When a search names one toner or drum series code (a toner/drum result row carries it in
`series_codes`), the search page also requests `/api/shop?brand=&category=&code=` and appends the partner-type
rows. This is one more GET per code search.

**Ask.** For a query that is exactly one toner/drum series code, please put the partner rows in the `/smart`
response, ranked after the typed type. That is the same rule `?code=` already uses. We then delete the extra GET.

**Note.** For 16 of the 70 Brother tiles (TN2025, TN2415, TN2530, TN3605, DR3215, …), `/smart` returns
`exact_product`, so the search box goes straight to one PDP and the shopper never sees the drums. Is that the
intended behaviour when the code has 5 toners (compatible + genuine) and 2 drums?

## §2 Five Brother toner codes have no drum in the catalogue

`probe:toner-drum-pairing` reports NO-PARTNER-IN-CATALOGUE: no drum_unit row shares a printer with these toners.

| Toner code | Printers | Toners |
|---|---|---|
| TN200 | 9 | 1 |
| TN240 | 9 | 7 |
| TN258 | 8 (HL-L3280CDW, MFC-L8390CDW, DCP-L3520CDW, …) | 19 |
| TN259 | 2 | 12 |
| TN645 | 4 | 18 |

TN258 is the DR-258CL gap first reported on 2026-10-26 (STATUS.md row 2): Brother specifies DR258CL for all
TN-258 printers. Those printers link only to toners and the GWT229CL waste box. Are the drums for these five
codes in the supplier feed? If they are, please import them and link them to the printers. If not, we will add
them by hand.
