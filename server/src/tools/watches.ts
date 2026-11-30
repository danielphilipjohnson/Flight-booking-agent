import { randomUUID } from "node:crypto";
import type { Queryable } from "../db/types.ts";
import { flightsBetween as flightsBetweenRows } from "../db/queries/flights.ts";
import { seatAvailabilityRows } from "../db/queries/seats.ts";
import {
  deactivatePriceWatch,
  insertPriceWatch,
  listActiveWatchesByUser,
} from "../db/queries/watches.ts";
import { releaseExpiredHolds, resolveCodes } from "./flights.ts";
import {
  removePriceWatchInput,
  trackPriceInput,
  toolToOllamaSchema,
  type ToolContext,
  type ToolDef,
} from "./schemas.ts";

export interface WatchRow {
  id: string;
  origin: string;
  destination: string;
  month: string | null;
  threshold_eur: number;
}

export interface WatchAlert {
  watch: WatchRow;
  current_min: number;
}

/**
 * Pure: given a watch and the current min available price for its route,
 * decide whether the watch fires (min at or below threshold).
 */
export function watchFires(watch: WatchRow, currentMin: number | null): boolean {
  return currentMin !== null && currentMin <= watch.threshold_eur;
}

/** Current min available seat price across flights on a route (optionally in a month). */
export async function minAvailablePriceForRoute(
  db: Queryable,
  originCodes: string[],
  destinationCodes: string[],
  month: string | null,
): Promise<number | null> {
  const flights = (await flightsBetweenRows(db, originCodes, destinationCodes)) as {
    id: unknown;
    departs_at: unknown;
  }[];
  const inMonth = month
    ? flights.filter((f) => new Date(f.departs_at as string | Date).toISOString().slice(0, 7) === month)
    : flights;
  if (inMonth.length === 0) return null;
  const ids = new Set(inMonth.map((f) => String(f.id)));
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

/** Evaluate all of a user's active watches; returns the ones that fire now. */
export async function evaluatePriceWatches(db: Queryable, userRef: string): Promise<WatchAlert[]> {
  await releaseExpiredHolds(db);
  const rows = await listActiveWatchesByUser(db, userRef);
  const alerts: WatchAlert[] = [];
  for (const r of rows) {
    const watch: WatchRow = {
      id: String(r.id),
      origin: String(r.origin),
      destination: String(r.destination),
      month: r.month ? String(r.month) : null,
      threshold_eur: Number(r.threshold_eur),
    };
    const originCodes = await resolveCodes(db, watch.origin);
    const destinationCodes = await resolveCodes(db, watch.destination);
    if (originCodes.length === 0 || destinationCodes.length === 0) continue;
    const currentMin = await minAvailablePriceForRoute(db, originCodes, destinationCodes, watch.month);
    if (watchFires(watch, currentMin) && currentMin !== null) {
      alerts.push({ watch, current_min: currentMin });
    }
  }
  return alerts;
}

/** Pure: render fired watches as a prompt section the model must surface first. */
export function formatWatchAlerts(alerts: WatchAlert[]): string {
  if (alerts.length === 0) return "";
  const lines = alerts.map(
    (a) =>
      `- ${a.watch.origin} → ${a.watch.destination}${a.watch.month ? ` (${a.watch.month})` : ""}: min available is now €${a.current_min.toFixed(2)}, at or below your €${a.watch.threshold_eur.toFixed(2)} threshold`,
  );
  return ["Price-watch alerts (checked when this turn started — mention them first):", ...lines, ""].join(
    "\n",
  );
}

export function createWatchTools(db: Queryable): ToolDef[] {
  const trackPrice: ToolDef = {
    name: "track_price",
    description:
      "Watch a route for the session user: alert when the cheapest available seat on that route drops to the threshold EUR or below. Optionally restrict to one month (YYYY-MM). Watches are checked when a chat turn starts and surfaced in the reply — there are no push notifications. Use list_price_watches to show current watches.",
    schema: trackPriceInput,
    run: async (args, ctx: ToolContext) => {
      const { origin, destination, threshold_eur, month } = trackPriceInput.parse(args) as {
        origin: string;
        destination: string;
        threshold_eur: number;
        month?: string;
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
      const watchId = randomUUID();
      await insertPriceWatch(db, {
        id: watchId,
        userRef: ctx.userRef,
        origin: originCodes[0]!,
        destination: destinationCodes[0]!,
        month: month ?? null,
        thresholdEur: threshold_eur,
      });
      const currentMin = await minAvailablePriceForRoute(db, originCodes, destinationCodes, month ?? null);
      return {
        watch_id: watchId,
        origin: originCodes[0],
        destination: destinationCodes[0],
        month: month ?? null,
        threshold_eur,
        current_min: currentMin,
        already_at_or_below_threshold: watchFires(
          { id: watchId, origin: originCodes[0]!, destination: destinationCodes[0]!, month: month ?? null, threshold_eur },
          currentMin,
        ),
      };
    },
    toOllamaSchema: () =>
      toolToOllamaSchema({
        name: "track_price",
        description: trackPrice.description,
        parameters: {
          type: "object",
          properties: {
            origin: { type: "string", description: "IATA code or city name" },
            destination: { type: "string", description: "IATA code or city name" },
            threshold_eur: { type: "number", minimum: 1, description: "Alert when min available price is at or below this EUR amount" },
            month: { type: "string", pattern: "^\\d{4}-\\d{2}$", description: "Optional ISO month to restrict the watch to" },
          },
          required: ["origin", "destination", "threshold_eur"],
        },
      }),
  };

  const listPriceWatches: ToolDef = {
    name: "list_price_watches",
    description:
      "List the session user's active price watches with the route's current min available price and whether each is at/below threshold. Takes no arguments; identity comes from the session.",
    schema: removePriceWatchInput.omit({ watch_id: true }),
    run: async (_args, ctx: ToolContext) => {
      await releaseExpiredHolds(db);
      const rows = await listActiveWatchesByUser(db, ctx.userRef);
      const watches = [];
      for (const r of rows) {
        const originCodes = await resolveCodes(db, String(r.origin));
        const destinationCodes = await resolveCodes(db, String(r.destination));
        const month = r.month ? String(r.month) : null;
        const currentMin =
          originCodes.length && destinationCodes.length
            ? await minAvailablePriceForRoute(db, originCodes, destinationCodes, month)
            : null;
        const watch: WatchRow = {
          id: String(r.id),
          origin: String(r.origin),
          destination: String(r.destination),
          month,
          threshold_eur: Number(r.threshold_eur),
        };
        watches.push({
          watch_id: watch.id,
          origin: watch.origin,
          destination: watch.destination,
          month: watch.month,
          threshold_eur: watch.threshold_eur,
          current_min: currentMin,
          triggered: watchFires(watch, currentMin),
        });
      }
      return { watches };
    },
    toOllamaSchema: () =>
      toolToOllamaSchema({
        name: "list_price_watches",
        description: listPriceWatches.description,
        parameters: { type: "object", properties: {} },
      }),
  };

  const removePriceWatch: ToolDef = {
    name: "remove_price_watch",
    description:
      "Stop one of the session user's price watches. Ownership is re-checked in SQL; an id belonging to another user is a clean refusal.",
    schema: removePriceWatchInput,
    run: async (args, ctx: ToolContext) => {
      const { watch_id } = removePriceWatchInput.parse(args) as { watch_id: string };
      const touched = await deactivatePriceWatch(db, watch_id, ctx.userRef);
      if (touched.length === 0) return { error: "no active watch with that id for this user" };
      return { watch_id, removed: true };
    },
    toOllamaSchema: () =>
      toolToOllamaSchema({
        name: "remove_price_watch",
        description: removePriceWatch.description,
        parameters: {
          type: "object",
          properties: { watch_id: { type: "string", format: "uuid" } },
          required: ["watch_id"],
        },
      }),
  };

  return [trackPrice, listPriceWatches, removePriceWatch];
}
