import type ExcelJS from "exceljs";
import type { SearchConfig } from "../config";
import { createBlockMatcher } from "../filter/blocks";

// Weekly look at what is actually bought: every matched position goes into a product group
// (block › category › power class) and brand/model names are pulled out of the descriptions.
// Two sheets for the weekly workbook: "Grupy produktów" and "Modele (kandydaci)".

export interface GroupItem {
  tenderId: string;
  description: string;
  quantity: number | null;
  unit: string | null;
  cpvCode: string;
  unitPrice: number | null;
  priceCurrency: string | null;
}

export interface GroupTender {
  id: string;
  title: string;
  procuringEntity: string;
  winner: string | null;
  items: GroupItem[];
}

const PIECES = new Set(["штука", "шт", "шт.", "pcs", "комплект", "набір", "одиниця", "set"]);

/** First power figure in the text, in kW (kVA × 0.8). kWh is kept apart: it is storage, not power. */
export function powerOf(text: string): { kw?: number; kwh?: number } {
  let t = text.replace(/(\d),(\d)/g, "$1.$2");
  const kwh = t.match(/(\d+(?:\.\d+)?)\s*(?:kwh|квт\s?[·*\-.]?\s?год)/i);
  // "16 кВт·год" must not count as 16 kW
  if (kwh) t = t.replace(kwh[0], " ");
  const kw = t.match(/(\d+(?:\.\d+)?)\s*(kw|квт|kva|ква)(?![a-zа-яіїєґ])/i);
  return {
    kwh: kwh ? Number(kwh[1]) : undefined,
    kw: kw ? Number(kw[1]) * (/va|ва/i.test(kw[2]) ? 0.8 : 1) : undefined,
  };
}

export function powerClass(text: string): string | null {
  const { kw, kwh } = powerOf(text);
  if (kwh !== undefined && kw === undefined) {
    if (kwh < 5) return "do 5 kWh";
    if (kwh < 15) return "5–15 kWh";
    if (kwh < 50) return "15–50 kWh";
    return "50+ kWh";
  }
  if (kw === undefined || kw <= 0) return null;
  if (kw < 5) return "do 5 kW";
  if (kw < 10) return "5–10 kW";
  if (kw < 30) return "10–30 kW";
  if (kw < 100) return "30–100 kW";
  return "100+ kW";
}

// Latin words that are units, standards or generic terms, not brands
const NOT_BRAND = new Set(
  (
    "led usb hdmi dvi vga ac dc ip ups ats avr mppt pwm lifepo lifepo4 li-ion lte gsm sim wifi wi-fi " +
    "cpv dk pvc pe pp abs kw kva kwh va v a ah mah mm cm m kg w hz rpm pcs set type model art ref " +
    "gb tb mb rj rj45 sfp poe lan wan ssd hdd ram cpu gpu pc tv uv eu ua ce iso din en iec rs " +
    "and or with for the of no nr n mini pro max plus lite standard gen kit rev or-equivalent analog"
  ).split(" "),
);
// words that may follow a brand as part of the model name
const MODEL_WORDS = new Set(["mini", "pro", "max", "plus", "lite", "standard", "gen", "kit", "ultra", "air", "x", "se"]);
const LATIN = /^[A-Za-zÀ-ž0-9][A-Za-zÀ-ž0-9&.\-/]*$/;
// a size, rating or dimension, not a model: 220V, 50Hz, 1.5mm2, x600, IP54, 4x6
const MEASURE = /^(?:x?\d+(?:[.,]\d+)?(?:x\d+(?:[.,]\d+)?)*(?:v|w|a|ah|hz|mm2?|mm|cm|m|kg|kw|kva|kwh|va|bar|l)?|ip\d{2}|x\d.*)$/i;

/**
 * Brand and model mentioned in a description, e.g. "Deye SUN-6K-SG06LP1-EU" → "Deye SUN-6K",
 * "DJI Mavic 3 Pro" → "DJI Mavic 3 Pro". Only Latin runs count: Ukrainian words around them are ignored.
 * The brand is the first Latin word that is not a unit or a standard; a model needs a token with a digit.
 */
export function modelOf(text: string): string | null {
  // runs of Latin tokens: any Cyrillic word, comma or bracket ends a run
  const runs: string[][] = [];
  let run: string[] = [];
  for (const raw of text.split(/(\s+|[,;()«»"“”])/)) {
    const token = raw.trim().replace(/[.:]+$/, "");
    if (!token) continue;
    if (LATIN.test(token)) run.push(token);
    else if (run.length) {
      runs.push(run);
      run = [];
    }
  }
  if (run.length) runs.push(run);

  for (const tokens of runs) {
    for (let i = 0; i < tokens.length; i++) {
      const word = tokens[i];
      const lower = word.toLowerCase();
      const letters = word.replace(/[^A-Za-zÀ-ž]/g, "");
      if (letters.length < 2 || NOT_BRAND.has(lower) || /^\d/.test(word) || MEASURE.test(word)) continue;
      const parts = [word];
      let numbered = /\d/.test(word) && !MEASURE.test(word);
      for (let j = i + 1; j < tokens.length && parts.length < 4; j++) {
        const next = tokens[j];
        if (MODEL_WORDS.has(next.toLowerCase())) parts.push(next);
        else if (/\d/.test(next) && !MEASURE.test(next.replace(/^(\d{1,4})$/, "n$1"))) {
          if (numbered) break;
          parts.push(next.split(/[-/]/).slice(0, 2).join("-"));
          numbered = true;
        } else if (!numbered && /^[A-Z][A-Za-z]{1,9}$/.test(next) && !NOT_BRAND.has(next.toLowerCase())) parts.push(next);
        else break;
      }
      // trailing words without a number after them ("Kit" is fine, a second plain word is not)
      if (!numbered && !parts.slice(1).some((p) => MODEL_WORDS.has(p.toLowerCase()))) continue;
      const brand = letters.length <= 4 ? word.toUpperCase() : word[0].toUpperCase() + word.slice(1);
      return [brand, ...parts.slice(1)].join(" ");
    }
  }
  return null;
}

const median = (values: number[]) => {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

const topOf = (values: (string | null)[], n = 1) => {
  const counts = new Map<string, number>();
  for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([v, c]) => `${v} (${c})`)
    .join("; ");
};

interface Placed {
  item: GroupItem;
  tender: GroupTender;
  group: string;
  model: string | null;
}

/** Positions that matched a block, each with its group and model. */
export function placeItems(config: SearchConfig, tenders: GroupTender[]): Placed[] {
  const match = createBlockMatcher(config);
  const placed: Placed[] = [];
  for (const tender of tenders) {
    const whole = match({
      title: tender.title,
      items: tender.items.map((i) => ({ description: i.description, classification: { id: i.cpvCode } })),
    });
    if (!whole.matched) continue;
    // unit 0 is the title, unit N is item N-1
    const hitItems = new Set(whole.hits.flatMap((h) => h.units.filter((u) => u > 0).map((u) => u - 1)));
    // a tender matched by its title alone: its only position (or the first) stands for it
    const chosen = hitItems.size > 0 ? [...hitItems] : tender.items.length > 0 ? [0] : [];
    for (const index of chosen) {
      const item = tender.items[index];
      if (!item) continue;
      // the position's own block and labels; the tender's when the position alone says too little
      const own = match({
        title: item.description,
        items: [{ description: item.description, classification: { id: item.cpvCode } }],
      });
      const block = own.blocks[0] ?? whole.blocks[0] ?? "Інше";
      const category = (own.blocks[0] ? own.categories : whole.categories)[0] ?? "inne";
      const power = /generator|bess|magazyn|fotowolt/i.test(block)
        ? powerClass(item.description) ?? powerClass(tender.title)
        : null;
      placed.push({
        item,
        tender,
        group: [block, category, power].filter(Boolean).join(" › "),
        model: modelOf(item.description),
      });
    }
  }
  return placed;
}

const HEAD_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F3864" } };
const MONEY = "#,##0.00";

function sheetWith(book: ExcelJS.Workbook, name: string, cols: { header: string; width: number; money?: boolean }[]) {
  const sheet = book.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.columns = cols.map((c) => ({ header: c.header, width: c.width }));
  const head = sheet.getRow(1);
  head.font = { bold: true, color: { argb: "FFFFFFFF" } };
  head.fill = HEAD_FILL;
  head.alignment = { vertical: "middle", wrapText: true };
  head.height = 30;
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  return {
    sheet,
    add(values: unknown[]) {
      const line = sheet.addRow(values);
      cols.forEach((c, i) => {
        if (c.money) line.getCell(i + 1).numFmt = MONEY;
      });
    },
  };
}

// prices are compared in UAH only; a position priced in another currency counts but has no price here
const uahPrices = (list: Placed[]) =>
  list
    .filter((p) => p.item.unitPrice !== null && (p.item.priceCurrency ?? "UAH") === "UAH")
    .map((p) => p.item.unitPrice as number);

const pieces = (list: Placed[]) => {
  const counted = list.filter((p) => p.item.quantity !== null && PIECES.has((p.item.unit ?? "").toLowerCase()));
  return counted.length === 0 ? null : counted.reduce((s, p) => s + (p.item.quantity as number), 0);
};

export function addProductSheets(book: ExcelJS.Workbook, config: SearchConfig, tenders: GroupTender[]) {
  const placed = placeItems(config, tenders);

  const byGroup = new Map<string, Placed[]>();
  for (const p of placed) byGroup.set(p.group, [...(byGroup.get(p.group) ?? []), p]);
  const groups = sheetWith(book, "Grupy produktów", [
    { header: "Grupa", width: 40 },
    { header: "Pozycji", width: 9 },
    { header: "Przetargów", width: 10 },
    { header: "Ilość (szt.)", width: 11 },
    { header: "Pozycji z ceną", width: 10 },
    { header: "Cena jedn. mediana", width: 14, money: true },
    { header: "Cena jedn. min", width: 13, money: true },
    { header: "Cena jedn. max", width: 13, money: true },
    { header: "Waluta", width: 7 },
    { header: "Zwycięzców", width: 10 },
    { header: "Najczęstszy zwycięzca", width: 34 },
    { header: "Najczęstszy zamawiający", width: 34 },
    { header: "Najczęstsze modele", width: 34 },
    { header: "Przykładowe pozycje", width: 70 },
  ]);
  const sorted = [...byGroup.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  for (const [group, list] of sorted) {
    const prices = uahPrices(list);
    const tendersIn = new Set(list.map((p) => p.tender.id));
    const winnersIn = new Set(list.map((p) => p.tender.winner).filter(Boolean));
    groups.add([
      group,
      list.length,
      tendersIn.size,
      pieces(list),
      prices.length,
      median(prices),
      prices.length ? Math.min(...prices) : null,
      prices.length ? Math.max(...prices) : null,
      prices.length ? "UAH" : "",
      winnersIn.size,
      topOf(list.map((p) => p.tender.winner)),
      topOf([...new Map(list.map((p) => [p.tender.id, p.tender.procuringEntity])).values()]),
      topOf(list.map((p) => p.model), 3),
      topOf(list.map((p) => p.item.description.trim().slice(0, 90)), 3),
    ]);
  }

  const byModel = new Map<string, Placed[]>();
  for (const p of placed) if (p.model) byModel.set(p.model, [...(byModel.get(p.model) ?? []), p]);
  const models = sheetWith(book, "Modele (kandydaci)", [
    { header: "Model", width: 30 },
    { header: "Grupa", width: 40 },
    { header: "Pozycji", width: 9 },
    { header: "Przetargów", width: 10 },
    { header: "Ilość (szt.)", width: 11 },
    { header: "Pozycji z ceną", width: 10 },
    { header: "Cena jedn. mediana", width: 14, money: true },
    { header: "Cena jedn. min", width: 13, money: true },
    { header: "Cena jedn. max", width: 13, money: true },
    { header: "Waluta", width: 7 },
    { header: "Zwycięzcy", width: 40 },
    { header: "Przykładowa pozycja", width: 70 },
  ]);
  const modelRows = [...byModel.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  for (const [model, list] of modelRows.slice(0, 200)) {
    const prices = uahPrices(list);
    models.add([
      model,
      topOf(list.map((p) => p.group)).replace(/ \(\d+\)$/, ""),
      list.length,
      new Set(list.map((p) => p.tender.id)).size,
      pieces(list),
      prices.length,
      median(prices),
      prices.length ? Math.min(...prices) : null,
      prices.length ? Math.max(...prices) : null,
      prices.length ? "UAH" : "",
      topOf(list.map((p) => p.tender.winner), 3),
      list[0].item.description.trim().slice(0, 140),
    ]);
  }
  return { positions: placed.length, groups: byGroup.size, models: byModel.size };
}
