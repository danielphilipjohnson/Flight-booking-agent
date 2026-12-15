import { test } from "node:test";
import assert from "node:assert/strict";
import { addDays, dateWindow } from "../agent/dates.ts";
import { assembleChat } from "../agent/ollama.ts";
import { createFlightTools } from "../tools/flights.ts";
import { predictFromHistory, type HistoryPoint } from "../tools/predict.ts";
import { findFirstAvailableFlightInput, searchFlexiblePricesInput } from "../tools/schemas.ts";
import type { ToolDef } from "../tools/schemas.ts";

/**
 * Regression tests for issues #66-#70. They were written red (asserting the
 * correct behavior while the bugs were live) and are now green. Run with:
 *   node --test src/test/bug-demo.test.ts   (from server/)
 * Also executed as part of `npm run harness` via the *.test.ts glob.
 */

test("issue #66: schema rejects impossible calendar dates like 2026-02-30", () => {
  assert.equal(
    searchFlexiblePricesInput.safeParse({ origin: "LHR", destination: "LIS", from_date: "2026-02-30" }).success,
    false,
  );
});

test("issue #66: addDays does not roll impossible dates over", () => {
  assert.throws(() => addDays("2026-02-30", 1), RangeError);
});

test("issue #66: dateWindow rejects an impossible from-date", () => {
  assert.throws(() => dateWindow("2026-02-30", 7), RangeError);
});

test("issue #68: schema rejects invalid months 2026-13 and 2026-00", () => {
  assert.equal(findFirstAvailableFlightInput.safeParse({ month: "2026-13" }).success, false);
  assert.equal(findFirstAvailableFlightInput.safeParse({ month: "2026-00" }).success, false);
});

test("issue #68: find_first_available_flight rejects month 2026-13 instead of searching 2027-01", async () => {
  const emptyDb = { query: async () => ({ rows: [] }) } as never;
  const findFirst = createFlightTools(emptyDb).find((t: ToolDef) => t.name === "find_first_available_flight")!;
  // The tool's zod parse now rejects the invalid month (the agent loop's
  // resolveToolCall turns this into a per-tool error via safeParse).
  await assert.rejects(() => findFirst.run({ month: "2026-13" } as never, { userRef: "u1" } as never));
});

test("issue #67: search_flexible_prices returns empty days instead of throwing when nothing is available", async () => {
  const flightRow = {
    id: "f1", flight_no: "BA1", origin: "LHR", destination: "LIS",
    departs_at: "2026-12-03T10:00:00.000Z", arrives_at: "2026-12-03T12:00:00.000Z",
    base_price: 100, airline_code: "BA", on_time_pct: 90,
  };
  const noSeatsDb = {
    query: async (sql: string) => {
      if (sql.includes("FROM flight")) return { rows: [flightRow] };
      if (sql.toLowerCase().includes("seat")) return { rows: [] };
      if (sql.toLowerCase().includes("airport")) {
        return {
          rows: [
            { iata: "LHR", name: "Heathrow", city: "London", country: "UK", tags: "" },
            { iata: "LIS", name: "Humberto Delgado", city: "Lisbon", country: "PT", tags: "" },
          ],
        };
      }
      return { rows: [] };
    },
  } as never;
  const flex = createFlightTools(noSeatsDb).find((t: ToolDef) => t.name === "search_flexible_prices")!;
  const res = (await flex.run(
    { origin: "LHR", destination: "LIS", from_date: "2026-12-01", days: 7 } as never,
    { userRef: "u1" } as never,
  )) as { days: unknown[]; cheapest_day: unknown };
  assert.deepEqual(res.days, []);
  assert.equal(res.cheapest_day, null);
});

test("issue #69: assembleChat turns malformed tool-call args into an error, not a SyntaxError", () => {
  const res = assembleChat([
    {
      message: {
        role: "assistant",
        content: "",
        tool_calls: [{ index: 0, id: "c1", function: { name: "search_flights", arguments: '{"origin": "LHR", ' } }],
      },
    },
  ]);
  assert.equal(res.message.tool_calls.length, 1);
  assert.deepEqual(res.message.tool_calls[0]!.function.arguments, {});
});

test("issue #70: predictFromHistory emits null (not NaN) for an empty weekend group", () => {
  const weekdayOnly: HistoryPoint[] = [
    { date: "2026-12-01", min_price: 100, weekday: 1 },
    { date: "2026-12-02", min_price: 120, weekday: 2 },
  ];
  const { stats } = predictFromHistory(weekdayOnly, { currentMin: 90 });
  assert.equal(stats!.weekend_avg, null);
  assert.equal(JSON.stringify(stats!.weekend_avg), "null");
});
