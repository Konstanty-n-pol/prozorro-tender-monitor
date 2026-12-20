import ExcelJS from "exceljs";
import { config } from "../config";
import { convert, loadRates, type FxTable } from "./fx";
import {
  HEADERS,
  MONEY_HEADERS,
  PATTERNS,
  SHEETS,
  TRANSLATABLE,
  VALUES,
} from "./glossary";
import { translateTexts, type TranslateStats } from "./llm";

// The English copy of a finished workbook: texts in English, an EUR column next to
// every money column. Works on the file itself, so the report code stays untouched.

const MONEY = "#,##0.00";
const HAS_LETTER = /\p{L}/u;
const SUMMARY = "Podsumowanie";
const SUM_HEADERS = new Set(["Suma budżetów (UAH)", "Suma kwot (UAH)"]);

const fixed = (text: string): string | null => {
  if (VALUES[text] !== undefined) return VALUES[text];
  if (HEADERS[text] !== undefined) return HEADERS[text];
  for (const [pattern, replacement] of PATTERNS) {
    if (pattern.test(text)) return text.replace(pattern, replacement);
  }
  return null;
};

const asText = (value: ExcelJS.CellValue): string | null =>
  typeof value === "string" ? value : null;

export interface EnglishResult {
  buffer: Buffer;
  stats: TranslateStats;
  rateNote: string;
}

export const translationEnabled = () => config.translate?.enabled === true;

export async function toEnglish(source: Buffer): Promise<EnglishResult> {
  const target = (config.translate?.currency ?? "EUR").toUpperCase();
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(source as unknown as ExcelJS.Buffer);
  const fx: FxTable = await loadRates();
  const rate = fx.uahPer.get(target);
  const rateNote = rate
    ? `${target} at the NBU rate ${rate} UAH/${target}, ${fx.date} (bank.gov.ua)` +
      (fx.stale ? " — NBU not reachable, last stored rate" : "")
    : `${target}: no NBU rate available, ${target} columns left empty`;

  // 1. collect the free texts that need the model
  const wanted: string[] = [];
  for (const sheet of book.worksheets) {
    if (sheet.name === SUMMARY) {
      sheet.getColumn(1).eachCell((cell) => {
        const text = asText(cell.value);
        if (text && HAS_LETTER.test(text) && fixed(text) === null) wanted.push(text);
      });
      continue;
    }
    sheet.getRow(1).eachCell((head, col) => {
      if (!TRANSLATABLE.has(String(head.value))) return;
      sheet.getColumn(col).eachCell((cell, row) => {
        const text = asText(cell.value);
        if (row > 1 && text && HAS_LETTER.test(text) && fixed(text) === null) wanted.push(text);
      });
    });
  }
  const { map, stats } = await translateTexts(wanted);
  const english = (text: string) => fixed(text) ?? map.get(text.trim()) ?? text;

  for (const sheet of book.worksheets) {
    if (sheet.name === SUMMARY) {
      // 2a. summary: every text, and an EUR total next to each UAH total
      sheet.eachRow((row) => {
        let isHead = false;
        row.eachCell((cell, col) => {
          const text = asText(cell.value);
          if (text && SUM_HEADERS.has(text)) {
            isHead = true;
            const extra = row.getCell(6);
            extra.value = `Total (${target})`;
            extra.style = { ...cell.style };
          }
          if (text && HAS_LETTER.test(text)) cell.value = english(text);
          if (!isHead && typeof cell.value === "number" && cell.numFmt === MONEY && col < 6) {
            const extra = row.getCell(6);
            extra.value = convert(cell.value, "UAH", target, fx);
            extra.numFmt = MONEY;
          }
        });
      });
      sheet.getColumn(6).width = 20;
      sheet.spliceRows(3, 0, [rateNote]);
      sheet.getRow(3).font = { italic: true, color: { argb: "FF666666" } };
    } else {
      // 2b. tables: header row 1, one record per row
      const headers = new Map<number, string>();
      sheet.getRow(1).eachCell((cell, col) => headers.set(col, String(cell.value)));
      const currencyCol = [...headers].find(([, h]) => h === "Waluta")?.[0];
      const moneyCols = [...headers].filter(([, h]) => MONEY_HEADERS.has(h)).map(([c]) => c);

      // EUR values first, while the columns are still where they were
      const eur = new Map<number, ExcelJS.CellValue[]>();
      for (const col of moneyCols) {
        const values: ExcelJS.CellValue[] = [`${HEADERS[headers.get(col) ?? ""] ?? "Amount"} (${target})`];
        for (let r = 2; r <= sheet.rowCount; r++) {
          const amount = sheet.getRow(r).getCell(col).value;
          const currency = currencyCol ? asText(sheet.getRow(r).getCell(currencyCol).value) : "UAH";
          values.push(typeof amount === "number" ? convert(amount, currency, target, fx) : null);
        }
        eur.set(col, values);
      }

      sheet.eachRow((row, r) => {
        row.eachCell((cell, col) => {
          const text = asText(cell.value);
          if (!text || !HAS_LETTER.test(text)) return;
          if (r === 1) cell.value = HEADERS[text] ?? text;
          else if (TRANSLATABLE.has(headers.get(col) ?? "")) cell.value = english(text);
          else if (VALUES[text] !== undefined) cell.value = VALUES[text];
        });
      });

      // right to left, so earlier column numbers stay valid
      const headStyle = sheet.getRow(1).getCell(1).style;
      for (const col of [...moneyCols].sort((a, b) => b - a)) {
        sheet.spliceColumns(col + 1, 0, eur.get(col) ?? []);
        sheet.getColumn(col + 1).width = 16;
        sheet.getColumn(col + 1).eachCell((cell, r) => {
          if (r === 1) cell.style = { ...headStyle };
          else {
            cell.numFmt = MONEY;
            // keep the row's highlight (positions with a keyword hit)
            cell.fill = sheet.getRow(r).getCell(col).fill;
          }
        });
      }
      const columns = sheet.getRow(1).cellCount;
      // the rate note goes on top when there is no summary sheet to hold it
      if (!book.getWorksheet(SUMMARY)) {
        sheet.spliceRows(1, 0, [rateNote]);
        sheet.getRow(1).font = { italic: true, color: { argb: "FF666666" } };
        sheet.views = [{ state: "frozen", ySplit: 2 }];
        sheet.autoFilter = { from: { row: 2, column: 1 }, to: { row: 2, column: columns } };
      } else {
        sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns } };
      }
    }
    sheet.name = SHEETS[sheet.name] ?? sheet.name;
  }

  console.log(
    `translation: ${stats.unique} unique texts, ${stats.fromCache} from cache, ${stats.sent} sent to the model, ` +
      `${stats.failed} left untranslated, tokens in/out ${stats.inputTokens}/${stats.outputTokens}`,
  );
  return { buffer: Buffer.from(await book.xlsx.writeBuffer()), stats, rateNote };
}

/** The English attachment, or a note for the e-mail when it could not be made. */
export async function englishAttachment(
  source: Buffer,
  filename: string,
): Promise<{ attachment: { filename: string; content: Buffer } | null; note: string }> {
  if (!translationEnabled()) return { attachment: null, note: "" };
  try {
    const result = await toEnglish(source);
    const partial =
      result.stats.failed > 0 ? ` ${result.stats.failed} tekstów zostało bez tłumaczenia.` : "";
    return {
      attachment: { filename: filename.replace(/\.xlsx$/, "_EN.xlsx"), content: result.buffer },
      note: `Wersja angielska w załączniku (${result.rateNote}).${partial}`,
    };
  } catch (error) {
    console.error(`English version skipped: ${(error as Error).message}`);
    return {
      attachment: null,
      note: `Wersji angielskiej dziś nie ma: ${(error as Error).message.slice(0, 120)}.`,
    };
  }
}
