import assert from "node:assert/strict";
import { FIXED_NOW, loadSchemaSql, seededQueryable, sqliteDb, toQueryable } from "./fixtures.ts";
import { generateDataset, uuidFor } from "../seed/generate.ts";
import { createFlightTools, pinnedOfferCount, releaseExpiredHolds } from "../tools/flights.ts";
import { createWatchTools, evaluatePriceWatches } from "../tools/watches.ts";
import { createPredictionTools } from "../tools/predict.ts";
import {
  findFirstAvailableFlightInput,
  searchFlightsInput,
  searchMultiCityInput,
  type ToolDef,
} from "../tools/schemas.ts";

let passed = 0;
function ok(condition: boolean, label: string): void {
  assert.ok(condition, label);
  passed += 1;
  console.log(`ok ${passed} - ${label}`);
}

const { data, q } = await seededQueryable();
const tools: ToolDef[] = [...createFlightTools(q), ...createWatchTools(q), ...createPredictionTools(q)];
const byName = (name: string) => tools.find((t) => t.name === name)!;
const ctx = { userRef: "ava" };

console.log("\n# search_flights");
const tomorrow = "2026-11-21";
const search = (await byName("search_flights").run({ origin: "LHR", destination: "LIS", date: tomorrow } as never, ctx)) as { results: { flight_id: string; flight_no: string; departs_at: string }[] };
ok(search.results.length === 3, "LHR->LIS on day+1 returns the 3 daily waves");
ok(search.results.every((r) => r.flight_id && r.flight_no && r.departs_at), "results carry flight_id, flight_no, departs_at only");
ok(
  search.results.every((r, i, arr) => i === 0 || arr[i - 1]!.departs_at <= r.departs_at),
  "results ordered by departure",
);
const citySearch = (await byName("search_flights").run({ origin: "London", destination: "Lisbon", date: tomorrow } as never, ctx)) as typeof search;
ok(citySearch.results.length === 3 && citySearch.results.every((r) => r.flight_no.startsWith("FF1")), "city names resolve via airport table (London -> LHR route)");
const noRoute = (await byName("search_flights").run({ origin: "LHR", destination: "Tokyo", date: tomorrow } as never, ctx)) as typeof search & {
  resolved: { origin: string[]; destination: string[] };
  note: string;
};
ok(noRoute.results.length === 0, "unknown destination -> graceful empty results");
ok(noRoute.resolved.origin.includes("LHR") && noRoute.resolved.destination.length === 0, "empty result carries resolved codes so the model can tell unknown place from no service");
ok(noRoute.note.includes("Tokyo"), "unresolved place reports which place matched nothing");
ok(!searchFlightsInput.safeParse({ origin: "LHR", destination: "LIS", date: "tomorrow" }).success, "Zod rejects non-ISO dates");

console.log("\n# round trips + pinned legs");
const sessionCtx = { userRef: "ava", sessionId: "harness-session" };
const day2 = "2026-11-22";
const roundTrip = (await byName("search_flights").run({ origin: "LHR", destination: "LIS", date: tomorrow, return_date: day2 } as never, sessionCtx)) as typeof search & {
  return_results: typeof search.results;
  round_trip_total_from: number;
};
ok(roundTrip.results.length === 3 && roundTrip.return_results.length === 3, "round trip returns both legs");
ok(pinnedOfferCount("harness-session") === 6, "round trip pins both legs");
const filterDef = byName("filter_offers");
const returnLeg = (await filterDef.run({ leg: "return", sort: "cheapest" } as never, sessionCtx)) as {
  results: { flight_id: string; leg: string }[];
  filters: { leg: string };
};
ok(returnLeg.results.every((r) => roundTrip.return_results.some((ret) => ret.flight_id === r.flight_id)), "filter_offers leg:return only sees return-leg pins");
ok(returnLeg.results.every((r) => r.leg === "return") && returnLeg.filters.leg === "return", "filtered return results are tagged leg:return");
const outboundLeg = (await filterDef.run({ sort: "fastest" } as never, sessionCtx)) as typeof returnLeg;
ok(outboundLeg.results.every((r) => roundTrip.results.some((out) => out.flight_id === r.flight_id)), "filter_offers defaults to the outbound leg");
const emptySearch = (await byName("search_flights").run({ origin: "LHR", destination: "LIS", date: "2026-12-15" } as never, sessionCtx)) as typeof search & {
  resolved: { origin: string[]; destination: string[] };
  note?: string;
};
ok(emptySearch.results.length === 0 && emptySearch.resolved.origin.length > 0, "no service that date -> empty results with resolved codes");
ok(emptySearch.note === undefined, "resolved route without service gets no unknown-place note");
ok(pinnedOfferCount("harness-session") === 0, "empty search clears the stale pin");
const afterClear = (await filterDef.run({} as never, sessionCtx)) as { error?: string };
ok(afterClear.error !== undefined, "filter_offers after an empty search reports no recent search");

console.log("\n# find_first_available_flight");
const first = (await byName("find_first_available_flight").run(
  { origin: "LHR", destination: "LIS", month: "2026-11" } as never,
  ctx,
)) as {
  results: {
    flight_id: string;
    flight_no: string;
    departs_at: string;
    available_seat_count: number;
    example_seats: { seat_no: string }[];
  }[];
  searched: { from: string; to: string };
};
ok(first.results.length === 1, "month range returns exactly one first available flight");
ok(first.results[0]!.flight_no === "FF101", "first available flight is the earliest departure in the month");
ok(first.results[0]!.departs_at.startsWith("2026-11-20"), "first flight is on the first seeded day of the month");
ok(first.results[0]!.available_seat_count > 0 && first.results[0]!.example_seats.length > 0, "result includes seat availability and examples");
ok(first.searched.from === "2026-11-01" && first.searched.to === "2026-11-30", "month expands to inclusive UTC bounds");
const firstAnyRoute = (await byName("find_first_available_flight").run(
  { month: "2026-11" } as never,
  ctx,
)) as typeof first;
ok(firstAnyRoute.results.length === 1, "omitting origin/destination searches every route");
ok(
  firstAnyRoute.results[0]!.departs_at <= first.results[0]!.departs_at,
  "all-route search returns a flight at least as early as the single-route search",
);
const incomplete = (await byName("find_first_available_flight").run(
  { origin: "LHR", month: "2026-11" } as never,
  ctx,
)) as { error?: string };
ok(typeof incomplete.error === "string", "half-specified route is an error, not a silent guess");
const firstBusiness = (await byName("find_first_available_flight").run(
  { origin: "LHR", destination: "LIS", month: "2026-11", class: "business" } as never,
  ctx,
)) as typeof first;
ok(firstBusiness.results[0]?.flight_no === "FF101", "business filter finds the first flight with a business seat");
const noFirst = (await byName("find_first_available_flight").run(
  { origin: "LHR", destination: "Tokyo", month: "2026-11" } as never,
  ctx,
)) as typeof first;
ok(noFirst.results.length === 0, "unknown route returns graceful empty results");
ok(!findFirstAvailableFlightInput.safeParse({ origin: "LHR", destination: "LIS", month: "2026-11-21" }).success, "Zod rejects a date instead of a month");

console.log("\n# get_flight_details");
const flightId = search.results[0]!.flight_id;
const details = (await byName("get_flight_details").run({ flight_id: flightId } as never, ctx)) as {
  flight_no: string; seat_summary: { class: string; status: string; n: number }[];
};
ok(details.flight_no === search.results[0]!.flight_no, "details match the searched flight");
ok(details.seat_summary.reduce((sum, s) => sum + s.n, 0) === 72, "seat_summary counts all 72 seats");
const missing = (await byName("get_flight_details").run({ flight_id: uuidFor("nope") } as never, ctx)) as { error: string };
ok(typeof missing.error === "string", "unknown flight_id -> error result, not a crash");

console.log("\n# list_available_seats");
const selloutId = data.flights.find((f) => f.flight_no === data.selloutFlightNo)!.id;
const seats = (await byName("list_available_seats").run({ flight_id: selloutId } as never, ctx)) as { available_seats: { seat_no: string }[] };
ok(
  seats.available_seats.map((s) => s.seat_no).join(",") === "7D,12C,12F",
  "sellout flight lists exactly {7D,12C,12F}, numerically sorted",
);
const biz = (await byName("list_available_seats").run({ flight_id: selloutId, class: "business" } as never, ctx)) as typeof seats;
ok(biz.available_seats.length === 0, "class filter: sellout business cabin is full");

console.log("\n# get_seat_map (structured card payload)");
const seatMap = (await byName("get_seat_map").run({ flight_id: selloutId } as never, ctx)) as {
  kind: string;
  flight_id: string;
  flight_no: string;
  origin: string;
  destination: string;
  date: string;
  currency: string;
  cabin: string | null;
  letters: string[];
  rows: [number, number];
  seats: { seat_no: string; status: string; position: string; price: number; class: string }[];
  computed: {
    available: number;
    min_price: number | null;
    cheapest_overall: { seat_no: string; price: number } | null;
    cheapest_window: { seat_no: string; price: number } | null;
    cheapest_aisle: { seat_no: string; price: number } | null;
    pairs: { row: number; seats: [string, string]; combined_price: number; pair_type: string }[];
  };
};
ok(seatMap.kind === "seat_map" && seatMap.flight_no === data.selloutFlightNo, "payload is a seat_map for the requested flight");
ok(seatMap.seats.length === 72, "map keeps all 72 seats (12 rows x A-F), not just available ones");
ok(seatMap.letters.join("") === "ABCDEF" && seatMap.rows[0] === 1 && seatMap.rows[1] === 12, "grid bounds are rows 1-12, letters A-F");
ok(seatMap.seats.filter((s) => s.status === "available").map((s) => s.seat_no).sort().join(",") === "12C,12F,7D", "available seats match list_available_seats");
ok(seatMap.seats.some((s) => s.status === "booked"), "booked seats stay in the map (UI renders ✕)");
ok(seatMap.seats.every((s) => ["window", "aisle", "middle"].includes(s.position)), "every seat carries a position");
ok(seatMap.seats.find((s) => s.seat_no === "7D")!.position === "aisle" && seatMap.seats.find((s) => s.seat_no === "12C")!.position === "aisle", "C/D seats are aisle");
ok(seatMap.seats.find((s) => s.seat_no === "1A")!.position === "window", "A seats are window");
ok(seatMap.computed.available === 3, "computed.available counts available seats");
const availPrices = seatMap.seats.filter((s) => s.status === "available").map((s) => s.price);
ok(seatMap.computed.min_price === Math.min(...availPrices), "computed.min_price is the cheapest available price");
ok(seatMap.computed.cheapest_overall !== null && seatMap.computed.cheapest_overall.price === seatMap.computed.min_price, "cheapest_overall matches min_price");
ok(seatMap.computed.cheapest_window === null || ["A", "F"].includes(seatMap.computed.cheapest_window.seat_no.slice(-1)), "cheapest_window is a window seat or null");
ok(
  seatMap.computed.cheapest_aisle === null ||
    seatMap.seats.find((s) => s.seat_no === seatMap.computed.cheapest_aisle!.seat_no)!.position === "aisle",
  "cheapest_aisle is an aisle seat or null",
);
const bizMap = (await byName("get_seat_map").run({ flight_id: selloutId, class: "business" } as never, ctx)) as typeof seatMap;
ok(bizMap.cabin === "business" && bizMap.seats.length === 12 && bizMap.seats.every((s) => s.class === "business"), "class filter returns one cabin only");
ok(bizMap.computed.available === 0 && bizMap.computed.cheapest_overall === null, "sold-out cabin -> zero available, null picks");
const missingMap = (await byName("get_seat_map").run({ flight_id: uuidFor("nope") } as never, ctx)) as { error: string };
ok(typeof missingMap.error === "string" && missingMap.error.includes("no flight"), "unknown flight_id -> clean error, no payload");
ok(Array.isArray(seatMap.computed.pairs), "payload carries computed.pairs for the 'for 2 together' view");
ok(seatMap.computed.pairs.every((p) => p.seats.length === 2 && p.seats[0]!.slice(1) !== undefined), "pairs are seat pairs");
ok(
  seatMap.computed.pairs.every((p) => {
    const [a, b] = p.seats;
    const la = a!.replace(/^\d+/, "");
    const lb = b!.replace(/^\d+/, "");
    return !((la === "C" && lb === "D") || (la === "D" && lb === "C"));
  }),
  "no pair crosses the aisle (C-D)",
);
ok(
  seatMap.computed.pairs.every((p) => {
    const seats = seatMap.seats.filter((s) => p.seats.includes(s.seat_no));
    return seats.length === 2 && seats.every((s) => s.status === "available");
  }),
  "pairs contain only available seats",
);

console.log("\n# price watches (S51-S52): track_price / list_price_watches / remove_price_watch");
const avaWatchCtx = { userRef: "ava", sessionId: "watch-session" };
const watch1 = (await byName("track_price").run(
  { origin: "LHR", destination: "Lisbon", threshold_eur: 10000, month: "2026-11" } as never,
  avaWatchCtx,
)) as { watch_id: string; origin: string; destination: string; current_min: number | null; already_at_or_below_threshold: boolean };
ok(watch1.origin === "LHR" && watch1.destination === "LIS", "watch stores resolved IATA codes");
ok(watch1.current_min !== null && watch1.current_min > 0, "current route min computed at watch time");
ok(watch1.already_at_or_below_threshold === true, "huge threshold fires immediately");
const watch2 = (await byName("track_price").run(
  { origin: "LHR", destination: "LIS", threshold_eur: 1 } as never,
  avaWatchCtx,
)) as typeof watch1;
ok(watch2.already_at_or_below_threshold === false, "€1 threshold does not fire (min price is higher)");
const badWatch = (await byName("track_price").run(
  { origin: "LHR", destination: "Tokyo", threshold_eur: 100 } as never,
  avaWatchCtx,
)) as { error?: string };
ok(typeof badWatch.error === "string" && badWatch.error.includes("Tokyo"), "unknown place -> clean error, no watch written");
const watches = (await byName("list_price_watches").run({} as never, avaWatchCtx)) as {
  watches: { watch_id: string; threshold_eur: number; current_min: number | null; triggered: boolean }[];
};
ok(watches.watches.length === 2, "ava sees her 2 active watches with current mins");
ok(watches.watches.find((w) => w.watch_id === watch1.watch_id)!.triggered === true, "fired watch flagged in list");
ok(watches.watches.find((w) => w.watch_id === watch2.watch_id)!.triggered === false, "unfired watch not flagged");
const benSees = (await byName("list_price_watches").run({} as never, { userRef: "ben" })) as typeof watches;
ok(benSees.watches.length === 0, "watches are session-scoped (ben sees none)");
const steal = (await byName("remove_price_watch").run({ watch_id: watch1.watch_id } as never, { userRef: "ben" })) as { error?: string };
ok(typeof steal.error === "string", "removing another user's watch refused in SQL");
const alerts = await evaluatePriceWatches(q, "ava");
ok(alerts.length === 1 && alerts[0]!.watch.id === watch1.watch_id && alerts[0]!.current_min <= 10000, "evaluatePriceWatches returns only fired watches with current min");
const removed = (await byName("remove_price_watch").run({ watch_id: watch1.watch_id } as never, avaWatchCtx)) as { removed?: boolean };
ok(removed.removed === true, "owner can remove her watch");
const afterRemove = (await byName("list_price_watches").run({} as never, avaWatchCtx)) as typeof watches;
ok(afterRemove.watches.length === 1, "removed watch disappears from the active list");
const alertsAfter = await evaluatePriceWatches(q, "ava");
ok(alertsAfter.length === 0, "no fired watches after removal");
console.log("\n# get_price_prediction (S53-S54)");
const pred = (await byName("get_price_prediction").run(
  { origin: "LHR", destination: "Lisbon" } as never,
  ctx,
)) as {
  origin: string;
  destination: string;
  target_date: string | null;
  window: { days: number; from: string; to: string };
  stats: { min: number; avg: number; max: number; weekday_avg: Record<string, number>; weekend_avg: number; weekday_only_avg: number };
  current_min: number | null;
  prediction: { verdict: string; heuristic: boolean; reasoning: string };
  note: string;
};
ok(pred.origin === "LHR" && pred.destination === "LIS", "prediction resolves city names to codes");
ok(pred.window.days === 28, "28 days of seeded demo history per route");
ok(pred.stats.min <= pred.stats.avg && pred.stats.avg <= pred.stats.max, "stats min <= avg <= max");
ok(typeof pred.stats.weekday_avg.Fri === "number" && typeof pred.stats.weekday_avg.Sat === "number", "weekday averages present (S54)");
ok(pred.stats.weekend_avg > pred.stats.weekday_only_avg, "seeded weekday pattern: weekends pricier than weekdays");
ok(pred.prediction.heuristic === true && pred.note.includes("heuristic"), "verdict explicitly labelled a heuristic over demo history");
ok(["book_now", "pricier_day", "no_strong_signal"].includes(pred.prediction.verdict), "verdict is one of the three honest outcomes");
const predTarget = (await byName("get_price_prediction").run(
  { origin: "LHR", destination: "LIS", date: "2026-11-28" } as never,
  ctx,
)) as typeof pred;
ok(predTarget.target_date === "2026-11-28", "target date echoed");
const predBad = (await byName("get_price_prediction").run(
  { origin: "LHR", destination: "Tokyo" } as never,
  ctx,
)) as { error?: string };
ok(typeof predBad.error === "string" && predBad.error.includes("Tokyo"), "unknown place -> clean error");
console.log("\n# search_multi_city (S19-S23)");
const mcCtx = { userRef: "ava", sessionId: "mc-session" };
const mc = (await byName("search_multi_city").run({
  legs: [
    { origin: "LHR", destination: "LIS", date: tomorrow },
    { origin: "LIS", destination: "LHR", date: day2 },
  ],
} as never, mcCtx)) as {
  legs: { leg: number; origin: string; destination: string; results: { flight_no: string }[]; min_price?: number; error?: string; empty_leg?: boolean; note?: string }[];
  total_from: number | null;
  note?: string;
};
ok(mc.legs.length === 2 && mc.legs.every((l) => l.results.length === 3), "2-leg itinerary returns the 3 daily waves per leg");
ok(typeof mc.total_from === "number" && mc.total_from > 0, "total_from sums the per-leg cheapest");
ok(mc.legs.every((l) => typeof l.min_price === "number"), "each leg carries its own min_price");
ok(pinnedOfferCount("mc-session") === 6, "multi-city search pins all legs to the session");
const mcBad = (await byName("search_multi_city").run({
  legs: [
    { origin: "LHR", destination: "LIS", date: tomorrow },
    { origin: "LIS", destination: "Barcelona", date: day2 },
  ],
} as never, mcCtx)) as typeof mc;
ok(mcBad.total_from === null, "S21: a failing leg nulls the total — no silent partial total");
ok(typeof mcBad.legs[1]!.error === "string" && mcBad.legs[1]!.error!.includes("No route connects"), "S21: nonexistent route leg reports which leg fails and why");
ok(typeof mcBad.note === "string", "top-level note tells the model to name the failing leg and suggest reordering");
const mcNoService = (await byName("search_multi_city").run({
  legs: [
    { origin: "LHR", destination: "LIS", date: "2026-12-15" },
    { origin: "LIS", destination: "LHR", date: day2 },
  ],
} as never, mcCtx)) as typeof mc;
ok(mcNoService.legs[0]!.empty_leg === true && mcNoService.legs[0]!.note!.includes("no service"), "route exists but no service that date -> empty_leg, distinct from no-route");
const mcUnknown = (await byName("search_multi_city").run({
  legs: [
    { origin: "LHR", destination: "Tokyo", date: tomorrow },
    { origin: "LIS", destination: "LHR", date: day2 },
  ],
} as never, mcCtx)) as typeof mc;
ok(typeof mcUnknown.legs[0]!.error === "string" && mcUnknown.legs[0]!.error!.includes("Tokyo"), "unknown place in a leg -> per-leg error naming the place");
ok(!searchMultiCityInput.safeParse({ legs: [{ origin: "LHR", destination: "LIS", date: "2026-11-21" }] }).success, "single-leg itinerary rejected (min 2 legs)");
ok(!searchMultiCityInput.safeParse({ legs: [{ origin: "LHR", destination: "LIS", date: "friday" }, { origin: "LIS", destination: "LHR", date: "2026-11-22" }] }).success, "bad leg date rejected");

console.log("\n# list_my_bookings (session-scoped)");
const avaBookings = (await byName("list_my_bookings").run({} as never, { userRef: "ava" })) as { bookings: { seat_no: string; flight_no: string; status: string }[] };
ok(avaBookings.bookings.length === 1 && avaBookings.bookings[0]!.seat_no === "4A", "ava sees exactly 1 active booking (cancelled excluded), seat 4A");
const benBookings = (await byName("list_my_bookings").run({} as never, { userRef: "ben" })) as typeof avaBookings;
ok(benBookings.bookings.length === 2, "ben sees 2 confirmed bookings");
const danBookings = (await byName("list_my_bookings").run({} as never, { userRef: "dan" })) as typeof avaBookings;
ok(danBookings.bookings.length === 0, "dan sees none — identity is injected from the session, not the model");

console.log("\n# releaseExpiredHolds (lazy expiry before availability reads)");
await q.query(
  "INSERT INTO booking (id, user_ref, status, passenger_name, created_at, hold_expires_at) VALUES (?, ?, ?, ?, ?, ?)",
  [uuidFor("booking:elena:expired"), "elena", "held", "Elena", "2026-11-20T10:00:00.000Z", "2099-01-01T00:00:00.000Z"],
);
await q.query("UPDATE seat SET status = 'held', hold_expires_at = ? WHERE flight_id = ? AND seat_no = '7D'", ["2099-01-01T00:00:00.000Z", selloutId]);
await q.query("INSERT INTO booking_seat (booking_id, flight_id, seat_no, active) VALUES (?, ?, ?, ?)", [uuidFor("booking:elena:expired"), selloutId, "7D", 1]);
const duringHold = (await byName("list_available_seats").run({ flight_id: selloutId } as never, ctx)) as typeof seats;
ok(duringHold.available_seats.length === 2, "while held, 7D disappears from available seats");
await q.query("UPDATE booking SET hold_expires_at = ? WHERE id = ?", ["2020-01-01T00:00:00.000Z", uuidFor("booking:elena:expired")]);
await q.query("UPDATE seat SET hold_expires_at = ? WHERE flight_id = ? AND seat_no = '7D'", ["2020-01-01T00:00:00.000Z", selloutId]);
const afterRelease = (await byName("list_available_seats").run({ flight_id: selloutId } as never, ctx)) as typeof seats;
ok(afterRelease.available_seats.length === 3, "expired hold is released lazily on the next availability read");
const holdStatus = (await q.query("SELECT status FROM booking WHERE id = ?", [uuidFor("booking:elena:expired")])).rows[0]!;
ok(holdStatus.status === "cancelled", "expired hold booking is marked cancelled");
const releasedCount = await releaseExpiredHolds(q, new Date(FIXED_NOW.getTime() + 60_000));
ok(releasedCount === 0, "releaseExpiredHolds is idempotent once nothing is expired");

console.log(`\n${passed} assertions passed`);
