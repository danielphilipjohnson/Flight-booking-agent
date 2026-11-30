import { test } from "node:test";
import assert from "node:assert/strict";
import {
  aisleGapAfter,
  applyHoldToCard,
  bandRange,
  cabinSections,
  cheapestFirst,
  computePicks,
  formatCardDate,
  formatHoldExpiry,
  formatPrice,
  parseSeatMapPayload,
  priceBand,
  priceScale,
  seatLetterOf,
  seatMapCardFromToolContent,
  seatMapGrid,
  seatRowNumber,
  PRICE_BANDS,
  type SeatMapCard,
  type SeatMapSeat,
} from "./seatMap.ts";

function sampleCard(): SeatMapCard {
  return {
    kind: "seat_map",
    flight_id: "f1",
    flight_no: "FF104",
    origin: "LHR",
    destination: "LIS",
    date: "2026-11-27",
    departs_at: "2026-11-27T09:40:00.000Z",
    airline: { code: "FF", name: "FlyFast" },
    cabin: null,
    currency: "EUR",
    letters: ["A", "B", "C", "D", "E", "F"],
    rows: [1, 3],
    seats: [
      { seat_no: "1A", class: "business", price: 296.44, fare_brand: "flex", status: "booked", position: "window" },
      { seat_no: "3A", class: "economy", price: 79.88, fare_brand: "standard", status: "available", position: "window" },
      { seat_no: "3C", class: "economy", price: 70.25, fare_brand: "standard", status: "available", position: "aisle" },
      { seat_no: "3D", class: "economy", price: 68.54, fare_brand: "basic", status: "available", position: "aisle" },
      { seat_no: "3F", class: "economy", price: 74.3, fare_brand: "standard", status: "held", position: "window", hold_expires_at: "2026-11-27T13:00:00.000Z" },
    ],
    computed: {
      available: 3,
      min_price: 68.54,
      cheapest_overall: { seat_no: "3D", price: 68.54, position: "aisle" },
      cheapest_window: { seat_no: "3A", price: 79.88, position: "window" },
      cheapest_aisle: { seat_no: "3D", price: 68.54, position: "aisle" },
    },
  };
}

test("formatPrice renders €NN.NN with two decimals", () => {
  assert.equal(formatPrice(68.54), "€68.54");
  assert.equal(formatPrice(68.5), "€68.50");
  assert.equal(formatPrice(296.44, "EUR"), "€296.44");
  assert.equal(formatPrice(10, "USD"), "USD 10.00");
});

test("formatCardDate renders a short UTC date", () => {
  assert.equal(formatCardDate("2026-11-27T09:40:00.000Z"), "Fri 27 Nov");
  assert.equal(formatCardDate("not-a-date"), "");
});

test("parseSeatMapPayload accepts a well-formed payload", () => {
  const card = parseSeatMapPayload(JSON.parse(JSON.stringify(sampleCard())));
  assert.ok(card);
  assert.equal(card.kind, "seat_map");
  assert.equal(card.seats.length, 5);
  assert.equal(card.computed.cheapest_overall?.seat_no, "3D");
  assert.equal(card.seats.find((s) => s.seat_no === "3F")?.hold_expires_at, "2026-11-27T13:00:00.000Z");
});

test("parseSeatMapPayload rejects malformed payloads", () => {
  assert.equal(parseSeatMapPayload(null), null);
  assert.equal(parseSeatMapPayload("seat_map"), null);
  assert.equal(parseSeatMapPayload({ kind: "other" }), null);
  const card = sampleCard() as unknown as Record<string, unknown>;
  assert.equal(parseSeatMapPayload({ ...card, kind: "nope" }), null);
  assert.equal(parseSeatMapPayload({ ...card, seats: [{ seat_no: "X9", price: 1, status: "available", position: "middle" }] }), null, "bad seat_no shape rejected");
  assert.equal(parseSeatMapPayload({ ...card, seats: [{ seat_no: "3A", price: "cheap", status: "available", position: "middle" }] }), null, "non-numeric price rejected");
  assert.equal(parseSeatMapPayload({ ...card, seats: [{ seat_no: "3A", price: 1, status: "maybe", position: "middle" }] }), null, "unknown status rejected");
  assert.equal(parseSeatMapPayload({ ...card, letters: "ABCDEF" }), null, "letters must be an array");
  assert.equal(parseSeatMapPayload({ ...card, rows: ["x", 12] }), null, "non-numeric row bounds rejected (#47)");
  assert.equal(parseSeatMapPayload({ ...card, rows: [12, 1] }), null, "swapped row bounds rejected (#47)");
  assert.equal(parseSeatMapPayload({ ...card, rows: [1, Number.NaN] }), null, "NaN row bound rejected (#47)");
  const stringRows = parseSeatMapPayload({ ...card, rows: ["1", "3"] });
  assert.ok(stringRows && stringRows.rows[0] === 1 && stringRows.rows[1] === 3, "numeric-string row bounds coerce to numbers");
});

test("parseSeatMapPayload fills computed defaults when missing", () => {
  const card = sampleCard() as unknown as Record<string, unknown>;
  delete card.computed;
  const parsed = parseSeatMapPayload(card);
  assert.ok(parsed);
  assert.equal(parsed.computed.available, 3, "available derived from seats when computed is absent");
  assert.equal(parsed.computed.min_price, null);
  assert.equal(parsed.computed.cheapest_overall, null);
});

test("seatMapGrid keeps gaps as null cells and never collapses rows", () => {
  const card = sampleCard();
  const grid = seatMapGrid(card.seats, card.letters, card.rows);
  assert.equal(grid.length, 3, "rows 1..3 all present");
  const row3 = grid.find((r) => r.row === 3)!;
  assert.equal(row3.cells.length, 6, "all six letter columns present");
  assert.deepEqual(
    row3.cells.map((c) => c?.seat_no ?? null),
    ["3A", null, "3C", "3D", null, "3F"],
    "absent seats stay as null cells (✕ gaps) in place",
  );
  assert.equal(row3.cells[0]?.status, "available");
  assert.equal(row3.cells[5]?.status, "held");
  const row1 = grid.find((r) => r.row === 1)!;
  assert.equal(row1.cells.filter((c) => c === null).length, 5, "sold-out row keeps its gaps");
});

test("aisleGapAfter places the spacer after column C", () => {
  assert.equal(aisleGapAfter(["A", "B", "C", "D", "E", "F"]), 2);
  assert.equal(aisleGapAfter(["A", "B"]), 0);
});

test("cabinSections groups seats by cabin, business first", () => {
  const sections = cabinSections(sampleCard());
  assert.deepEqual(sections.map((s) => s.cabin), ["business", "economy"]);
  assert.equal(sections[0]!.grid.length, 1, "business rows 1-1");
  assert.equal(sections[1]!.grid.length, 1, "economy rows 3-3");
  assert.deepEqual(sections[1]!.letters, ["A", "C", "D", "F"], "letters derived per cabin");
});

test("seatMapCardFromToolContent parses persisted tool rows and ignores others", () => {
  const card = sampleCard();
  const stored = JSON.stringify(card);
  assert.equal(seatMapCardFromToolContent(stored)?.flight_no, "FF104");
  assert.equal(seatMapCardFromToolContent('{"results":[]}'), null);
  assert.equal(seatMapCardFromToolContent('{"error":"no flight"}'), null);
  assert.equal(seatMapCardFromToolContent("not json {"), null);
  assert.equal(seatMapCardFromToolContent('{"kind":"seat_map","seats":"nope"}'), null);
});

test("seat grid seat type round-trips through JSON (history re-render)", () => {
  const seat: SeatMapSeat = { seat_no: "12F", class: "economy", price: 74.3, fare_brand: "basic", status: "available", position: "window" };
  assert.deepEqual(parseSeatMapPayload(JSON.parse(JSON.stringify({ ...sampleCard(), seats: [seat] })))!.seats[0], seat);
});

test("seatRowNumber / seatLetterOf split seat numbers", () => {
  assert.equal(seatRowNumber("12F"), 12);
  assert.equal(seatLetterOf("12F"), "F");
  assert.equal(seatRowNumber("bogus"), 999);
  assert.equal(seatLetterOf("bogus"), "");
});

test("formatHoldExpiry renders HH:MM UTC", () => {
  assert.equal(formatHoldExpiry("2026-11-27T14:58:00.000Z"), "14:58");
  assert.equal(formatHoldExpiry("garbage"), "");
});

test("parseSeatMapPayload keeps validated computed.pairs (Phase 4)", () => {
  const card = sampleCard() as unknown as Record<string, unknown>;
  const withPairs = {
    ...card,
    computed: {
      ...(card.computed as object),
      pairs: [
        { row: 5, seats: ["5D", "5E"], combined_price: 142.58, pair_type: "aisle+middle" },
        { row: "x", seats: ["5D"], combined_price: "no" },
      ],
    },
  };
  const parsed = parseSeatMapPayload(withPairs);
  assert.ok(parsed);
  assert.equal(parsed.computed.pairs?.length, 1, "malformed pair entries dropped, valid kept");
  assert.equal(parsed.computed.pairs?.[0]?.seats.join("+"), "5D+5E");
  assert.equal(parseSeatMapPayload(card)?.computed.pairs, undefined, "pairs optional");
});

test("priceScale is per-flight over available seats only", () => {
  const card = sampleCard();
  const scale = priceScale(card.seats);
  assert.ok(scale);
  assert.equal(scale.min, 68.54, "min over available (held 3F and booked 1A excluded)");
  assert.equal(scale.max, 79.88, "max over available only — booked 1A at 296.44 is out of scale");
  const noneAvailable = priceScale(card.seats.map((s) => ({ ...s, status: "booked" as const })));
  assert.equal(noneAvailable, null, "no available seats -> null scale");
});

test("priceBand maps prices into 4 clamped bands", () => {
  const scale = { min: 10, max: 40 };
  assert.equal(PRICE_BANDS, 4);
  assert.equal(priceBand(10, scale), 0);
  assert.equal(priceBand(17.49, scale), 0);
  assert.equal(priceBand(17.5, scale), 1);
  assert.equal(priceBand(25, scale), 2);
  assert.equal(priceBand(32.5, scale), 3);
  assert.equal(priceBand(40, scale), 3, "max clamps to the top band, never 4");
  assert.equal(priceBand(5, scale), 0, "below-min clamps to band 0");
  const flat = { min: 50, max: 50 };
  assert.equal(priceBand(50, flat), 0, "zero span -> single band");
});

test("bandRange partitions [min, max] into 4 contiguous bands", () => {
  const scale = { min: 10, max: 40 };
  const ranges = [0, 1, 2, 3].map((i) => bandRange(i, scale));
  assert.deepEqual(ranges, [
    [10, 17.5],
    [17.5, 25],
    [25, 32.5],
    [32.5, 40],
  ]);
  assert.equal(ranges[0]![0], scale.min);
  assert.equal(ranges[3]![1], scale.max, "last band ends exactly at max");
});

test("cheapestFirst lists available seats sorted by price, row, letter", () => {
  const card = sampleCard();
  const list = cheapestFirst(card.seats);
  assert.deepEqual(
    list.map((s) => s.seat_no),
    ["3D", "3C", "3A"],
    "price order; held 3F and booked 1A excluded",
  );
  const ties: SeatMapSeat[] = [
    { seat_no: "5B", class: "economy", price: 70, fare_brand: "basic", status: "available", position: "middle" },
    { seat_no: "2A", class: "business", price: 70, fare_brand: "flex", status: "available", position: "window" },
    { seat_no: "5A", class: "economy", price: 70, fare_brand: "basic", status: "available", position: "window" },
  ];
  assert.deepEqual(
    cheapestFirst(ties).map((s) => s.seat_no),
    ["2A", "5A", "5B"],
    "ties break by row then letter (stable, no reshuffle)",
  );
  assert.deepEqual(cheapestFirst([{ seat_no: "1A", class: "business", price: 1, fare_brand: "flex", status: "held", position: "window" }]), []);
});

test("applyHoldToCard flips the seat to held and recomputes the summary", () => {
  const card = sampleCard();
  const held = applyHoldToCard(card, "3D", "2026-11-27T13:00:00.000Z");
  const seat = held.seats.find((s) => s.seat_no === "3D")!;
  assert.equal(seat.status, "held");
  assert.equal(seat.hold_expires_at, "2026-11-27T13:00:00.000Z");
  assert.equal(held.computed.available, 2, "available decrements");
  assert.equal(held.computed.min_price, 70.25, "min_price recomputed without the held seat");
  assert.equal(held.computed.cheapest_overall?.seat_no, "3C", "cheapest pick moves to the next available");
  assert.equal(held.computed.cheapest_aisle?.seat_no, "3C", "aisle pick recomputed");
  assert.equal(card.seats.find((s) => s.seat_no === "3D")!.status, "available", "input card not mutated");
  // holding a seat that was not a pick leaves picks intact
  const held3A = applyHoldToCard(card, "3A", "2026-11-27T13:00:00.000Z");
  assert.equal(held3A.computed.cheapest_window, null, "no window seats left -> window pick null");
  assert.equal(held3A.computed.cheapest_overall?.seat_no, "3D");
});

test("computePicks derives summary from current statuses", () => {
  const card = sampleCard();
  const picks = computePicks(card.seats);
  assert.equal(picks.available, 3);
  assert.equal(picks.min_price, 68.54);
  assert.equal(picks.cheapest_overall?.seat_no, "3D");
  assert.equal(picks.cheapest_window?.seat_no, "3A");
  assert.equal(picks.cheapest_aisle?.seat_no, "3D");
  assert.equal(computePicks([]).available, 0);
  assert.equal(computePicks([]).min_price, null);
});
