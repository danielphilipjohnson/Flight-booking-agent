import type { Queryable } from "../db/types.ts";
import { routePriceHistory } from "../db/queries/priceHistory.ts";
import { flightsBetween as flightsBetweenRows } from "../db/queries/flights.ts";
import { seatAvailabilityRows } from "../db/queries/seats.ts";
import { releaseExpiredHolds, resolveCodes } from "./flights.ts";
import {
  getPricePredictionInput,
  toolToOllamaSchema,
  type ToolContext,
  type ToolDef,
} from "./schemas.ts";

/** Live min available seat price across all flights on a route (any date). */
async function currentMinForRoute(
  db: Queryable,
  originCodes: string[],
  destinationCodes: string[],
): Promise<number | null> {
  const flights = (await flightsBetweenRows(db, originCodes, destinationCodes)) as { id: unknown }[];
  if (flights.length === 0) return null;
  const ids = new Set(flights.map((f) => String(f.id)));
  const rows = await seatAvailabilityRows(db);
  let min: number | null = null;
  for (const r of rows) {
    if (!ids.has(String(r.flight_id))) continue;
    const price = r.min_price === null || r.min_price === undefined ? null : Number(r.min_price);
    if (price === null) continue;
    min = min === null ? price : Math.min(min, price);
  }
  return min;
}

export interface HistoryPoint {
  date: string;
  min_price: number;
  weekday: number;
}

export interface PredictionStats {
  days: number;
  from: string;
  to: string;
  min: number;
  avg: number;
  max: number;
  weekday_avg: Record<string, number>;
  weekend_avg: number | null;
  weekday_only_avg: number | null;
}

export interface Prediction {
  verdict: "book_now" | "pricier_day" | "no_strong_signal";
  reasoning: string;
  heuristic: true;
}

const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * Pure, honest heuristic over demo price history: compare the live min price
 * to the recent average, and flag a target weekday when it runs pricier.
 * Always labelled `heuristic: true` — no modeling.
 */
export function predictFromHistory(
  points: HistoryPoint[],
  opts: { targetDate?: string; currentMin: number | null },
): { stats: PredictionStats | null; prediction: Prediction | null } {
  if (points.length === 0) return { stats: null, prediction: null };
  const prices = points.map((p) => p.min_price);
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const avg = Math.round((prices.reduce((a, b) => a + b, 0) / prices.length) * 100) / 100;
  const byWeekday = new Map<number, number[]>();
  for (const p of points) {
    const list = byWeekday.get(p.weekday) ?? [];
    list.push(p.min_price);
    byWeekday.set(p.weekday, list);
  }
  const weekdayAvg: Record<string, number> = {};
  let weekendSum = 0;
  let weekendN = 0;
  let weekdaySum = 0;
  let weekdayN = 0;
  for (const [wd, list] of byWeekday) {
    const a = Math.round((list.reduce((x, y) => x + y, 0) / list.length) * 100) / 100;
    weekdayAvg[WEEKDAY_NAMES[wd]!] = a;
    if (wd === 0 || wd === 5 || wd === 6) {
      weekendSum += a;
      weekendN += 1;
    } else {
      weekdaySum += a;
      weekdayN += 1;
    }
  }
  const stats: PredictionStats = {
    days: points.length,
    from: points[0]!.date,
    to: points[points.length - 1]!.date,
    min,
    avg,
    max,
    weekday_avg: weekdayAvg,
    weekend_avg: weekendN > 0 ? Math.round((weekendSum / weekendN) * 100) / 100 : null,
    weekday_only_avg: weekdayN > 0 ? Math.round((weekdaySum / weekdayN) * 100) / 100 : null,
  };

  const cur = opts.currentMin;
  if (cur !== null && cur <= avg * 0.95) {
    return {
      stats,
      prediction: {
        verdict: "book_now",
        reasoning: `current min €${cur.toFixed(2)} is at least 5% below the ${points.length}-day average €${avg.toFixed(2)} (range €${min.toFixed(2)}–€${max.toFixed(2)})`,
        heuristic: true,
      },
    };
  }
  if (opts.targetDate) {
    const wd = new Date(`${opts.targetDate}T00:00:00Z`).getUTCDay();
    const targetAvg = weekdayAvg[WEEKDAY_NAMES[wd]!];
    if (targetAvg !== undefined && targetAvg > avg * 1.08) {
      return {
        stats,
        prediction: {
          verdict: "pricier_day",
          reasoning: `${WEEKDAY_NAMES[wd]} averages €${targetAvg.toFixed(2)} vs €${avg.toFixed(2)} overall on this route — that day tends to be pricier; a neighbouring day may be cheaper`,
          heuristic: true,
        },
      };
    }
  }
  return {
    stats,
    prediction: {
      verdict: "no_strong_signal",
      reasoning: `current min ${cur === null ? "unknown" : `€${cur.toFixed(2)}`} vs ${points.length}-day average €${avg.toFixed(2)} (range €${min.toFixed(2)}–€${max.toFixed(2)}); weekends average ${stats.weekend_avg === null ? "n/a" : `€${stats.weekend_avg.toFixed(2)}`} vs weekdays ${stats.weekday_only_avg === null ? "n/a" : `€${stats.weekday_only_avg.toFixed(2)}`}`,
      heuristic: true,
    },
  };
}

export function createPredictionTools(db: Queryable): ToolDef[] {
  const getPricePrediction: ToolDef = {
    name: "get_price_prediction",
    description:
      "Buy-now-or-wait for a route: stats over the seeded demo price history (min/avg/max per day, weekday averages) plus the live min available price, and an honest heuristic verdict — explicitly not a model. Use for 'should I book now or wait?' and 'why is Friday expensive?'.",
    schema: getPricePredictionInput,
    run: async (args, _ctx: ToolContext) => {
      const { origin, destination, date } = getPricePredictionInput.parse(args) as {
        origin: string;
        destination: string;
        date?: string;
      };
      const originCodes = await resolveCodes(db, origin);
      const destinationCodes = await resolveCodes(db, destination);
      if (originCodes.length === 0 || destinationCodes.length === 0) {
        const unresolved = [
          ...(originCodes.length === 0 ? [`origin "${origin}"`] : []),
          ...(destinationCodes.length === 0 ? [`destination "${destination}"`] : []),
        ].join(" and ");
        return { error: `No airports match the ${unresolved}.` };
      }
      await releaseExpiredHolds(db);
      const rows = await routePriceHistory(db, originCodes[0]!, destinationCodes[0]!);
      const points: HistoryPoint[] = rows.map((r) => ({
        date: String(r.date),
        min_price: Number(r.min_price),
        weekday: new Date(`${String(r.date)}T00:00:00Z`).getUTCDay(),
      }));
      const currentMin = await currentMinForRoute(db, originCodes, destinationCodes);
      const { stats, prediction } = predictFromHistory(points, {
        ...(date ? { targetDate: date } : {}),
        currentMin,
      });
      if (!stats || !prediction) {
        return { error: `no price history recorded for ${originCodes[0]} → ${destinationCodes[0]} yet` };
      }
      return {
        origin: originCodes[0],
        destination: destinationCodes[0],
        target_date: date ?? null,
        window: { from: stats.from, to: stats.to, days: stats.days },
        stats,
        current_min: currentMin,
        prediction,
        note: "Verdict is a heuristic over seeded demo price history, not a forecast.",
      };
    },
    toOllamaSchema: () =>
      toolToOllamaSchema({
        name: "get_price_prediction",
        description: getPricePrediction.description,
        parameters: {
          type: "object",
          properties: {
            origin: { type: "string", description: "IATA code or city name" },
            destination: { type: "string", description: "IATA code or city name" },
            date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Optional target date to compare its weekday average" },
          },
          required: ["origin", "destination"],
        },
      }),
  };
  return [getPricePrediction];
}
