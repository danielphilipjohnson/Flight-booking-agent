import assert from "node:assert/strict";
import { resolveAirports, type AirportRowLite } from "../agent/airports.ts";
import { addDays, dateWindow, hhmmUtc, isoDay, parseHhmm, parseIsoDate } from "../agent/dates.ts";
import { createFlightTools } from "../tools/flights.ts";
import { buildSeatMap, computePairs, seatLetter, seatPosition, seatRow, type SeatMapSeat } from "../tools/seatMap.ts";
import { formatWatchAlerts, watchFires, type WatchRow } from "../tools/watches.ts";
import { predictFromHistory, type HistoryPoint } from "../tools/predict.ts";
import { searchFlightsInput, searchFlexiblePricesInput, searchAnywhereInput, searchInspirationInput, filterOffersInput, getFlightDetailsInput, getSeatMapInput } from "../tools/schemas.ts";
import type { ToolDef } from "../tools/schemas.ts";

let passed = 0;
function ok(condition: boolean, label: string): void {
  assert.ok(condition, label);
  passed += 1;
  console.log(`ok ${passed} - ${label}`);
}

const AIRPORTS: (AirportRowLite & { tags: string })[] = [
  { iata: "LHR", name: "Heathrow", city: "London", country: "United Kingdom", tags: "city" },
  { iata: "LGW", name: "Gatwick", city: "London", country: "United Kingdom", tags: "city" },
  { iata: "MAN", name: "Manchester", city: "Manchester", country: "United Kingdom", tags: "city" },
  { iata: "LIS", name: "Humberto Delgado", city: "Lisbon", country: "Portugal", tags: "beach,city" },
];

console.log("\n# airport resolution");
const london = resolveAirports("London", AIRPORTS);
ok(london.exact.length === 0 && london.candidates.length === 2, "multi-airport city yields 2 candidates");
ok(resolveAirports("LHR", AIRPORTS).exact.length === 1, "exact IATA match");
ok(resolveAirports("lhr", AIRPORTS).exact.length === 1, "case-insensitive IATA match");
ok(resolveAirports("Portugal", AIRPORTS).candidates.length === 1, "country match");
ok(resolveAirports("Japan", AIRPORTS).candidates.length === 0, "unknown place yields no candidates");

console.log("\n# dates");
ok(parseIsoDate("2026-12-01") !== null, "valid ISO date parses");
ok(parseIsoDate("2026-13-01") === null, "invalid month rejected");
ok(parseIsoDate("2026-02-30") === null, "impossible calendar date rejected (no rollover)");
ok(parseHhmm("07:30") === 450, "HH:MM parses to minutes");
ok(parseHhmm("25:00") === null, "invalid hour rejected");
ok(addDays("2026-12-01", 3) === "2026-12-04", "addDays adds calendar days");
ok(isoDay(new Date("2026-12-01T23:30:00Z")) === "2026-12-01", "isoDay stays in UTC");
ok(hhmmUtc(new Date("2026-12-01T07:05:00Z")) === "07:05", "hhmmUtc formats padded");

console.log("\n# date windows");
const window7 = dateWindow("2026-12-01", 7);
ok(window7.to === "2026-12-07", "7-day window ends on the 7th day");
ok((window7.end.getTime() - window7.start.getTime()) / 86_400_000 === 7, "window spans exactly the requested days");

console.log("\n# tool schemas");
const stubDb = { query: async () => ({ rows: [] }) } as never;
const tools: ToolDef[] = createFlightTools(stubDb);
ok(tools.length === 11, "eleven flight tools registered");
const byName = new Map(tools.map((t) => [t.name, t]));
ok(
  ["search_flights", "search_multi_city", "find_first_available_flight", "get_flight_details", "list_available_seats", "get_seat_map", "search_flexible_prices", "search_anywhere", "search_inspiration", "filter_offers", "list_my_bookings"].every(
    (n) => byName.has(n),
  ),
  "tool names cover the funnel-top feature set",
);
ok(byName.get("list_my_bookings")!.toOllamaSchema().function.name === "list_my_bookings", "ollama schemas carry tool names");
ok(byName.get("get_seat_map")!.returnsCard === true, "get_seat_map is flagged returnsCard so its payload streams to the UI");
ok(!byName.get("search_flights")!.returnsCard, "plain tools do not stream payloads");

const search = byName.get("search_flights")!.schema.safeParse({ origin: "London", destination: "Lisbon", date: "2026-12-01" });
ok(search.success, "search_flights accepts a one-way search");
const roundTrip = searchFlightsInput.safeParse({ origin: "London", destination: "Lisbon", date: "2026-12-01", return_date: "2026-12-08" });
ok(roundTrip.success, "round-trip return_date accepted");
ok(!searchFlightsInput.safeParse({ origin: "LHR", destination: "LIS", date: "tomorrow" }).success, "fuzzy date rejected");
ok(!searchFlightsInput.safeParse({ origin: "LHR", destination: "LIS", date: "2026-12-01", return_date: "soon" }).success, "fuzzy return_date rejected");

ok(!searchFlexiblePricesInput.safeParse({ origin: "LHR", destination: "LIS" }).success, "search_flexible_prices requires from_date");
ok(searchFlexiblePricesInput.safeParse({ origin: "LHR", destination: "LIS", from_date: "2026-12-01" }).success, "search_flexible_prices defaults apply");
ok(!searchAnywhereInput.safeParse({ origin: "LHR", days: 40 }).success, "search_anywhere caps window at 14 days");
ok(searchInspirationInput.safeParse({ origin: "LHR", theme: "warm" }).success, "search_inspiration accepts theme synonyms");
ok(!searchInspirationInput.safeParse({ origin: "LHR" }).success, "search_inspiration requires a theme");
ok(!getFlightDetailsInput.safeParse({ flight_id: "not-a-uuid" }).success, "get_flight_details rejects non-uuid ids");
ok(filterOffersInput.safeParse({}).success, "filter_offers accepts empty filters");
ok(!filterOffersInput.safeParse({ depart_after: "25:00" }).success, "filter_offers rejects invalid times");
ok(filterOffersInput.safeParse({ leg: "return" }).success, "filter_offers accepts leg: return");
ok(!filterOffersInput.safeParse({ leg: "both" }).success, "filter_offers rejects unknown legs");
ok(getSeatMapInput.safeParse({ flight_id: "not-a-uuid" }).success === false, "get_seat_map rejects non-uuid ids");
ok(getSeatMapInput.safeParse({ flight_id: "5f0d2c3e-1a2b-4c3d-8e4f-5a6b7c8d9e0f", class: "economy" }).success, "get_seat_map accepts class filter");

console.log("\n# seat map payload builder");
ok(seatPosition("A") === "window" && seatPosition("F") === "window", "A/F are windows");
ok(seatPosition("C") === "aisle" && seatPosition("D") === "aisle", "C/D are aisle");
ok(seatPosition("B") === "middle" && seatPosition("E") === "middle", "B/E are middle");
ok(seatRow("12F") === 12 && seatLetter("12F") === "F", "seat_no splits into row + letter");
const mapFlight = {
  id: "f1",
  flight_no: "FF104",
  origin: "LHR",
  destination: "LIS",
  departs_at: "2026-11-27T09:40:00.000Z",
  airline_code: "FF",
  airline_name: "FlyFast",
};
const mapRows = [
  { seat_no: "1A", class: "business", price: "296.44", fare_brand: "flex", status: "booked" },
  { seat_no: "3A", class: "economy", price: "79.88", fare_brand: "standard", status: "available" },
  { seat_no: "3C", class: "economy", price: "70.25", fare_brand: "standard", status: "available" },
  { seat_no: "3D", class: "economy", price: "68.54", fare_brand: "basic", status: "available" },
  { seat_no: "3F", class: "economy", price: "74.30", fare_brand: "standard", status: "held", hold_expires_at: "2026-11-27T13:00:00.000Z" },
  { seat_no: "4B", class: "economy", price: "90.00", fare_brand: "standard", status: "available" },
];
const map = buildSeatMap({ flight: mapFlight, seatRows: mapRows, cabin: null });
ok(map.kind === "seat_map" && map.flight_no === "FF104" && map.date === "2026-11-27", "payload carries kind + flight header + UTC date");
ok(map.currency === "EUR" && map.letters.join(",") === "A,B,C,D,F", "letters derived from seats present");
ok(map.rows[0] === 1 && map.rows[1] === 4, "row bounds derived from seats present");
ok(map.seats.length === 6, "all seats kept incl. booked/held (gaps render as ✕ in the UI)");
ok(map.seats.every((s) => ["window", "aisle", "middle"].includes(s.position)), "every seat gets a position");
ok(map.seats.find((s) => s.seat_no === "3F")!.hold_expires_at === "2026-11-27T13:00:00.000Z", "held seats carry hold_expires_at");
ok(map.computed.available === 4, "available counts only status=available");
ok(map.computed.min_price === 68.54, "min_price is over available seats only");
ok(map.computed.cheapest_overall?.seat_no === "3D" && map.computed.cheapest_overall.position === "aisle", "cheapest overall picked from available");
ok(map.computed.cheapest_window?.seat_no === "3A", "cheapest window picked among window seats");
ok(map.computed.cheapest_aisle?.seat_no === "3D", "cheapest aisle picked among aisle seats");
ok(map.seats[0]!.seat_no === "1A", "seats sorted by row then letter");
const bizOnly = buildSeatMap({ flight: mapFlight, seatRows: mapRows.filter((r) => r.class === "business"), cabin: "business" });
ok(bizOnly.seats.length === 1 && bizOnly.cabin === "business" && bizOnly.computed.available === 0 && bizOnly.computed.min_price === null, "cabin filter narrows the map; sold-out cabin -> null picks");
const badHold = buildSeatMap({
  flight: mapFlight,
  seatRows: [{ seat_no: "3A", class: "economy", price: "70.00", fare_brand: "standard", status: "held", hold_expires_at: "not-a-date" }],
  cabin: null,
});
ok(badHold.seats[0]!.hold_expires_at === undefined, "malformed hold_expires_at is omitted instead of throwing (#47)");
const dateHold = buildSeatMap({
  flight: mapFlight,
  seatRows: [{ seat_no: "3A", class: "economy", price: "70.00", fare_brand: "standard", status: "held", hold_expires_at: new Date("2026-11-27T13:00:00.000Z") }],
  cabin: null,
});
ok(dateHold.seats[0]!.hold_expires_at === "2026-11-27T13:00:00.000Z", "Date hold_expires_at normalizes to ISO");

console.log("\n# price watch evaluation (pure)");
const watch: WatchRow = { id: "w1", origin: "LHR", destination: "LIS", month: "2026-12", threshold_eur: 80 };
ok(watchFires(watch, 79.99) === true, "fires when min is at/below threshold");
ok(watchFires(watch, 80) === true, "threshold is inclusive (at threshold fires)");
ok(watchFires(watch, 80.01) === false, "above threshold does not fire");
ok(watchFires(watch, null) === false, "no availability -> no fire, no crash");
ok(formatWatchAlerts([]) === "", "no alerts -> empty prompt section");
const alertText = formatWatchAlerts([{ watch, current_min: 68.54 }]);
ok(alertText.includes("Price-watch alerts") && alertText.includes("LHR → LIS") && alertText.includes("2026-12") && alertText.includes("€68.54") && alertText.includes("€80.00"), "alert section names route, month, current min and threshold");
console.log("\n# price prediction heuristic (pure, S53-S54)");
// 28 synthetic days: weekdays 100, Fri 112, Sat 118, Sun 114 (2026-11-01 is a Sunday)
const histPoints: HistoryPoint[] = [];
for (let i = 0; i < 28; i++) {
  const d = new Date(Date.UTC(2026, 10, 1 + i));
  const wd = d.getUTCDay();
  const price = wd === 5 ? 112 : wd === 6 ? 118 : wd === 0 ? 114 : 100;
  histPoints.push({ date: d.toISOString().slice(0, 10), min_price: price, weekday: wd });
}
const avg = histPoints.reduce((a, p) => a + p.min_price, 0) / histPoints.length;
ok(Math.abs(avg - 106.29) < 0.1, `synthetic average ~106.29 (got ${avg.toFixed(2)})`);
const bookNow = predictFromHistory(histPoints, { currentMin: 90 });
ok(bookNow.stats !== null && bookNow.prediction?.verdict === "book_now", "current min 5%+ below average -> book_now");
ok(bookNow.prediction!.heuristic === true && bookNow.prediction!.reasoning.includes("€90.00"), "verdict labelled heuristic with the numbers cited");
const sat = predictFromHistory(histPoints, { targetDate: "2026-11-28", currentMin: 110 });
ok(sat.prediction?.verdict === "pricier_day" && sat.prediction.reasoning.includes("Sat"), "Saturday target flags pricier_day with weekday cited");
const mon = predictFromHistory(histPoints, { targetDate: "2026-11-30", currentMin: 110 });
ok(mon.prediction?.verdict === "no_strong_signal", "plain weekday target -> no_strong_signal");
const empty = predictFromHistory([], { currentMin: 100 });
ok(empty.stats === null && empty.prediction === null, "empty history -> nulls, no crash");
ok(bookNow.stats!.weekend_avg! > bookNow.stats!.weekday_only_avg!, "weekend average exceeds weekday average in stats");
console.log("\n# computePairs — 'for 2 together' (Phase 4)");
const pairSeat = (seat_no: string, price: number, status: SeatMapSeat["status"] = "available"): SeatMapSeat => ({
  seat_no,
  class: "economy",
  price,
  fare_brand: "basic",
  status,
  position: seatPosition(seatLetter(seat_no)),
});
const pairSeats: SeatMapSeat[] = [
  pairSeat("5A", 70), pairSeat("5B", 71), pairSeat("5C", 72), // left side row 5
  pairSeat("5D", 68), pairSeat("5E", 69), pairSeat("5F", 90), // right side row 5
  pairSeat("9A", 80), pairSeat("9B", 81), pairSeat("9C", 73, "booked"), // C booked -> no B-C pair
  pairSeat("9D", 82), pairSeat("9E", 83), pairSeat("9F", 84, "held"), // F held -> no E-F pair
];
const pairs = computePairs(pairSeats);
ok(pairs.every((p) => p.seats[0]!.replace(/\d+$/, "") !== "C" || p.seats[1]!.replace(/\d+$/, "") !== "D"), "C-D across the aisle is never paired");
ok(pairs.some((p) => p.row === 5 && p.seats.join("+") === "5D+5E" && p.combined_price === 137 && p.pair_type === "aisle+middle"), "cheapest pair first with combined price and type");
ok(pairs.find((p) => p.seats.join("+") === "5A+5B") !== undefined, "window+middle pair present");
ok(!pairs.some((p) => p.seats.includes("9C") || p.seats.includes("9F")), "booked/held seats never appear in pairs");
ok(pairs[0]!.combined_price <= pairs[pairs.length - 1]!.combined_price, "pairs sorted by combined price");
ok(computePairs([]).length === 0, "empty -> no pairs");
const manyPairs = computePairs(
  Array.from({ length: 12 }, (_, r) => [pairSeat(`${r + 1}A`, 50 + r), pairSeat(`${r + 1}B`, 50 + r)]).flat(),
);
ok(manyPairs.length <= 10, "pairs capped at MAX_PAIRS");

console.log(`\nall ${passed} unit checks passed`);
