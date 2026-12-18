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
import { emailConfigured, sendEmail, telegramHtmlToEmail } from "./email/send";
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
const rows = [...keywordRows, ...watchedRows];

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
    // the note only counts when the tender was already reported once
    changeNote: row.notifiedAt ? row.changeNote : null,
    blocks: match.blocks,
  };
});

const watchedIds = new Set(watchedRows.map((row) => row.id));
const keywordTenders = tenders.filter((tender) => !watchedIds.has(tender.id));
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

const messages = buildMessages(keywordTenders, config.blocks, watchedSections);
const subjectDate = now.toLocaleDateString("pl-PL", { timeZone: "Europe/Kyiv" });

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
  console.log(`dry run: ${messages.length} message(s), ${tenders.length} tender(s)`);
} else {
  // e-mail first, as one digest; if it fails nothing is marked and the next run retries
  if (useEmail) {
    await sendEmail(
      `Prozorro ${subjectDate}: ${keywordTenders.length} nowych przetargów` +
        (watchedRows.length > 0 ? `, ${watchedRows.length} DPA / kupujący` : ""),
      messages.map((message) => telegramHtmlToEmail(message.text)).join("<hr>"),
    );
    console.log(`e-mail sent: ${tenders.length} tender(s)`);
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
