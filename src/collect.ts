import { config } from "./config";
import { initDb, sequelize } from "./db/models";
import {
  COLLECT_OK_KEY,
  findSeenIds,
  findStoredTenders,
  updateWatchedTenders,
  getOffset,
  purgeOldSeen,
  saveOffset,
  saveTenders,
  setState,
  type TenderEntry,
} from "./db/store";
import { createBlockMatcher } from "./filter/blocks";
import {
  fetchTender,
  offsetHoursAgo,
  tenderUrl,
  type Tender,
} from "./prozorro/client";
import { buyerOf, fetchActiveSince } from "./prozorro/sync";
import type { FeedItem } from "./prozorro/client";
import { mapInBatches } from "./utils/batch";

const CHUNK_SIZE = 200;
const matchTender = createBlockMatcher(config);
// buyers followed in full (config.buyers), e.g. DPA 44725823
const watched = new Set((config.buyers ?? []).map((buyer) => buyer.edrpou.trim()));
const watchedBuyer = (item: FeedItem) => {
  const buyer = buyerOf(item);
  return buyer && watched.has(buyer) ? buyer : null;
};

console.time("run");
await initDb();

// continue where the last run stopped, the very first run starts 24 hours back
const startOffset = (await getOffset()) ?? offsetHoursAgo(24);
const feed = await fetchActiveSince(startOffset, watched);

// watched buyers: a stored tender is loaded again when it changed in the feed,
// one never stored yet (also one seen before the buyer was watched) is loaded as new
const watchedItems = feed.items.filter((item) => watchedBuyer(item));
const stored = await findStoredTenders(watchedItems.map((item) => item.id));
const watchedChanged = watchedItems.filter((item) => {
  const row = stored.get(item.id);
  return row !== undefined && new Date(item.dateModified) > row.dateModified;
});
const watchedNew = watchedItems.filter((item) => !stored.has(item.id));

// everything else: details are loaded only for tenders we haven't seen yet
const others = feed.items.filter((item) => !watchedBuyer(item));
const seen = await findSeenIds(others.map((item) => item.id));
const fresh = [...watchedNew, ...others.filter((item) => !seen.has(item.id))];
console.log(
  `active: ${feed.items.length}, new: ${fresh.length}, watched buyers: ${watchedItems.length} (new ${watchedNew.length}, changed ${watchedChanged.length})`,
);

const byType = new Map<string, number>();
for (const item of fresh) {
  const type = item.procurementMethodType;
  byType.set(type, (byType.get(type) ?? 0) + 1);
}
console.log("new by type:", Object.fromEntries(byType));

const failures: string[] = [];
const hits: TenderEntry[] = [];
let storedCount = 0;

// load and save chunk by chunk: a crash or Ctrl+C loses at most one chunk
for (let i = 0; i < fresh.length; i += CHUNK_SIZE) {
  const chunk = fresh.slice(i, i + CHUNK_SIZE);

  const loaded = await mapInBatches(
    chunk,
    5,
    async (item) => {
      try {
        return await fetchTender(item.id);
      } catch (error) {
        // one failed request shouldn't sink the whole run
        failures.push((error as Error).message);
        return null;
      }
    },
    300,
  );

  const entries: TenderEntry[] = loaded
    .filter((t): t is Tender => t !== null)
    .map((tender) => {
      // per-block keywords, exclusions and CPV codes (see filter/blocks.ts)
      const { words, cpv, matched } = matchTender({
        title: tender.title,
        items: tender.items,
        amount: tender.value?.amount,
      });
      const buyer = tender.procuringEntity.identifier?.id ?? "";
      const isWatched = watched.has(buyer);
      return {
        tender,
        words,
        cpv,
        // a watched buyer's tender is kept whatever it buys
        matched: matched || isWatched,
        watchedBuyer: isWatched ? buyer : null,
      };
    });

  storedCount += await saveTenders(entries);
  hits.push(...entries.filter((entry) => entry.matched));
  console.log(
    `progress: ${Math.min(i + CHUNK_SIZE, fresh.length)}/${fresh.length}`,
  );
}

// watched tenders that changed since they were stored: reload and compare
let watchedUpdated = 0;
for (let i = 0; i < watchedChanged.length; i += CHUNK_SIZE) {
  const chunk = watchedChanged.slice(i, i + CHUNK_SIZE);
  const loaded = await mapInBatches(
    chunk,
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
  watchedUpdated += await updateWatchedTenders(
    loaded
      .filter((t): t is Tender => t !== null)
      .map((tender) => {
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
      }),
  );
}

const purged = await purgeOldSeen();
console.log(
  `stored in full: ${storedCount}, watched with a change worth reporting: ${watchedUpdated}, old seen marks purged: ${purged}`,
);

// move the offset only if everything loaded, otherwise the failed ones would be lost
if (failures.length === 0) {
  await saveOffset(feed.nextOffset);
  // the health check watches this timestamp
  await setState(COLLECT_OK_KEY, new Date().toISOString());
} else {
  console.error(
    `failed: ${failures.length}, offset not moved, first: ${failures[0]}`,
  );
}

console.log(`matched: ${hits.length}`);

// just a peek, the real report will go to Telegram
for (const { tender, words, cpv } of process.env.CI ? [] : hits.slice(0, 5)) {
  console.log("---");
  console.log(`${tender.tenderID} | ${tender.title.trim()}`);
  console.log("words:", words.join(", ") || "-");
  console.log("cpv:", cpv.join(", ") || "-");
  console.log(
    "budget:",
    tender.value?.amount ?? "no budget",
    tender.value?.currency ?? "",
  );
  console.log("link:", tenderUrl(tender.tenderID));
}

await sequelize.close();
console.timeEnd("run");
