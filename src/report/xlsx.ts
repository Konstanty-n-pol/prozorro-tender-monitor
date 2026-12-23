import ExcelJS from "exceljs";
import { tenderUrl } from "../prozorro/client";
import { kyivWallClock } from "../utils/kyiv";
import type { ReportTender } from "./format";

// the daily digest as a spreadsheet: one row per position, so every item is visible

const HEAD_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F3864" } };
const HIT_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFF2CC" } };
const MONEY = "#,##0.00";
const DATE = "dd.mm.yyyy hh:mm";

const STATUS_PL: Record<string, string> = {
  "active.enquiries": "pytania",
  "active.tendering": "przyjmowanie ofert",
  "active.pre-qualification": "prekwalifikacja",
  "active.auction": "aukcja",
  "active.qualification": "kwalifikacja",
  "active.awarded": "wybrano zwycięzcę",
  active: "aktywna",
  complete: "zakończona",
  cancelled: "anulowana",
  unsuccessful: "nieudana",
};

interface Col {
  header: string;
  width: number;
  format?: string;
}

export interface DigestSheet {
  name: string;
  tenders: ReportTender[];
  // watched buyers and awarded keyword tenders get change and block columns
  watched?: boolean;
  // label in the first column of a changes sheet when the row carries a note
  changedLabel?: string;
}

const winner = (tender: ReportTender) => {
  if (tender.supplierHidden) return "ukryty";
  const main = tender.awards.find((award) => award.status === "active");
  return main?.supplierName ?? "";
};

const winningAmount = (tender: ReportTender) => {
  const main = tender.awards.find((award) => award.status === "active" && award.amount !== null);
  return main?.amount ? Number(main.amount) : null;
};

export async function digestWorkbook(sheets: DigestSheet[]): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  book.creator = "Prozorro monitor";
  book.created = new Date();

  for (const { name, tenders, watched, changedLabel } of sheets) {
    if (tenders.length === 0) continue;
    const cols: Col[] = [
      ...(watched
        ? [
            { header: "Nowy / zmieniony", width: 11 },
            { header: "Zmiany", width: 40 },
            { header: "Zgodne z blokami", width: 20 },
          ]
        : [
            { header: "Blok", width: 22 },
            { header: "Kategorie", width: 18 },
          ]),
      { header: "Numer przetargu", width: 24 },
      { header: "Tytuł przetargu", width: 50 },
      { header: "Zamawiający", width: 36 },
      { header: "Budżet przetargu", width: 16, format: MONEY },
      { header: "Waluta", width: 7 },
      { header: "Termin ofert", width: 16, format: DATE },
      { header: "Status", width: 18 },
      { header: "Rodzaj procedury", width: 16 },
      { header: "Nr poz.", width: 6 },
      { header: "Pozycja", width: 60 },
      { header: "Ilość", width: 10 },
      { header: "Jednostka", width: 11 },
      { header: "CPV pozycji", width: 13 },
      { header: "Trafienie w pozycji", width: 10 },
      { header: "Słowa kluczowe", width: 30 },
      { header: "Zwycięzca", width: 30 },
      { header: "Kwota zwycięzcy", width: 16, format: MONEY },
      { header: "Cena jedn.", width: 14, format: MONEY },
      { header: "Źródło ceny", width: 11 },
    ];

    const sheet = book.addWorksheet(name.replace(/[[\]:*?/\\]/g, " ").slice(0, 31), {
      views: [{ state: "frozen", ySplit: 1, xSplit: watched ? 0 : 0 }],
    });
    sheet.columns = cols.map((col) => ({ header: col.header, width: col.width }));

    for (const tender of tenders) {
      const hits = new Set(tender.matchedItems);
      // a tender without positions still gets one row
      const positions = tender.items.length > 0 ? tender.items : [null];
      positions.forEach((item, index) => {
        const lead = watched
          ? [
              tender.changeNote ? (changedLabel ?? "zmieniony") : "nowy",
              tender.changeNote ?? "",
              (tender.blocks ?? []).join(", "),
            ]
          : [tender.block ?? "Інше", (tender.categories ?? []).join(", ")];
        const status = tender.status
          ? `${STATUS_PL[tender.status] ?? tender.status}`
          : "";
        const line = sheet.addRow([
          ...lead,
          { text: tender.tenderNumber, hyperlink: tenderUrl(tender.tenderNumber) },
          tender.title.trim(),
          tender.procuringEntity,
          tender.budgetAmount === null ? null : Number(tender.budgetAmount),
          tender.currency,
          kyivWallClock(tender.tenderPeriodEnd),
          status,
          tender.procurementMethodType,
          item ? index + 1 : null,
          item?.description.trim() ?? "",
          item?.quantity === null || item?.quantity === undefined ? null : Number(item.quantity),
          item?.unit ?? "",
          item?.cpvCode ?? "",
          item && hits.has(index) ? "tak" : "",
          tender.matchedWords.join(", "),
          winner(tender),
          winningAmount(tender),
          item?.unitPrice ? Number(item.unitPrice) : null,
          item?.unitPriceSource ?? "",
        ]);
        cols.forEach((col, i) => {
          if (col.format) line.getCell(i + 1).numFmt = col.format;
        });
        // positions where a keyword fired are highlighted, like 🎯 in Telegram
        if (item && hits.has(index)) line.eachCell((cell) => (cell.fill = HIT_FILL));
      });
    }

    const head = sheet.getRow(1);
    head.font = { bold: true, color: { argb: "FFFFFFFF" } };
    head.fill = HEAD_FILL;
    head.alignment = { vertical: "middle", wrapText: true };
    head.height = 30;
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  }

  return Buffer.from(await book.xlsx.writeBuffer());
}
