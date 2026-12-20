import { config } from "./config";
import { initDb, sequelize } from "./db/models";
import {
  findStoredTenders,
  saveTenders,
  updateWatchedTenders,
  type TenderEntry,
} from "./db/store";
import { createBlockMatcher } from "./filter/blocks";
import {
  fetchFeedPage,
  fetchTender,
  offsetHoursAgo,
  type FeedItem,
  type Tender,
} from "./prozorro/client";
import { buyerOf } from "./prozorro/sync";
import { mapInBatches } from "./utils/batch";
import { sleep } from "./utils/sleep";

// One-off catch-up for watched buyers (config.buyers): walks the feed from N days back
// and stores their tenders in any status. Ordinary tenders are not touched and the
// collect offset stays where it is. Safe to run again: stored tenders are only updated.
//   npm run backfill -- --days 30

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const days = Number(arg("days") ?? process.env.INPUT_DAYS ?? 30);
if (!Number.isInteger(days) || days < 1 || days > 366) {
  throw new Error(`--days must be 1-366, got ${days}`);
}

const watched = new Set((config.buyers ?? []).map((buyer) => buyer.edrpou.trim()));
if (watched.size === 0) throw new Error("no buyers in the config, nothing to backfill");

const matchTender = createBlockMatcher(config);
const PAGE_SIZE = 1000;
const PAUSE_MS = 200;

console.time("run");
await initDb();

// only watched tenders are kept in memory, the rest of the feed is skipped page by page
const latest = new Map<string, FeedItem>();
let offset = offsetHoursAgo(24 * days);
let pages = 0;
let records = 0;
while (true) {
  const page = await fetchFeedPage(offset, PAGE_SIZE);
  offset = page.next_page.offset;
  if (page.data.length === 0) break;
  pages++;
  records += page.data.length;
  for (const item of page.data) {
    const buyer = buyerOf(item);
    if (buyer && watched.has(buyer)) latest.set(item.id, item);
  }
  if (pages % 50 === 0) {
    const last = page.data[page.data.length - 1]?.dateModified ?? "?";
    console.log(`feed: ${pages} pages, ${records} records, reached ${last}, watched so far ${latest.size}`);
  }
  await sleep(PAUSE_MS);
}

const items = [...latest.values()];
const stored = await findStoredTenders(items.map((item) => item.id));
const fresh = items.filter((item) => !stored.has(item.id));
const changed = items.filter((item) => {
  const row = stored.get(item.id);
  return row !== undefined && new Date(item.dateModified) > row.dateModified;
});
console.log(
  `feed done: ${pages} pages, ${records} records; watched tenders ${items.length} (new ${fresh.length}, changed ${changed.length}, up to date ${items.length - fresh.length - changed.length})`,
);

const failures: string[] = [];
const load = (list: FeedItem[]) =>
  mapInBatches(
    list,
    5,
    async (item) => {
      try {
        return await fetchTender(item.id);
      } catch (error) {
        failures.push((error as Error).message);
        return null;
      }
    },
    300,
  );
const toEntry = (tender: Tender): TenderEntry => {
  const { words, cpv } = matchTender({
    title: tender.title,
    items: tender.items,
    amount: tender.value?.amount,
  });
  return {
    tender,
    words,
    cpv,
    matched: true,
    watchedBuyer: tender.procuringEntity.identifier?.id ?? null,
  };
};

let saved = 0;
let updated = 0;
for (let i = 0; i < fresh.length; i += 200) {
  const loaded = await load(fresh.slice(i, i + 200));
  saved += await saveTenders(loaded.filter((t): t is Tender => t !== null).map(toEntry));
}
for (let i = 0; i < changed.length; i += 200) {
  const loaded = await load(changed.slice(i, i + 200));
  updated += await updateWatchedTenders(loaded.filter((t): t is Tender => t !== null).map(toEntry));
}

console.log(`backfill: stored ${saved} new, ${updated} changed worth reporting, failed ${failures.length}`);
if (failures.length > 0) console.error(`first failure: ${failures[0]} (run again to retry)`);

await sequelize.close();
console.timeEnd("run");
if (failures.length > 0) process.exitCode = 1;
