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

// contracts that stand for the winner: a signed one, one being signed, or one ended early
const LIVE_CONTRACT = new Set(["active", "pending", "terminated"]);

/** Amount the winner gets: the live contract, otherwise the active award. */
function winnerAmount(tender: Tender): { amount: number; currency: string | null } | null {
  for (const contract of tender.contracts ?? []) {
    if (LIVE_CONTRACT.has(contract.status) && typeof contract.value?.amount === "number") {
      return { amount: contract.value.amount, currency: contract.value.currency ?? null };
    }
  }
  for (const award of tender.awards ?? []) {
    if (award.status === "active" && typeof award.value?.amount === "number") {
      return { amount: award.value.amount, currency: award.value.currency ?? null };
    }
  }
  return null;
}

/**
 * Price per unit for each position. The contract's own price wins ("umowa");
 * a tender with a single position falls back to amount / quantity ("wyliczona").
 */
function unitPrices(tender: Tender) {
  const fromContract = new Map<string, { price: number; currency: string | null }>();
  for (const contract of tender.contracts ?? []) {
    if (!LIVE_CONTRACT.has(contract.status)) continue;
    for (const item of contract.items ?? []) {
      const price = item.unit?.value?.amount;
      if (item.id && typeof price === "number" && price > 0) {
        fromContract.set(item.id, { price, currency: item.unit?.value?.currency ?? contract.value?.currency ?? null });
      }
    }
  }
  const items = tender.items ?? [];
  const total = winnerAmount(tender);
  return items.map((item) => {
    const signed = item.id ? fromContract.get(item.id) : undefined;
    if (signed) return { unitPrice: signed.price.toFixed(2), unitPriceCurrency: signed.currency, unitPriceSource: "umowa" };
    if (items.length === 1 && total && typeof item.quantity === "number" && item.quantity > 0) {
      return {
        unitPrice: (total.amount / item.quantity).toFixed(2),
        unitPriceCurrency: total.currency,
        unitPriceSource: "wyliczona",
      };
    }
    return { unitPrice: null, unitPriceCurrency: null, unitPriceSource: null };
  });
}

const itemRows = (tender: Tender) => {
  const prices = unitPrices(tender);
  return (tender.items ?? []).map((item, index) => ({
    tenderId: tender.id,
    description: item.description.trim(),
    quantity: typeof item.quantity === "number" ? String(item.quantity) : null,
    unit: item.unit?.name ?? null,
    cpvCode: item.classification.id,
    ...prices[index],
  }));
};

export interface WatchedState {
  dateModified: Date;
}

/** Stored tenders among these ids, to decide which ones changed in the feed. */
export async function findStoredTenders(
  ids: string[],
): Promise<Map<string, WatchedState>> {
  const found = new Map<string, WatchedState>();
  // one feed run can bring thousands of ids, so ask in slices
  for (let i = 0; i < ids.length; i += 1000) {
    const rows = await TenderRow.findAll({
      where: { id: ids.slice(i, i + 1000) },
      attributes: ["id", "dateModified"],
    });
    for (const row of rows) found.set(row.id, { dateModified: row.dateModified });
  }
  return found;
}

const money = (amount: string | null) =>
  amount === null ? "—" : Number(amount).toLocaleString("uk-UA");
const day = (date: Date | null) =>
  date ? date.toISOString().slice(0, 10) : "—";

/**
 * Refreshes stored tenders after they changed in the feed.
 * Watched buyers (DPA): status, budget, deadline and the winner count as a change worth a report line.
 * Keyword tenders: only a winner does, the steps in between (auction, qualification) stay quiet.
 * Every other edit (a new bid, a document) just updates the row quietly.
 */
export async function updateStoredTenders(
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
      const watched = Boolean(entry.watchedBuyer ?? row.watchedBuyer);
      if (watched && row.status !== values.status) {
        notes.push(`статус: ${row.status} → ${values.status}`);
      }
      if (watched && (row.budgetAmount === null ? null : Number(row.budgetAmount)) !==
        (values.budgetAmount === null ? null : Number(values.budgetAmount))) {
        notes.push(`бюджет: ${money(row.budgetAmount)} → ${money(values.budgetAmount)}`);
      }
      if (watched && day(row.tenderPeriodEnd) !== day(values.tenderPeriodEnd)) {
        notes.push(`подача до: ${day(row.tenderPeriodEnd)} → ${day(values.tenderPeriodEnd)}`);
      }
      const oldWinner = before.map((award) => award.supplierName).find((n) => n) ?? null;
      const newWinner = winnerName(tender);
      const won = winnerAmount(tender);
      const sum = won ? ` (сума: ${money(String(won.amount))} ${won.currency ?? ""})`.replace(" )", ")") : "";
      if (oldWinner !== newWinner && newWinner) {
        notes.push(`переможець: ${newWinner}${sum}`);
      } else if (values.supplierHidden && row.supplierHidden !== true) {
        notes.push(`переможця визначено, постачальник прихований${sum}`);
      }

      await row.update(
        {
          ...values,
          // a keyword tender stays in the base once stored, so after a config change keep its old hits
          matchedWords: watched || entry.words.length + entry.cpv.length > 0 ? entry.words : row.matchedWords,
          matchedCpv: watched || entry.words.length + entry.cpv.length > 0 ? entry.cpv : row.matchedCpv,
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
