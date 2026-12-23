import ExcelJS from "exceljs";
import { writeFileSync } from "node:fs";
import { Op } from "sequelize";
import { config } from "./config";
import { AwardRow, initDb, ItemRow, sequelize, TenderRow } from "./db/models";
import { sendEmail } from "./email/send";
import { englishAttachment } from "./translate/workbook";
import { addProductSheets, type GroupTender } from "./report/groups";
import { createBlockMatcher } from "./filter/blocks";
import { tenderUrl } from "./prozorro/client";
import { isNoTender } from "./prozorro/sync";

// Excel summary agent: every tender stored in the last N days, as an .xlsx sent by e-mail.
//   npm run excel                       last 7 days, to EXCEL_TO (or EMAIL_TO)
//   npm run excel -- --days 30 --to a@gmail.com
//   npm run excel -- --dry --out x.xlsx writes the file, sends nothing
// In GitHub Actions the recipient and the period come from the INPUT_EMAIL / INPUT_DAYS env vars.

const arg = (name: string) => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
};
const dryRun = process.argv.includes("--dry");
const days = Number(arg("days") || process.env.INPUT_DAYS || 7);
if (!Number.isInteger(days) || days < 1 || days > 366) {
  throw new Error(
    `days must be a whole number from 1 to 366, got "${arg("days") ?? process.env.INPUT_DAYS}"`,
  );
}
const to = (
  arg("to") ||
  process.env.INPUT_EMAIL ||
  process.env.EXCEL_TO ||
  process.env.EMAIL_TO ||
  ""
).trim();
const EMAIL = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;
if (!dryRun && !to.split(",").every((address) => EMAIL.test(address.trim()))) {
  throw new Error(
    "give a valid recipient: --to, the workflow's email field, EXCEL_TO or EMAIL_TO",
  );
}

const now = new Date();
const since = new Date(now.getTime() - days * 86_400_000);
const matchTender = createBlockMatcher(config);
const buyerName = new Map((config.buyers ?? []).map((b) => [b.edrpou, b.name]));

await initDb();

const rows = await TenderRow.findAll({
  where: { firstSeenAt: { [Op.gte]: since } },
  order: [["firstSeenAt", "DESC"]],
});
const ids = rows.map((row) => row.id);
const items = ids.length
  ? await ItemRow.findAll({ where: { tenderId: ids }, order: [["id", "ASC"]] })
  : [];
const awards = ids.length
  ? await AwardRow.findAll({ where: { tenderId: ids }, order: [["id", "ASC"]] })
  : [];

const itemsOf = new Map<string, ItemRow[]>();
for (const item of items)
  itemsOf.set(item.tenderId, [...(itemsOf.get(item.tenderId) ?? []), item]);
const awardsOf = new Map<string, AwardRow[]>();
for (const award of awards)
  awardsOf.set(award.tenderId, [
    ...(awardsOf.get(award.tenderId) ?? []),
    award,
  ]);

const money = (value: string | null) => (value === null ? null : Number(value));

// Excel has no time zones: write the Kyiv wall-clock time, so 00:00 Kyiv shows as 00:00
const kyiv = (date: Date | null): Date | null => {
  if (!date) return null;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Kyiv",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  return new Date(
    Date.UTC(
      +parts.year,
      +parts.month - 1,
      +parts.day,
      +parts.hour,
      +parts.minute,
      +parts.second,
    ),
  );
};
const winnerOf = (id: string) =>
  (awardsOf.get(id) ?? []).find(
    (award) => award.status === "active" && award.supplierName,
  );

// one flat record per tender, shared by all sheets
const records = rows.map((row) => {
  const rowItems = itemsOf.get(row.id) ?? [];
  const match = matchTender({
    title: row.title,
    amount: money(row.budgetAmount),
    items: rowItems.map((item) => ({
      description: item.description,
      classification: { id: item.cpvCode },
    })),
  });
  const winner = winnerOf(row.id);
  return {
    row,
    blocks: match.blocks,
    block: match.blocks[0] ?? (row.watchedBuyer ? "—" : "Інше"),
    categories: match.categories.join(", "),
    cpv: [...new Set(rowItems.map((item) => item.cpvCode))].join(", "),
    positions: rowItems.length,
    firstItem: rowItems[0]?.description ?? "",
    winner: winner?.supplierName ?? (row.supplierHidden ? "🔒 приховано" : ""),
    winnerEdrpou: winner?.supplierEdrpou ?? "",
    winnerAmount: money(winner?.amount ?? null),
    open: row.tenderPeriodEnd ? row.tenderPeriodEnd > now : false,
  };
});
type Rec = (typeof records)[number];

const keywordRecs = records.filter((r) => !r.row.watchedBuyer);
const watchedRecs = records.filter((r) => r.row.watchedBuyer);

// ---------- workbook ----------
const book = new ExcelJS.Workbook();
book.creator = "Prozorro monitor";
book.created = now;

const HEAD_FILL: ExcelJS.Fill = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FF1F3864" },
};
const MONEY = "#,##0.00";
const DATE = "dd.mm.yyyy hh:mm";

interface Col {
  header: string;
  width: number;
  value: (r: Rec) => ExcelJS.CellValue;
  format?: string;
}

function tableSheet(name: string, recs: Rec[], cols: Col[]) {
  const sheet = book.addWorksheet(
    name.replace(/[[\]:*?/\\]/g, " ").slice(0, 31),
    {
      views: [{ state: "frozen", ySplit: 1 }],
    },
  );
  sheet.columns = cols.map((col) => ({ header: col.header, width: col.width }));
  for (const rec of recs) {
    const line = sheet.addRow(cols.map((col) => col.value(rec)));
    cols.forEach((col, index) => {
      if (col.format) line.getCell(index + 1).numFmt = col.format;
    });
  }
  const head = sheet.getRow(1);
  head.font = { bold: true, color: { argb: "FFFFFFFF" } };
  head.fill = HEAD_FILL;
  head.alignment = { vertical: "middle", wrapText: true };
  head.height = 30;
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: cols.length },
  };
  return sheet;
}

const link = (r: Rec): ExcelJS.CellValue => ({
  text: r.row.tenderNumber,
  hyperlink: tenderUrl(r.row.tenderNumber),
});

const common: Col[] = [
  { header: "Numer", width: 24, value: link },
  { header: "Tytuł", width: 60, value: (r) => r.row.title },
  { header: "Zamawiający", width: 40, value: (r) => r.row.procuringEntity },
  {
    header: "EDRPOU zamawiającego",
    width: 14,
    value: (r) => r.row.procuringEntityEdrpou,
  },
  { header: "Region", width: 18, value: (r) => r.row.procuringEntityRegion },
  {
    header: "Budżet",
    width: 16,
    value: (r) => money(r.row.budgetAmount),
    format: MONEY,
  },
  { header: "Waluta", width: 7, value: (r) => r.row.currency },
  {
    header: "Termin ofert",
    width: 16,
    value: (r) => kyiv(r.row.tenderPeriodEnd),
    format: DATE,
  },
  { header: "Status", width: 18, value: (r) => r.row.status },
  {
    header: "Rodzaj procedury",
    width: 18,
    value: (r) => r.row.procurementMethodType,
  },
  { header: "CPV", width: 22, value: (r) => r.cpv },
  { header: "Pozycji", width: 8, value: (r) => r.positions },
  { header: "Pierwsza pozycja", width: 45, value: (r) => r.firstItem },
  { header: "Zwycięzca", width: 35, value: (r) => r.winner },
  { header: "EDRPOU zwycięzcy", width: 14, value: (r) => r.winnerEdrpou },
  {
    header: "Kwota zwycięzcy",
    width: 16,
    value: (r) => r.winnerAmount,
    format: MONEY,
  },
  {
    header: "Pierwszy raz widziany",
    width: 16,
    value: (r) => kyiv(r.row.firstSeenAt),
    format: DATE,
  },
];

// ---------- summary sheet (first) ----------
const summary = book.addWorksheet("Podsumowanie");
summary.columns = [
  { width: 42 },
  { width: 14 },
  { width: 22 },
  { width: 18 },
  { width: 18 },
];
const fmtDay = (d: Date) =>
  d.toLocaleDateString("pl-PL", { timeZone: "Europe/Kyiv" });
summary.addRow([
  `Prozorro: podsumowanie ${fmtDay(since)} – ${fmtDay(now)} (${days} dni)`,
]).font = { bold: true, size: 14 };
summary.addRow([
  `Przetargi z bazy monitora, pierwszy raz widziane w tym okresie. Sumy tylko w UAH.`,
]).font = { italic: true, color: { argb: "FF666666" } };
summary.addRow([]);

function summaryTable(
  title: string,
  headers: string[],
  lines: (string | number | null)[][],
  moneyCols: number[],
) {
  summary.addRow([title]).font = { bold: true, size: 12 };
  const head = summary.addRow(headers);
  head.font = { bold: true, color: { argb: "FFFFFFFF" } };
  head.eachCell((cell) => (cell.fill = HEAD_FILL));
  for (const line of lines) {
    const added = summary.addRow(line);
    for (const col of moneyCols) added.getCell(col).numFmt = MONEY;
  }
  if (lines.length === 0)
    summary.addRow(["brak danych"]).font = { italic: true };
  summary.addRow([]);
}

const uah = (recs: Rec[]) =>
  recs.reduce(
    (sum, r) =>
      sum + (r.row.currency === "UAH" ? (money(r.row.budgetAmount) ?? 0) : 0),
    0,
  );

const blockNames = [...config.blocks.map((b) => b.name), "Інше"];
summaryTable(
  "Bloki słów kluczowych",
  [
    "Blok",
    "Przetargi",
    "Suma budżetów (UAH)",
    "Otwarte (termin w przyszłości)",
    "Bez przetargu",
  ],
  blockNames
    .map((name) => keywordRecs.filter((r) => r.block === name))
    .map(
      (recs, i) =>
        [
          blockNames[i],
          recs.length,
          uah(recs),
          recs.filter((r) => r.open).length,
          recs.filter((r) => isNoTender(r.row.procurementMethodType)).length,
        ] as (string | number)[],
    )
    .filter((line) => Number(line[1]) > 0),
  [3],
);

const watchedGroups = [
  ...new Set(watchedRecs.map((r) => r.row.watchedBuyer as string)),
];
summaryTable(
  "Obserwowani zamawiający",
  [
    "Zamawiający",
    "Przetargi",
    "Suma budżetów (UAH)",
    "Zgodne z blokami",
    "Dostawca ukryty",
  ],
  watchedGroups.map((edrpou) => {
    const recs = watchedRecs.filter((r) => r.row.watchedBuyer === edrpou);
    return [
      `${buyerName.get(edrpou) ?? "ЄДРПОУ"} (${edrpou})`,
      recs.length,
      uah(recs),
      recs.filter((r) => r.blocks.length > 0).length,
      recs.filter((r) => r.row.supplierHidden).length,
    ];
  }),
  [3],
);

function top<K>(
  recs: Rec[],
  key: (r: Rec) => K | null,
  label: (k: K, r: Rec) => string,
  value: (r: Rec) => number,
) {
  const acc = new Map<K, { label: string; count: number; sum: number }>();
  for (const r of recs) {
    const k = key(r);
    if (k === null || k === "") continue;
    const cur = acc.get(k) ?? { label: label(k, r), count: 0, sum: 0 };
    cur.count++;
    cur.sum += value(r);
    acc.set(k, cur);
  }
  return [...acc.values()]
    .sort((a, b) => b.sum - a.sum || b.count - a.count)
    .slice(0, 10);
}

summaryTable(
  "Top 10 zamawiających (wg sumy budżetów)",
  ["Zamawiający (EDRPOU)", "Przetargi", "Suma budżetów (UAH)"],
  top(
    records,
    (r) => r.row.procuringEntityEdrpou,
    (k, r) => `${r.row.procuringEntity} (${k})`,
    (r) => (r.row.currency === "UAH" ? (money(r.row.budgetAmount) ?? 0) : 0),
  ).map((t) => [t.label, t.count, t.sum]),
  [3],
);
summaryTable(
  "Top 10 zwycięzców (wg kwot)",
  ["Zwycięzca (EDRPOU)", "Wygrane", "Suma kwot (UAH)"],
  top(
    records.filter((r) => r.winnerEdrpou),
    (r) => r.winnerEdrpou,
    (k, r) => `${r.winner} (${k})`,
    (r) => r.winnerAmount ?? 0,
  ).map((t) => [t.label, t.count, t.sum]),
  [3],
);

// ---------- detail sheets ----------
tableSheet("Przetargi", keywordRecs, [
  { header: "Blok", width: 24, value: (r) => r.block },
  { header: "Kategorie", width: 18, value: (r) => r.categories },
  ...common,
  { header: "Słowa", width: 30, value: (r) => r.row.matchedWords.join(", ") },
]);

for (const edrpou of watchedGroups) {
  tableSheet(
    buyerName.get(edrpou) ?? `EDRPOU ${edrpou}`,
    watchedRecs.filter((r) => r.row.watchedBuyer === edrpou),
    [
      {
        header: "Zgodne z blokami",
        width: 22,
        value: (r) => r.blocks.join(", "),
      },
      ...common,
      {
        header: "Dostawca ukryty",
        width: 10,
        value: (r) =>
          r.row.supplierHidden === null
            ? ""
            : r.row.supplierHidden
              ? "tak"
              : "nie",
      },
      { header: "Ostatnia zmiana", width: 45, value: (r) => r.row.changeNote },
      {
        header: "Data zmiany",
        width: 16,
        value: (r) => kyiv(r.row.changedAt),
        format: DATE,
      },
    ],
  );
}

// every named winner: the raw material for a competitor list
const winners = book.addWorksheet("Zwycięzcy", {
  views: [{ state: "frozen", ySplit: 1 }],
});
winners.columns = [
  { header: "Numer", width: 24 },
  { header: "Tytuł", width: 55 },
  { header: "Zamawiający", width: 35 },
  { header: "Zwycięzca", width: 40 },
  { header: "EDRPOU zwycięzcy", width: 14 },
  { header: "Kwota", width: 16 },
  { header: "Waluta", width: 7 },
  { header: "Status", width: 12 },
  { header: "Data", width: 16 },
];
for (const r of records) {
  for (const award of awardsOf.get(r.row.id) ?? []) {
    if (!award.supplierName) continue;
    const line = winners.addRow([
      link(r),
      r.row.title,
      r.row.procuringEntity,
      award.supplierName,
      award.supplierEdrpou,
      money(award.amount),
      award.currency,
      award.status,
      kyiv(award.awardedAt),
    ]);
    line.getCell(6).numFmt = MONEY;
    line.getCell(9).numFmt = DATE;
  }
}
const wHead = winners.getRow(1);
wHead.font = { bold: true, color: { argb: "FFFFFFFF" } };
wHead.fill = HEAD_FILL;
winners.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: 9 } };

// product groups and model candidates: positions of keyword tenders new this week,
// plus those that got their winner this week (they carry the prices)
const groupRows = await TenderRow.findAll({
  where: {
    watchedBuyer: null,
    [Op.or]: [{ firstSeenAt: { [Op.gte]: since } }, { changedAt: { [Op.gte]: since } }],
  },
});
const groupIds = groupRows.map((row) => row.id);
const groupItems = groupIds.length
  ? await ItemRow.findAll({ where: { tenderId: groupIds }, order: [["id", "ASC"]] })
  : [];
const groupAwards = groupIds.length
  ? await AwardRow.findAll({ where: { tenderId: groupIds, status: "active" } })
  : [];
const groupWinner = new Map<string, string>();
for (const award of groupAwards) if (award.supplierName) groupWinner.set(award.tenderId, award.supplierName);
const groupTenders: GroupTender[] = groupRows.map((row) => ({
  id: row.id,
  title: row.title,
  procuringEntity: row.procuringEntity,
  winner: groupWinner.get(row.id) ?? (row.supplierHidden ? "🔒 приховано" : null),
  items: groupItems
    .filter((item) => item.tenderId === row.id)
    .map((item) => ({
      tenderId: item.tenderId,
      description: item.description,
      quantity: money(item.quantity),
      unit: item.unit,
      cpvCode: item.cpvCode,
      unitPrice: money(item.unitPrice ?? null),
      priceCurrency: item.unitPriceCurrency ?? null,
    })),
}));
const productStats = addProductSheets(book, config, groupTenders);
console.log(
  `product groups: ${productStats.groups} from ${productStats.positions} positions, model candidates: ${productStats.models}`,
);

const buffer = Buffer.from(await book.xlsx.writeBuffer());
const filename = `prozorro_${now.toISOString().slice(0, 10)}_${days}d.xlsx`;
console.log(
  `tenders: ${records.length} (keywords ${keywordRecs.length}, watched buyers ${watchedRecs.length}), file ${filename}, ${Math.round(buffer.length / 1024)} KB`,
);

// optional English copy with amounts in EUR (config.translate)
const en = await englishAttachment(buffer, filename);

if (dryRun) {
  const out = arg("out") ?? filename;
  writeFileSync(out, buffer);
  if (en.attachment) writeFileSync(out.replace(/\.xlsx$/, "_EN.xlsx"), en.attachment.content);
  console.log(`dry run: written to ${out}, nothing sent. ${en.note}`);
} else {
  const lines = [
    `<b>Prozorro: podsumowanie ${fmtDay(since)} – ${fmtDay(now)}</b>`,
    `Przetargi: ${records.length} (bloki słów: ${keywordRecs.length}, obserwowani zamawiający: ${watchedRecs.length}).`,
    `Szczegóły w załączniku: arkusze Podsumowanie, Przetargi, ${watchedGroups.map((e) => buyerName.get(e) ?? e).join(", ") || "—"}, Zwycięzcy, Grupy produktów, Modele (kandydaci).`,
    ...(en.note ? [en.note] : []),
  ];
  await sendEmail(
    `Prozorro: podsumowanie Excel ${fmtDay(now)} (${records.length} przetargów)`,
    lines.join("\n\n"),
    {
      to,
      attachments: [{ filename, content: buffer }, ...(en.attachment ? [en.attachment] : [])],
    },
  );
  // the address is not printed: the run log of a public repo is public
  console.log("e-mail with the Excel file sent");
}

await sequelize.close();
