// Fixed texts of our own workbooks: translated here, never sent to the model.

export const HEADERS: Record<string, string> = {
  Blok: "Block",
  Kategorie: "Categories",
  Numer: "Tender No.",
  "Numer przetargu": "Tender No.",
  Tytuł: "Title",
  "Tytuł przetargu": "Tender title",
  Zamawiający: "Buyer",
  "EDRPOU zamawiającego": "Buyer EDRPOU",
  Region: "Region",
  Budżet: "Budget",
  "Budżet przetargu": "Tender budget",
  Waluta: "Currency",
  "Termin ofert": "Bid deadline",
  Status: "Status",
  "Rodzaj procedury": "Procedure",
  CPV: "CPV",
  "CPV pozycji": "Item CPV",
  Pozycji: "Items",
  "Nr poz.": "Item #",
  Pozycja: "Item",
  "Pierwsza pozycja": "First item",
  Ilość: "Quantity",
  Jednostka: "Unit",
  "Trafienie w pozycji": "Keyword hit",
  Słowa: "Keywords",
  "Słowa kluczowe": "Keywords",
  Zwycięzca: "Winner",
  "EDRPOU zwycięzcy": "Winner EDRPOU",
  "Kwota zwycięzcy": "Winning amount",
  "Cena jedn.": "Unit price",
  "Źródło ceny": "Price source",
  Kwota: "Amount",
  Data: "Date",
  "Pierwszy raz widziany": "First seen",
  "Nowy / zmieniony": "New / changed",
  Zmiany: "Changes",
  "Zgodne z blokami": "Matching blocks",
  "Dostawca ukryty": "Supplier hidden",
  "Ostatnia zmiana": "Last change",
  "Data zmiany": "Change date",
  Przetargi: "Tenders",
  "Bez przetargu": "Without tender",
  Wygrane: "Wins",
  "Suma budżetów (UAH)": "Total budget (UAH)",
  "Suma kwot (UAH)": "Total amount (UAH)",
  "Otwarte (termin w przyszłości)": "Open (deadline ahead)",
  "Zamawiający (EDRPOU)": "Buyer (EDRPOU)",
  "Zwycięzca (EDRPOU)": "Winner (EDRPOU)",
};

export const SHEETS: Record<string, string> = {
  Podsumowanie: "Summary",
  Przetargi: "Tenders",
  "Bez przetargu": "Without tender",
  Rozstrzygnięte: "Awarded",
  Zwycięzcy: "Winners",
};

// plain cell values we write ourselves (statuses, yes/no, summary labels)
export const VALUES: Record<string, string> = {
  pytania: "enquiries",
  "przyjmowanie ofert": "accepting bids",
  prekwalifikacja: "pre-qualification",
  aukcja: "auction",
  kwalifikacja: "qualification",
  "wybrano zwycięzcę": "winner selected",
  aktywna: "active",
  zakończona: "complete",
  anulowana: "cancelled",
  nieudana: "unsuccessful",
  tak: "yes",
  nie: "no",
  nowy: "new",
  zmieniony: "changed",
  ukryty: "hidden",
  rozstrzygnięty: "awarded",
  umowa: "contract",
  wyliczona: "computed (amount ÷ quantity)",
  "🔒 приховано": "🔒 hidden",
  Інше: "Other",
  "brak danych": "no data",
  "Bloki słów kluczowych": "Keyword blocks",
  "Obserwowani zamawiający": "Watched buyers",
  "Top 10 zamawiających (wg sumy budżetów)": "Top 10 buyers (by total budget)",
  "Top 10 zwycięzców (wg kwot)": "Top 10 winners (by amount)",
  "Przetargi z bazy monitora, pierwszy raz widziane w tym okresie. Sumy tylko w UAH.":
    "Tenders from the monitor's database, first seen in this period. Totals in UAH only.",
  // common Prozorro units
  штука: "pcs",
  шт: "pcs",
  комплект: "set",
  одиниця: "unit",
  пара: "pair",
  набір: "kit",
  упаковка: "pack",
  послуга: "service",
  кілограм: "kg",
  кг: "kg",
  тонна: "t",
  літр: "l",
  метри: "m",
  метр: "m",
  "метр квадратний": "m²",
  "метри квадратні": "m²",
  "метр кубічний": "m³",
  рулон: "roll",
  ящик: "box",
  пачка: "pack",
  лот: "lot",
  робота: "work",
};

// texts with numbers inside, rewritten by pattern
export const PATTERNS: [RegExp, string][] = [
  [/^Prozorro: podsumowanie (.+) – (.+) \((\d+) dni\)$/, "Prozorro: summary $1 – $2 ($3 days)"],
];

// headers whose cells go to the model (free text in Ukrainian or Polish)
export const TRANSLATABLE = new Set([
  "Blok",
  "Kategorie",
  "Tytuł",
  "Tytuł przetargu",
  "Zamawiający",
  "Region",
  "Pozycja",
  "Pierwsza pozycja",
  "Jednostka",
  "Zwycięzca",
  "Zmiany",
  "Ostatnia zmiana",
  "Zgodne z blokami",
]);

// headers of money columns that get an EUR column next to them
export const MONEY_HEADERS = new Set([
  "Budżet",
  "Budżet przetargu",
  "Kwota",
  "Kwota zwycięzcy",
  "Cena jedn.",
]);

// for the model: fixed renderings, kept short to save input tokens
export const MODEL_GLOSSARY =
  "ТОВ=LLC; ПрАТ=PJSC; АТ=JSC; ДП=SE; ПП=PE; ФОП=sole proprietor; КП=MUE; " +
  "ЗСУ=Armed Forces of Ukraine; МОУ=MoD of Ukraine; БпЛА=UAV; ДК 021:2015=CPV; " +
  "військова частина=military unit; сільська рада=village council; міська рада=city council";
