import { sequelize } from "../db/models";

// Official NBU rates: `rate` = UAH per 1 unit of the currency.
// https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?date=YYYYMMDD&json

export interface FxTable {
  // UAH per 1 unit, UAH itself = 1
  uahPer: Map<string, number>;
  date: string; // dd.mm.yyyy as NBU gives it
  // true: NBU was not reachable, the last stored rates were used
  stale: boolean;
}

const kyivDate = (now: Date) =>
  now.toLocaleDateString("en-CA", { timeZone: "Europe/Kyiv" }); // YYYY-MM-DD

export async function loadRates(now = new Date()): Promise<FxTable> {
  const day = kyivDate(now);
  try {
    const response = await fetch(
      `https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?date=${day.replaceAll("-", "")}&json`,
      { signal: AbortSignal.timeout(20_000) },
    );
    if (!response.ok) throw new Error(`NBU ${response.status}`);
    const list = (await response.json()) as { cc: string; rate: number; exchangedate: string }[];
    if (!Array.isArray(list) || list.length === 0) throw new Error("NBU returned no rates");
    const uahPer = new Map<string, number>([["UAH", 1]]);
    for (const row of list) if (row.rate > 0) uahPer.set(row.cc, row.rate);
    // keep them: the fallback when NBU is down
    for (const [currency, rate] of uahPer) {
      if (currency === "UAH") continue;
      await sequelize.query(
        `INSERT INTO fx_rates (rate_date, currency, uah_per_unit) VALUES (:day, :currency, :rate)
         ON CONFLICT (rate_date, currency) DO UPDATE SET uah_per_unit = EXCLUDED.uah_per_unit`,
        { replacements: { day, currency, rate } },
      );
    }
    return { uahPer, date: list[0].exchangedate, stale: false };
  } catch (error) {
    console.warn(`NBU rates not available (${(error as Error).message}), using stored ones`);
    const [rows] = (await sequelize.query(
      `SELECT DISTINCT ON (currency) currency, uah_per_unit, rate_date
       FROM fx_rates ORDER BY currency, rate_date DESC`,
    )) as [{ currency: string; uah_per_unit: string; rate_date: string }[], unknown];
    const uahPer = new Map<string, number>([["UAH", 1]]);
    for (const row of rows) uahPer.set(row.currency, Number(row.uah_per_unit));
    const newest = rows.map((r) => String(r.rate_date)).sort().at(-1) ?? "—";
    return { uahPer, date: newest, stale: true };
  }
}

/** amount in `currency` → target currency, null when a rate is missing */
export function convert(
  amount: number | null,
  currency: string | null,
  target: string,
  fx: FxTable,
): number | null {
  if (amount === null || !currency) return null;
  const from = fx.uahPer.get(currency.toUpperCase());
  const to = fx.uahPer.get(target);
  if (!from || !to) return null;
  return Math.round(((amount * from) / to) * 100) / 100;
}
