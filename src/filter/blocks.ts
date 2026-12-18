import type { KeywordBlock, SearchConfig } from "../config";
import type { TenderItem } from "../prozorro/client";
import { findCpvMatches } from "./cpv";
import {
  createDetailedMatcher,
  createMatcher,
  createStopCheck,
  type WordHit,
} from "./matcher";

type Item = Pick<TenderItem, "description" | "classification">;
export interface MatchInput {
  title: string;
  items?: Item[];
  // budget, for the per-block minAmount
  amount?: number | null;
}

export interface BlockMatch {
  // every matched word, in config order (block by block)
  words: string[];
  cpv: string[];
  matched: boolean;
  // matched block names, in config order; the first one decides the digest section
  blocks: string[];
  categories: string[];
  hits: WordHit[];
}

const uniq = <T>(list: T[]) => [...new Set(list)];

interface CompiledBlock {
  block: KeywordBlock;
  stopped: (text: string) => boolean;
  detailed: (tender: MatchInput) => WordHit[];
  categories: {
    name: string;
    words: ((tender: MatchInput) => string[]) | null;
    cpv: string[];
  }[];
}

/**
 * Matches a tender block by block. Each block may have its own exclusions, CPV codes,
 * rejected CPV codes and categories; the global `exclude` and `cpv` still apply as before.
 */
export function createBlockMatcher(
  config: SearchConfig,
): (tender: MatchInput) => BlockMatch {
  const compiled: CompiledBlock[] = config.blocks.map((block) => ({
    block,
    stopped: createStopCheck([...config.exclude, ...(block.exclude ?? [])]),
    detailed: createDetailedMatcher(
      [block],
      [...config.exclude, ...(block.exclude ?? [])],
    ),
    categories: (block.categories ?? []).map((category) => ({
      name: category.name,
      words:
        category.keywords && category.keywords.length > 0
          ? createMatcher(
              [{ name: category.name, keywords: category.keywords }],
              [],
            )
          : null,
      cpv: category.cpv ?? [],
    })),
  }));

  return (tender) => {
    const words: string[] = [];
    const cpv: string[] = [];
    const blocks: string[] = [];
    const categories: string[] = [];
    const hits: WordHit[] = [];

    for (const { block, stopped, detailed, categories: cats } of compiled) {
      // an excluded phrase in the title rules the whole tender out of this block
      // ("Генератор 14В" is an alternator, "Дизельне паливо для генератора" is fuel)
      if (stopped(tender.title)) continue;
      // a position is ignored when its CPV is rejected or it holds an excluded phrase,
      // so a GPS tracker under a satellite CPV code does not get in through the code
      const rejected = (item: Item) =>
        stopped(item.description) ||
        findCpvMatches({ items: [item as TenderItem] }, block.cpvExclude ?? [])
          .length > 0;
      const items = tender.items ?? [];
      // a tender made only of rejected positions is not for this block at all
      if (items.length > 0 && items.every(rejected)) continue;

      // rejected positions are blanked, not removed, so item indexes stay the same
      const view: MatchInput = {
        title: tender.title,
        items: items.map((item) =>
          rejected(item) ? { ...item, description: "" } : item,
        ),
      };
      const kept = { items: items.filter((item) => !rejected(item)) as TenderItem[] };

      const blockHits = detailed(view);
      const blockCpv = findCpvMatches(kept, block.cpv ?? []);
      let ok = block.requireCpv
        ? blockHits.length > 0 && blockCpv.length > 0
        : blockHits.length > 0 || blockCpv.length > 0;
      // a keyword-only match must sit under one of the expected CPV divisions
      if (ok && blockCpv.length === 0 && block.cpvPrefixes?.length) {
        const codes = kept.items.map((item) => item.classification.id);
        ok =
          codes.length === 0 ||
          codes.some((code) =>
            block.cpvPrefixes?.some((prefix) => code.startsWith(prefix)),
          );
      }
      const amount = tender.amount ?? 0;
      if (ok && block.minAmount && amount > 0 && amount < block.minAmount) {
        ok = false;
      }
      if (!ok) continue;

      blocks.push(block.name);
      words.push(...blockHits.map((hit) => hit.word));
      cpv.push(...blockCpv);
      hits.push(...blockHits);
      for (const category of cats) {
        const byWord = category.words ? category.words(view).length > 0 : false;
        const byCpv = findCpvMatches(kept, category.cpv).length > 0;
        if (byWord || byCpv) categories.push(category.name);
      }
    }

    // the old global CPV list still works for configs without per-block codes
    const globalCpv = findCpvMatches(
      { items: (tender.items ?? []) as TenderItem[] },
      config.cpv,
    );
    const globalWords = words.length > 0;
    const globalOk = config.requireCpv
      ? globalWords && globalCpv.length > 0
      : globalCpv.length > 0;

    return {
      words: uniq(words),
      cpv: uniq([...cpv, ...globalCpv]),
      matched: blocks.length > 0 || globalOk,
      blocks,
      categories: uniq(categories),
      hits,
    };
  };
}

/** All weak words: the global list plus every block's own list. */
export const allWeakWords = (config: SearchConfig) =>
  new Set([
    ...(config.weak ?? []),
    ...config.blocks.flatMap((block) => block.weak ?? []),
  ]);
