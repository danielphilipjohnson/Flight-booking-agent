import assert from "node:assert/strict";
import { addDays, dateWindow } from "../agent/dates.ts";
import { assembleChat } from "../agent/ollama.ts";
import { createFlightTools } from "../tools/flights.ts";
import { predictFromHistory, type HistoryPoint } from "../tools/predict.ts";
import { findFirstAvailableFlightInput, searchFlexiblePricesInput } from "../tools/schemas.ts";
import type { ToolDef } from "../tools/schemas.ts";

/**
 * Regression tests for the bugs tracked in issues #66-#70 (fixed).
 * The red demo versions live in bug-demo.test.ts; these assert the fixed
 * behavior and are wired into `npm test`.
 */

let passed = 0;
function ok(condition: boolean, label: string): void {
  assert.ok(condition, label);
  passed += 1;
  console.log(`ok ${passed} - ${label}`);
}

function throwsWith(fn: () => unknown, ctor: string, label: string): void {
  try {
    fn();
  } catch (err) {
    ok((err as Error).constructor.name === ctor, label);
    return;
  }
  assert.fail(`${label} — expected ${ctor} but nothing was thrown`);
}

async function rejectsWith(fn: () => Promise<unknown>, label: string): Promise<void> {
  try {
    await fn();
  } catch {
    ok(true, label);
    return;
  }
  assert.fail(`${label} — expected a rejection but the call succeeded`);
}

console.log("\n# issue #66: impossible calendar dates are rejected, never rolled over");
ok(!searchFlexiblePricesInput.safeParse({ origin: "LHR", destination: "LIS", from_date: "2026-02-30" }).success, "schema rejects 2026-02-30");
ok(searchFlexiblePricesInput.safeParse({ origin: "LHR", destination: "LIS", from_date: "2026-12-01" }).success, "schema still accepts real dates");
throwsWith(() => addDays("2026-02-30", 1), "RangeError", "addDays('2026-02-30') throws RangeError instead of returning 2026-03-03");
throwsWith(() => dateWindow("2026-02-30", 7), "RangeError", "dateWindow('2026-02-30', 7) throws RangeError");
ok(addDays("2026-12-01", 3) === "2026-12-04", "addDays still adds calendar days for valid dates");

console.log("\n# issue #68: invalid months are rejected");
ok(!findFirstAvailableFlightInput.safeParse({ month: "2026-13" }).success, "schema rejects month 2026-13");
ok(!findFirstAvailableFlightInput.safeParse({ month: "2026-00" }).success, "schema rejects month 2026-00");
ok(findFirstAvailableFlightInput.safeParse({ month: "2026-12" }).success, "schema still accepts real months");
const emptyDb = { query: async () => ({ rows: [] }) } as never;
const findFirst = createFlightTools(emptyDb).find((t: ToolDef) => t.name === "find_first_available_flight")!;
await rejectsWith(
  () => findFirst.run({ month: "2026-13" } as never, { userRef: "u1" } as never),
  "find_first_available_flight rejects month 2026-13 instead of searching 2027-01",
);

console.log("\n# issue #67: search_flexible_prices returns empty days when nothing is available");
const flightRow = {
  id: "f1",
  flight_no: "BA1",
  origin: "LHR",
  destination: "LIS",
  departs_at: "2026-12-03T10:00:00.000Z",
  arrives_at: "2026-12-03T12:00:00.000Z",
  base_price: 100,
  airline_code: "BA",
  on_time_pct: 90,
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
const flexRes = (await flex.run(
  { origin: "LHR", destination: "LIS", from_date: "2026-12-01", days: 7 } as never,
  { userRef: "u1" } as never,
)) as { days: unknown[]; cheapest_day: unknown };
ok(Array.isArray(flexRes.days) && flexRes.days.length === 0 && flexRes.cheapest_day === null, "sold-out window returns { days: [], cheapest_day: null } instead of throwing TypeError");

console.log("\n# issue #69: malformed tool-call args become an empty-args call, not a SyntaxError");
const assembled = assembleChat([
  {
    message: {
      role: "assistant",
      content: "",
      tool_calls: [{ index: 0, id: "c1", function: { name: "search_flights", arguments: '{"origin": "LHR", ' } }],
    },
  },
]);
ok(assembled.message.tool_calls.length === 1, "malformed args fragment still yields one tool call");
ok(Object.keys(assembled.message.tool_calls[0]!.function.arguments).length === 0, "malformed args parse to {} so zod rejects them downstream instead of crashing the loop");

console.log("\n# issue #70: empty weekday/weekend groups yield null, not NaN");
const weekdayOnly: HistoryPoint[] = [
  { date: "2026-12-01", min_price: 100, weekday: 1 },
  { date: "2026-12-02", min_price: 120, weekday: 2 },
  { date: "2026-12-03", min_price: 110, weekday: 3 },
];
const p1 = predictFromHistory(weekdayOnly, { currentMin: 90 });
ok(p1.stats!.weekend_avg === null, "weekend_avg is null for weekday-only history");
ok(JSON.stringify(p1.stats!.weekend_avg) === "null", "null serializes explicitly as null (not NaN)");
const weekendOnly: HistoryPoint[] = [
  { date: "2026-12-05", min_price: 100, weekday: 5 },
  { date: "2026-12-06", min_price: 120, weekday: 6 },
];
const p2 = predictFromHistory(weekendOnly, { currentMin: 90 });
ok(p2.stats!.weekday_only_avg === null, "weekday_only_avg is null for weekend-only history");

console.log(`\n${passed} regression assertions passed`);
