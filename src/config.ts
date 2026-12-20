import "dotenv/config";
import { existsSync, readFileSync } from "node:fs";

export interface Category {
  name: string;
  keywords?: string[];
  cpv?: string[];
}

export interface KeywordBlock {
  name: string;
  keywords: string[];
  // everything below is optional and applies to this block only
  exclude?: string[];
  // CPV codes that are enough on their own to put a tender into this block
  cpv?: string[];
  // positions under these CPV codes never count for this block (e.g. fuel for generators)
  cpvExclude?: string[];
  // true: this block needs a keyword AND one of its CPV codes
  requireCpv?: boolean;
  // a match by keyword only also needs a position whose CPV starts with one of these ("31", "09")
  cpvPrefixes?: string[];
  // tenders with a known budget below this (UAH) are skipped; no budget passes
  minAmount?: number;
  weak?: string[];
  // labels shown on the card, e.g. Diesel / Petrol / Emergency
  categories?: Category[];
}

// a contracting authority followed in full, whatever it buys (e.g. DPA, EDRPOU 44725823)
export interface WatchedBuyer {
  edrpou: string;
  // digest section title, e.g. "DPA (MON)"
  name: string;
}

export interface SearchConfig {
  // true: a tender needs a keyword AND a CPV code, false: either one is enough
  requireCpv: boolean;
  cpv: string[];
  exclude: string[];
  // keywords too generic to trust alone; a tender found only by them is marked as weak
  weak?: string[];
  blocks: KeywordBlock[];
  // every tender of these buyers is kept and followed for changes, keywords or not
  buyers?: WatchedBuyer[];
  // English copy of the Excel files with amounts in another currency (needs ANTHROPIC_API_KEY)
  translate?: { enabled: boolean; currency?: string };
}

function readRaw(): string {
  // CI gets the config from a secret, locally it is an ignored file
  const fromEnv = process.env.KEYWORDS_JSON;
  if (fromEnv) return fromEnv;
  if (existsSync("keywords.local.json")) {
    return readFileSync("keywords.local.json", "utf8");
  }
  console.warn("keywords.local.json not found, using keywords.example.json");
  return readFileSync("keywords.example.json", "utf8");
}

export const config = JSON.parse(readRaw()) as SearchConfig;
