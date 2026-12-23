import { Op } from "sequelize";
import { config } from "./config";
import { AwardRow, initDb, ItemRow, sequelize, TenderRow } from "./db/models";
import { allWeakWords, createBlockMatcher } from "./filter/blocks";
import {
  buildMessages,
  type ReportAward,
  type ReportItem,
  type ReportTender,
  type WatchedSection,
} from "./report/format";
import { sendMessage, telegramConfigured } from "./telegram/send";
import { emailConfigured, sendEmail } from "./email/send";
import { digestWorkbook, type DigestSheet } from "./report/xlsx";
import { englishAttachment } from "./translate/workbook";
import { isNoTender } from "./prozorro/sync";
import { writeFileSync } from "node:fs";
import { sleep } from "./utils/sleep";
import { getState, setState } from "./db/store";
import { getSettings } from "./db/settings";

// --dry prints the messages and changes nothing
const dryRun = process.argv.includes("--dry");
const now = new Date();

// --scheduled is for the cron: one report a day, not before 08:30 Kyiv time
const scheduled = process.argv.includes("--scheduled");
const REPORT_DATE_KEY = "last_report_date";
const kyivDate = now.toLocaleDateString("en-CA", { timeZone: "Europe/Kyiv" });
const kyivTime = now.toLocaleTimeString("en-GB", {
  timeZone: "Europe/Kyiv",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const matchTender = createBlockMatcher(config);
const weakWords = allWeakWords(config);
const useTelegram = telegramConfigured();
const useEmail = emailConfigured();
if (!dryRun && !useTelegram && !useEmail) {
  throw new Error("set TELEGRAM_* or SMTP_USER/SMTP_PASS/EMAIL_TO, nothing to send to");
}

await initDb();

// the digest can be switched off in the UI settings; --dry still works
if (!dryRun && !useEmail && !(await getSettings()).telegramEnabled) {
  console.log("telegram digest is off in settings, skipping");
  await sequelize.close();
  process.exit(0);
}

if (
  scheduled &&
  (kyivTime < "08:30" || (await getState(REPORT_DATE_KEY)) === kyivDate)
) {
  console.log(`skip: ${kyivDate} ${kyivTime}, too early or already sent today`);
  await sequelize.close();
  process.exit(0);
}

// keyword tenders that got a winner after they were stored (see collect.ts);
// read before the expired ones below get marked, so a winner that came first still shows
const awardedRows = await TenderRow.findAll({
  where: {
    watchedBuyer: null,
    changedAt: { [Op.ne]: null },
    [Op.or]: [
      { notifiedAt: null },
      { changedAt: { [Op.gt]: sequelize.col("notified_at") } },
    ],
  },
  order: [["changedAt", "ASC"]],
});

if (!dryRun) {
  // bidding is over, such tenders are of no use in the digest
  // watched buyers are left alone: their awards and changes still matter after the deadline
  await TenderRow.update(
    { notifiedAt: now },
    {
      where: {
        notifiedAt: null,
        watchedBuyer: null,
        tenderPeriodEnd: { [Op.lt]: now },
      },
    },
  );
}

const keywordRows = await TenderRow.findAll({
  where: {
    notifiedAt: null,
    watchedBuyer: null,
    [Op.or]: [
      { tenderPeriodEnd: null },
      { tenderPeriodEnd: { [Op.gte]: now } },
    ],
  },
  order: [["firstSeenAt", "ASC"]],
});

// watched buyers (DPA): new ones, and reported ones with an important change since
const watchedRows = await TenderRow.findAll({
  where: {
    watchedBuyer: { [Op.ne]: null },
    [Op.or]: [
      { notifiedAt: null },
      { changedAt: { [Op.gt]: sequelize.col("notified_at") } },
    ],
  },
  order: [["firstSeenAt", "ASC"]],
});
const keywordIds = new Set(keywordRows.map((row) => row.id));
const awardedOnly = awardedRows.filter((row) => !keywordIds.has(row.id));
const rows = [...keywordRows, ...watchedRows, ...awardedOnly];

const ids = rows.map((row) => row.id);

// stored order matters: item indexes must match the ones the matcher sees
const items =
  ids.length === 0
    ? []
    : await ItemRow.findAll({
        where: { tenderId: ids },
        order: [["id", "ASC"]],
      });

// only no-tender procedures have winners at this point, the rest simply get an empty list
const awards =
  ids.length === 0
    ? []
    : await AwardRow.findAll({
        where: { tenderId: ids },
        order: [["id", "ASC"]],
      });

const itemsByTender = new Map<string, ReportItem[]>();
for (const item of items) {
  const list = itemsByTender.get(item.tenderId) ?? [];
  list.push({
    description: item.description,
    quantity: item.quantity,
    unit: item.unit,
    cpvCode: item.cpvCode,
    unitPrice: item.unitPrice,
    unitPriceSource: item.unitPriceSource,
  });
  itemsByTender.set(item.tenderId, list);
}

const awardsByTender = new Map<string, ReportAward[]>();
for (const award of awards) {
  const list = awardsByTender.get(award.tenderId) ?? [];
  list.push({
    supplierName: award.supplierName,
    supplierEdrpou: award.supplierEdrpou,
    amount: award.amount,
    currency: award.currency,
    status: award.status,
  });
  awardsByTender.set(award.tenderId, list);
}

const awardedIds = new Set(awardedOnly.map((row) => row.id));
const tenders: ReportTender[] = rows.map((row) => {
  const rowItems = itemsByTender.get(row.id) ?? [];

  // positions are not stored, so the hits are recomputed from the saved texts
  const match = matchTender({
    amount: row.budgetAmount === null ? null : Number(row.budgetAmount),
    title: row.title,
    items: rowItems.map((item) => ({
      description: item.description,
      classification: { id: item.cpvCode },
    })),
  });
  const hits = match.hits;

  return {
    id: row.id,
    tenderNumber: row.tenderNumber,
    title: row.title,
    procuringEntity: row.procuringEntity,
    budgetAmount: row.budgetAmount,
    currency: row.currency,
    tenderPeriodEnd: row.tenderPeriodEnd,
    publishedAt: row.publishedAt,
    procurementMethodType: row.procurementMethodType,
    matchedWords: row.matchedWords,
    // unit 0 is the title, unit N is item N-1
    titleWords: hits
      .filter((hit) => hit.units.includes(0))
      .map((hit) => hit.word),
    matchedItems: [
      ...new Set(
        hits.flatMap((hit) =>
          hit.units.filter((unit) => unit > 0).map((unit) => unit - 1),
        ),
      ),
    ],
    weak:
      row.matchedWords.length > 0 &&
      row.matchedWords.every((word) => weakWords.has(word)),
    items: rowItems,
    awards: awardsByTender.get(row.id) ?? [],
    block: match.blocks[0],
    categories: match.categories,
    status: row.status,
    supplierHidden: row.supplierHidden,
    // the note only counts when the tender was already reported once, or when it is the winner news itself
    changeNote: row.notifiedAt || awardedIds.has(row.id) ? row.changeNote : null,
    blocks: match.blocks,
  };
});

const watchedIds = new Set(watchedRows.map((row) => row.id));
const keywordTenders = tenders.filter(
  (tender) => !watchedIds.has(tender.id) && !awardedIds.has(tender.id),
);
const awardedTenders = tenders.filter((tender) => awardedIds.has(tender.id));
const buyerOfRow = new Map(watchedRows.map((row) => [row.id, row.watchedBuyer]));
const watchedSections: WatchedSection[] = (config.buyers ?? []).map((buyer) => ({
  name: buyer.name,
  tenders: tenders.filter((tender) => buyerOfRow.get(tender.id) === buyer.edrpou),
}));
// a buyer removed from the config: its rows still go out once, under its EDRPOU
for (const edrpou of new Set(buyerOfRow.values())) {
  if (edrpou && !(config.buyers ?? []).some((buyer) => buyer.edrpou === edrpou)) {
    watchedSections.push({
      name: `ЄДРПОУ ${edrpou}`,
      tenders: tenders.filter((tender) => buyerOfRow.get(tender.id) === edrpou),
    });
  }
}

// awarded keyword tenders go out as their own section, with the winner and the amount
const sections: WatchedSection[] = [
  ...watchedSections,
  ...(awardedTenders.length > 0 ? [{ name: "Визначено переможця", tenders: awardedTenders }] : []),
];
const messages = buildMessages(keywordTenders, config.blocks, sections);
const subjectDate = now.toLocaleDateString("pl-PL", { timeZone: "Europe/Kyiv" });

// the e-mail carries the digest as an Excel file, one row per position
const sheets: DigestSheet[] = [
  ...watchedSections.map((section) => ({ name: section.name, tenders: section.tenders, watched: true })),
  { name: "Rozstrzygnięte", tenders: awardedTenders, watched: true, changedLabel: "rozstrzygnięty" },
  {
    name: "Przetargi",
    tenders: keywordTenders.filter((t) => !isNoTender(t.procurementMethodType)),
  },
  {
    name: "Bez przetargu",
    tenders: keywordTenders.filter((t) => isNoTender(t.procurementMethodType)),
  },
];
const xlsxName = `prozorro_${now.toLocaleDateString("en-CA", { timeZone: "Europe/Kyiv" })}.xlsx`;
const positions = (list: ReportTender[]) =>
  list.reduce((sum, t) => sum + Math.max(1, t.items.length), 0);

function emailBody(): string {
  const perBlock = [...config.blocks.map((b) => b.name), "Інше"]
    .map((name) => [name, keywordTenders.filter((t) => (t.block ?? "Інше") === name).length] as const)
    .filter(([, count]) => count > 0)
    .map(([name, count]) => `${name}: ${count}`);
  const perBuyer = watchedSections
    .filter((section) => section.tenders.length > 0)
    .map((section) => {
      const changed = section.tenders.filter((t) => t.changeNote).length;
      return `${section.name}: ${section.tenders.length - changed} nowych, ${changed} zmienionych`;
    });
  const awardedLine =
    awardedTenders.length > 0 ? [`Rozstrzygnięte (wcześniej zgłoszone przetargi ze zwycięzcą): ${awardedTenders.length}`] : [];
  return [
    `<b>Prozorro ${subjectDate}</b>`,
    `Nowe przetargi: ${keywordTenders.length}, pozycji w pliku: ${positions(keywordTenders) + positions(watchedSections.flatMap((s) => s.tenders)) + positions(awardedTenders)}.`,
    [...awardedLine, ...perBuyer, ...perBlock].join("\n"),
    `Pełna lista w załączniku ${xlsxName}: każda pozycja w osobnym wierszu, pozycje z trafieniem słowa kluczowego zaznaczone na żółto, numer przetargu to link do Prozorro.`,
  ].join("\n\n");
}

if (messages.length === 0) {
  console.log("no new tenders");
  // a short "nothing today" also tells that the whole chain is alive
  const empty = "Нових тендерів за ключовими словами немає.";
  if (!dryRun) {
    if (useEmail) await sendEmail(`Prozorro ${subjectDate}: brak nowych przetargów`, empty);
    if (useTelegram) await sendMessage(empty);
  }
} else if (dryRun) {
  for (const message of messages) console.log(`${message.text}\n${"=".repeat(30)}`);
  // --xlsx file.xlsx: also write the Excel the e-mail would carry
  const xlsxIndex = process.argv.indexOf("--xlsx");
  if (xlsxIndex >= 0) {
    const out = process.argv[xlsxIndex + 1] ?? xlsxName;
    const xlsx = await digestWorkbook(sheets);
    writeFileSync(out, xlsx);
    const en = await englishAttachment(xlsx, out);
    if (en.attachment) writeFileSync(en.attachment.filename, en.attachment.content);
    console.log(emailBody() + (en.note ? `\n\n${en.note}` : ""));
  }
  console.log(`dry run: ${messages.length} message(s), ${tenders.length} tender(s)`);
} else {
  // e-mail first, as one Excel digest; if it fails nothing is marked and the next run retries
  if (useEmail) {
    const xlsx = await digestWorkbook(sheets);
    // optional English copy with EUR; a failure only adds a line to the e-mail
    const en = await englishAttachment(xlsx, xlsxName);
    await sendEmail(
      `Prozorro ${subjectDate}: ${keywordTenders.length} nowych przetargów` +
        (awardedTenders.length > 0 ? `, ${awardedTenders.length} rozstrzygniętych` : "") +
        (watchedRows.length > 0 ? `, ${watchedRows.length} DPA / kupujący` : ""),
      emailBody() + (en.note ? `\n\n${en.note}` : ""),
      {
        attachments: [
          { filename: xlsxName, content: xlsx },
          ...(en.attachment ? [en.attachment] : []),
        ],
      },
    );
    console.log(`e-mail sent: ${tenders.length} tender(s), Excel attached`);
  }
  for (const message of messages) {
    if (useTelegram) {
      await sendMessage(message.text);
      await sleep(1100); // Telegram allows about one message per second to a chat
    }
    // mark right away: if a later message fails, these won't be sent twice
    await TenderRow.update(
      { notifiedAt: new Date() },
      { where: { id: message.ids } },
    );
  }
  console.log(`sent: ${messages.length} message(s), ${tenders.length} tender(s)`);
}

if (scheduled && !dryRun) await setState(REPORT_DATE_KEY, kyivDate);

await sequelize.close();
