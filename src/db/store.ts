import { publicationDate, type Tender } from "../prozorro/client";
import {
  AwardRow,
  ItemRow,
  SeenRow,
  sequelize,
  SyncState,
  TenderRow,
} from "./models";

const OFFSET_KEY = "feed_offset";

/** Offset to continue the feed from, null on the very first run. */
export async function getOffset(): Promise<string | null> {
  const row = await SyncState.findByPk(OFFSET_KEY);
  return row?.value ?? null;
}

export async function saveOffset(offset: string): Promise<void> {
  await SyncState.upsert({ key: OFFSET_KEY, value: offset });
}

/** Which of these API ids were already processed. */
export async function findSeenIds(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await SeenRow.findAll({
    where: { id: ids },
    attributes: ["id"],
  });
  return new Set(rows.map((row) => row.id));
}

export interface TenderEntry {
  tender: Tender;
  words: string[];
  cpv: string[];
  matched: boolean;
  // set when the tender is kept because its buyer is in config.buyers
  watchedBuyer?: string | null;
}

/**
 * Defence buyers often publish the winner without a name.
 * true: there is an active award or contract but no supplier name anywhere,
 * false: a name is published, null: no winner yet.
 */
export function supplierHidden(tender: Tender): boolean | null {
  const winners = [
    ...(tender.awards ?? []).filter((award) => award.status === "active"),
    ...(tender.contracts ?? []).filter((contract) =>
      ["active", "pending", "terminated"].includes(contract.status),
    ),
  ];
  if (winners.length === 0) return null;
  const named = winners.some((winner) =>
    (winner.suppliers ?? []).some((supplier) => supplier.name?.trim()),
  );
  return !named;
}

const winnerName = (tender: Tender): string | null =>
  (tender.awards ?? [])
    .filter((award) => award.status === "active")
    .flatMap((award) => award.suppliers ?? [])
    .map((supplier) => supplier.name?.trim() ?? "")
    .find((name) => name) ?? null;

const tenderValues = (tender: Tender) => ({
  title: tender.title.trim(),
  procuringEntity: tender.procuringEntity.name.trim(),
  procuringEntityEdrpou: tender.procuringEntity.identifier?.id ?? null,
  procuringEntityRegion: tender.procuringEntity.address?.region ?? null,
  procurementMethodType: tender.procurementMethodType,
  // some procedures have a value object without an amount
  budgetAmount:
    typeof tender.value?.amount === "number" ? String(tender.value.amount) : null,
  currency: tender.value?.currency ?? null,
  budgetVatIncluded: tender.value?.valueAddedTaxIncluded ?? null,
  enquiryEnd: tender.enquiryPeriod?.endDate
    ? new Date(tender.enquiryPeriod.endDate)
    : null,
  tenderPeriodEnd: tender.tenderPeriod?.endDate
    ? new Date(tender.tenderPeriod.endDate)
    : null,
  publishedAt: publicationDate(tender),
  status: tender.status,
  dateModified: new Date(tender.dateModified),
  supplierHidden: supplierHidden(tender),
});

const awardRows = (tender: Tender) =>
  (tender.awards ?? []).flatMap((award) =>
    (award.suppliers ?? []).map((supplier) => ({
      tenderId: tender.id,
      supplierName: supplier.name?.trim() ?? "",
      supplierEdrpou: supplier.identifier?.id ?? null,
      amount:
        typeof award.value?.amount === "number" ? String(award.value.amount) : null,
      currency: award.value?.currency ?? null,
      status: award.status,
      awardedAt: award.date ? new Date(award.date) : null,
    })),
  );

const itemRows = (tender: Tender) =>
  (tender.items ?? []).map((item) => ({
    tenderId: tender.id,
    description: item.description.trim(),
    quantity: typeof item.quantity === "number" ? String(item.quantity) : null,
    unit: item.unit?.name ?? null,
    cpvCode: item.classification.id,
  }));

export interface WatchedState {
  dateModified: Date;
}

/** Stored watched tenders among these ids, to decide which ones changed in the feed. */
export async function findStoredTenders(
  ids: string[],
): Promise<Map<string, WatchedState>> {
  if (ids.length === 0) return new Map();
  const rows = await TenderRow.findAll({
    where: { id: ids },
    attributes: ["id", "dateModified"],
  });
  return new Map(rows.map((row) => [row.id, { dateModified: row.dateModified }]));
}

const money = (amount: string | null) =>
  amount === null ? "—" : Number(amount).toLocaleString("uk-UA");
const day = (date: Date | null) =>
  date ? date.toISOString().slice(0, 10) : "—";

/**
 * Refreshes stored watched tenders after they changed in the feed.
 * Only status, budget, deadline and the winner count as a change worth a report line;
 * every other edit (a new bid, a document) just updates the row quietly.
 */
export async function updateWatchedTenders(
  entries: TenderEntry[],
): Promise<number> {
  let changed = 0;
  for (const entry of entries) {
    const { tender } = entry;
    await sequelize.transaction(async (transaction) => {
      const row = await TenderRow.findByPk(tender.id, { transaction });
      if (!row) return;
      const before = await AwardRow.findAll({
        where: { tenderId: tender.id, status: "active" },
        transaction,
      });
      const values = tenderValues(tender);
      const notes: string[] = [];
      if (row.status !== values.status) {
        notes.push(`статус: ${row.status} → ${values.status}`);
      }
      if ((row.budgetAmount === null ? null : Number(row.budgetAmount)) !==
        (values.budgetAmount === null ? null : Number(values.budgetAmount))) {
        notes.push(`бюджет: ${money(row.budgetAmount)} → ${money(values.budgetAmount)}`);
      }
      if (day(row.tenderPeriodEnd) !== day(values.tenderPeriodEnd)) {
        notes.push(`подача до: ${day(row.tenderPeriodEnd)} → ${day(values.tenderPeriodEnd)}`);
      }
      const oldWinner = before.map((award) => award.supplierName).find((n) => n) ?? null;
      const newWinner = winnerName(tender);
      if (oldWinner !== newWinner && newWinner) {
        notes.push(`переможець: ${newWinner}`);
      } else if (values.supplierHidden && row.supplierHidden !== true) {
        notes.push("переможця визначено, постачальник прихований");
      }

      await row.update(
        {
          ...values,
          matchedWords: entry.words,
          matchedCpv: entry.cpv,
          watchedBuyer: entry.watchedBuyer ?? row.watchedBuyer,
          ...(notes.length > 0
            ? { changedAt: new Date(), changeNote: notes.join("; ") }
            : {}),
        },
        { transaction },
      );
      // items and awards are small, replacing them keeps the code simple
      await ItemRow.destroy({ where: { tenderId: tender.id }, transaction });
      await ItemRow.bulkCreate(itemRows(tender), { transaction });
      await AwardRow.destroy({ where: { tenderId: tender.id }, transaction });
      await AwardRow.bulkCreate(awardRows(tender), { transaction });
      if (notes.length > 0) changed++;
    });
  }
  return changed;
}

/**
 * Remembers every tender as seen, but stores full data (with items) only for matched ones.
 * The caller must pass tenders that are not seen yet. Returns how many were stored in full.
 */
export async function saveTenders(entries: TenderEntry[]): Promise<number> {
  if (entries.length === 0) return 0;

  const matched = entries.filter((entry) => entry.matched);

  // seen marks, tenders and items go in together or not at all
  await sequelize.transaction(async (transaction) => {
    await SeenRow.bulkCreate(
      entries.map(({ tender }) => ({ id: tender.id })),
      { ignoreDuplicates: true, transaction },
    );
    if (matched.length === 0) return;

    await TenderRow.bulkCreate(
      matched.map(({ tender, words, cpv, watchedBuyer }) => ({
        id: tender.id,
        tenderNumber: tender.tenderID,
        ...tenderValues(tender),
        matchedWords: words,
        matchedCpv: cpv,
        watchedBuyer: watchedBuyer ?? null,
      })),
      { transaction },
    );

    await AwardRow.bulkCreate(
      matched.flatMap(({ tender }) => awardRows(tender)),
      { transaction },
    );

    await ItemRow.bulkCreate(
      matched.flatMap(({ tender }) => itemRows(tender)),
      { transaction },
    );
  });

  return matched.length;
}

/** Forgets old seen marks of tenders we didn't keep, so the table stays small. */
export async function purgeOldSeen(days = 14): Promise<number> {
  const [, meta] = await sequelize.query(
    `DELETE FROM seen_tenders
    WHERE seen_at < now() - make_interval(days => :days)
    AND id NOT IN (SELECT id FROM tenders)`,
    { replacements: { days } },
  );
  return (meta as { rowCount?: number }).rowCount ?? 0;
}

export async function getState(key: string): Promise<string | null> {
  const row = await SyncState.findByPk(key);
  return row?.value ?? null;
}

export async function setState(key: string, value: string): Promise<void> {
  await SyncState.upsert({ key, value });
}

// when the last fully successful collect finished, read by the health check
export const COLLECT_OK_KEY = "last_collect_ok";
