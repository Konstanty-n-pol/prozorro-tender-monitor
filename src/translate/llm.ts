import { createHash } from "node:crypto";
import { QueryTypes } from "sequelize";
import { sequelize } from "../db/models";
import { MODEL_GLOSSARY } from "./glossary";

// Unique texts → English, through a cache in Postgres; only cache misses reach the model.

const MODEL = process.env.TRANSLATE_MODEL ?? "claude-haiku-5-5";
const BATCH_TEXTS = 150;
const BATCH_CHARS = 10_000; // ≈ 4–6k input tokens of Cyrillic
const SYSTEM =
  "Translate each JSON value from Ukrainian or Polish to concise English for a procurement spreadsheet. " +
  "Keep numbers, codes, brands, model names and units as written. Use: " +
  MODEL_GLOSSARY +
  ". Return only a JSON object with the same keys.";

export interface TranslateStats {
  unique: number;
  fromCache: number;
  sent: number;
  failed: number;
  inputTokens: number;
  outputTokens: number;
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex");

async function readCache(texts: string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (let i = 0; i < texts.length; i += 500) {
    const chunk = texts.slice(i, i + 500);
    const rows = await sequelize.query<{ source: string; target: string }>(
      `SELECT source, target FROM translations WHERE source_hash IN (:hashes)`,
      { replacements: { hashes: chunk.map(hash) }, type: QueryTypes.SELECT },
    );
    for (const row of rows) found.set(row.source, row.target);
  }
  return found;
}

async function writeCache(pairs: [string, string][]): Promise<void> {
  for (const [source, target] of pairs) {
    await sequelize.query(
      `INSERT INTO translations (source_hash, source, target) VALUES (:h, :source, :target)
       ON CONFLICT (source_hash) DO NOTHING`,
      { replacements: { h: hash(source), source, target } },
    );
  }
}

function batches(texts: string[]): string[][] {
  const out: string[][] = [];
  let current: string[] = [];
  let chars = 0;
  for (const text of texts) {
    if (current.length >= BATCH_TEXTS || (chars + text.length > BATCH_CHARS && current.length > 0)) {
      out.push(current);
      current = [];
      chars = 0;
    }
    current.push(text);
    chars += text.length;
  }
  if (current.length > 0) out.push(current);
  return out;
}

async function callModel(
  batch: string[],
  stats: TranslateStats,
): Promise<Record<string, string> | null> {
  const input = Object.fromEntries(batch.map((text, i) => [String(i), text]));
  const chars = batch.reduce((sum, t) => sum + t.length, 0);
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY ?? "",
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: MODEL,
      // English is shorter than the Cyrillic source; the cap only guards runaway output
      max_tokens: Math.min(8000, Math.ceil(chars / 2) + 50 * batch.length + 100),
      temperature: 0,
      system: SYSTEM,
      messages: [{ role: "user", content: JSON.stringify(input) }],
    }),
    signal: AbortSignal.timeout(120_000),
  });
  // the error body never contains the key
  if (!response.ok) throw new Error(`Anthropic API ${response.status}: ${(await response.text()).slice(0, 300)}`);
  const body = (await response.json()) as {
    content: { type: string; text?: string }[];
    usage?: { input_tokens: number; output_tokens: number };
  };
  stats.inputTokens += body.usage?.input_tokens ?? 0;
  stats.outputTokens += body.usage?.output_tokens ?? 0;
  const text = body.content.map((part) => part.text ?? "").join("").trim();
  try {
    const parsed = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, "")) as Record<string, unknown>;
    const ok = batch.every((_, i) => typeof parsed[String(i)] === "string");
    return ok ? (parsed as Record<string, string>) : null;
  } catch {
    return null;
  }
}

/**
 * Returns a map source → English for every text; a text the model could not
 * translate maps to itself. Throws only when the API key is missing or the API is down.
 */
export async function translateTexts(
  texts: string[],
): Promise<{ map: Map<string, string>; stats: TranslateStats }> {
  const unique = [...new Set(texts.map((t) => t.trim()).filter(Boolean))];
  const stats: TranslateStats = {
    unique: unique.length,
    fromCache: 0,
    sent: 0,
    failed: 0,
    inputTokens: 0,
    outputTokens: 0,
  };
  const map = await readCache(unique);
  stats.fromCache = map.size;
  const missing = unique.filter((text) => !map.has(text));
  if (missing.length > 0 && !process.env.ANTHROPIC_API_KEY) {
    throw new Error("ANTHROPIC_API_KEY is not set");
  }

  for (const batch of batches(missing)) {
    stats.sent += batch.length;
    // a malformed answer gets one more try, then the originals stay
    const result = (await callModel(batch, stats)) ?? (await callModel(batch, stats));
    if (!result) {
      stats.failed += batch.length;
      for (const text of batch) map.set(text, text);
      continue;
    }
    const pairs = batch.map((text, i) => [text, result[String(i)].trim()] as [string, string]);
    await writeCache(pairs.filter(([, target]) => target));
    for (const [source, target] of pairs) map.set(source, target || source);
  }
  return { map, stats };
}
