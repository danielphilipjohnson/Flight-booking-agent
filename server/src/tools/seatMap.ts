/**
 * Pure seat-map payload builder for the chat card (docs/SEAT_MAP_UX.md).
 * The tool returns this structured payload; the UI renders the card from it
 * and the model never retypes seats or prices.
 */

export type SeatStatus = "available" | "held" | "booked";
export type SeatPosition = "window" | "aisle" | "middle";

export interface SeatMapSeat {
  seat_no: string;
  class: string;
  price: number;
  fare_brand: string;
  status: SeatStatus;
  position: SeatPosition;
  hold_expires_at?: string;
}

export interface SeatMapPick {
  seat_no: string;
  price: number;
  position: SeatPosition;
}

export interface SeatMapComputed {
  available: number;
  min_price: number | null;
  cheapest_overall: SeatMapPick | null;
  cheapest_window: SeatMapPick | null;
  cheapest_aisle: SeatMapPick | null;
}

export interface SeatMapPayload {
  kind: "seat_map";
  flight_id: string;
  flight_no: string;
  origin: string;
  destination: string;
  /** UTC departure day, YYYY-MM-DD. */
  date: string;
  departs_at: string;
  airline: { code: string; name: string };
  /** Class filter applied, if any. */
  cabin: string | null;
  currency: "EUR";
  letters: string[];
  rows: [number, number];
  seats: SeatMapSeat[];
  computed: SeatMapComputed;
}

/** A/F are windows, C/D sit on the aisle in the 3-3 layout, B/E are middle. */
export function seatPosition(letter: string): SeatPosition {
  if (letter === "A" || letter === "F") return "window";
  if (letter === "C" || letter === "D") return "aisle";
  return "middle";
}

export function seatRow(seatNo: string): number {
  const match = /^(\d+)([A-F])$/.exec(seatNo);
  return match ? Number(match[1]) : 999;
}

export function seatLetter(seatNo: string): string {
  const match = /^(\d+)([A-F])$/.exec(seatNo);
  return match ? match[2] ?? "" : "";
}

export function seatSortKey(seatNo: string): [number, string] {
  return [seatRow(seatNo), seatLetter(seatNo)];
}

function toPick(seat: SeatMapSeat): SeatMapPick {
  return { seat_no: seat.seat_no, price: seat.price, position: seat.position };
}

function cheapestBy(
  seats: SeatMapSeat[],
  predicate: (seat: SeatMapSeat) => boolean,
): SeatMapPick | null {
  let best: SeatMapSeat | null = null;
  for (const seat of seats) {
    if (!predicate(seat)) continue;
    if (!best || seat.price < best.price) best = seat;
  }
  return best ? toPick(best) : null;
}

export interface SeatMapFlightInfo {
  id: unknown;
  flight_no: unknown;
  origin: unknown;
  destination: unknown;
  departs_at: unknown;
  airline_code?: unknown;
  airline_name?: unknown;
}

export function buildSeatMap(opts: {
  flight: SeatMapFlightInfo;
  seatRows: Record<string, unknown>[];
  cabin: string | null;
}): SeatMapPayload {
  const seats: SeatMapSeat[] = opts.seatRows.map((r) => {
    const seatNo = String(r.seat_no);
    const letter = seatLetter(seatNo);
    // Guard: a malformed hold_expires_at must not throw away the whole map.
    const holdDate = r.hold_expires_at ? new Date(r.hold_expires_at as string | Date) : null;
    const holdIso =
      holdDate && !Number.isNaN(holdDate.getTime()) ? holdDate.toISOString() : undefined;
    return {
      seat_no: seatNo,
      class: String(r.class),
      price: Number(r.price),
      fare_brand: String(r.fare_brand),
      status: String(r.status) as SeatStatus,
      position: seatPosition(letter),
      ...(holdIso ? { hold_expires_at: holdIso } : {}),
    };
  });
  seats.sort((a, b) => {
    const [ra, la] = seatSortKey(a.seat_no);
    const [rb, lb] = seatSortKey(b.seat_no);
    return ra - rb || la.localeCompare(lb);
  });

  const letters = [...new Set(seats.map((s) => seatLetter(s.seat_no)))].sort();
  const rowNumbers = seats.map((s) => seatRow(s.seat_no));
  const rows: [number, number] =
    rowNumbers.length > 0
      ? [Math.min(...rowNumbers), Math.max(...rowNumbers)]
      : [0, 0];

  const available = seats.filter((s) => s.status === "available");
  const prices = available.map((s) => s.price).filter((p) => Number.isFinite(p));
  const minPrice = prices.length > 0 ? Math.min(...prices) : null;

  const departsAt = new Date(opts.flight.departs_at as string | Date).toISOString();
  return {
    kind: "seat_map",
    flight_id: String(opts.flight.id),
    flight_no: String(opts.flight.flight_no),
    origin: String(opts.flight.origin),
    destination: String(opts.flight.destination),
    date: departsAt.slice(0, 10),
    departs_at: departsAt,
    airline: {
      code: String(opts.flight.airline_code ?? ""),
      name: String(opts.flight.airline_name ?? opts.flight.airline_code ?? ""),
    },
    cabin: opts.cabin,
    currency: "EUR",
    letters,
    rows,
    seats,
    computed: {
      available: available.length,
      min_price: minPrice,
      cheapest_overall: cheapestBy(available, () => true),
      cheapest_window: cheapestBy(available, (s) => s.position === "window"),
      cheapest_aisle: cheapestBy(available, (s) => s.position === "aisle"),
    },
  };
}
