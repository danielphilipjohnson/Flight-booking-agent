/**
 * Pure helpers for the seat-map chat card (docs/SEAT_MAP_UX.md). The server
 * sends a structured `seat_map` payload on the SSE `tool` event; the UI
 * derives every view (summary, grid, cabin sections) from it client-side.
 */

export type SeatMapStatus = "available" | "held" | "booked";
export type SeatMapPosition = "window" | "aisle" | "middle";

export interface SeatMapSeat {
  seat_no: string;
  class: string;
  price: number;
  fare_brand: string;
  status: SeatMapStatus;
  position: SeatMapPosition;
  hold_expires_at?: string;
}

export interface SeatMapPick {
  seat_no: string;
  price: number;
  position: SeatMapPosition;
}

export interface SeatMapPair {
  row: number;
  seats: [string, string];
  combined_price: number;
  pair_type: string;
}

export interface SeatMapCard {
  kind: "seat_map";
  flight_id: string;
  flight_no: string;
  origin: string;
  destination: string;
  date: string;
  departs_at: string;
  airline: { code: string; name: string };
  cabin: string | null;
  currency: string;
  letters: string[];
  rows: [number, number];
  seats: SeatMapSeat[];
  computed: {
    available: number;
    min_price: number | null;
    cheapest_overall: SeatMapPick | null;
    cheapest_window: SeatMapPick | null;
    cheapest_aisle: SeatMapPick | null;
    pairs?: SeatMapPair[];
  };
}

const CURRENCY_SYMBOLS: Record<string, string> = { EUR: "€" };

/** `€68.54` — always two decimals, symbol from the payload currency. */
export function formatPrice(amount: number, currency = "EUR"): string {
  const symbol = CURRENCY_SYMBOLS[currency] ?? `${currency} `;
  return `${symbol}${amount.toFixed(2)}`;
}

/** "Fri 27 Nov" from an ISO timestamp (UTC, matching the server's dates). */
export function formatCardDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(date);
}

const SEAT_NO = /^(\d+)([A-F])$/;
const STATUSES: SeatMapStatus[] = ["available", "held", "booked"];
const POSITIONS: SeatMapPosition[] = ["window", "aisle", "middle"];

export function seatRowNumber(seatNo: string): number {
  const match = SEAT_NO.exec(seatNo);
  return match ? Number(match[1]) : 999;
}

export function seatLetterOf(seatNo: string): string {
  const match = SEAT_NO.exec(seatNo);
  return match ? match[2] ?? "" : "";
}

function isPick(value: unknown): value is SeatMapPick {
  if (!value || typeof value !== "object") return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.seat_no === "string" &&
    typeof p.price === "number" &&
    typeof p.position === "string" &&
    POSITIONS.includes(p.position as SeatMapPosition)
  );
}

/** Validate + normalize an untrusted SSE payload into a renderable card. */
export function parseSeatMapPayload(payload: unknown): SeatMapCard | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (p.kind !== "seat_map") return null;
  if (typeof p.flight_id !== "string" || typeof p.flight_no !== "string") return null;
  if (typeof p.origin !== "string" || typeof p.destination !== "string") return null;
  if (typeof p.departs_at !== "string" || typeof p.date !== "string") return null;
  if (!Array.isArray(p.letters) || p.letters.some((l) => typeof l !== "string")) return null;
  if (!Array.isArray(p.rows) || p.rows.length !== 2) return null;
  const rowMin = Number(p.rows[0]);
  const rowMax = Number(p.rows[1]);
  if (!Number.isFinite(rowMin) || !Number.isFinite(rowMax) || rowMin > rowMax) return null;
  if (!Array.isArray(p.seats)) return null;
  const seats: SeatMapSeat[] = [];
  for (const raw of p.seats) {
    if (!raw || typeof raw !== "object") return null;
    const s = raw as Record<string, unknown>;
    if (typeof s.seat_no !== "string" || !SEAT_NO.test(s.seat_no)) return null;
    if (typeof s.price !== "number" || !Number.isFinite(s.price)) return null;
    if (typeof s.status !== "string" || !STATUSES.includes(s.status as SeatMapStatus)) return null;
    if (typeof s.position !== "string" || !POSITIONS.includes(s.position as SeatMapPosition)) return null;
    seats.push({
      seat_no: s.seat_no,
      class: typeof s.class === "string" ? s.class : "economy",
      price: s.price,
      fare_brand: typeof s.fare_brand === "string" ? s.fare_brand : "",
      status: s.status as SeatMapStatus,
      position: s.position as SeatMapPosition,
      ...(typeof s.hold_expires_at === "string" ? { hold_expires_at: s.hold_expires_at } : {}),
    });
  }
  const c = (p.computed ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const pick = (v: unknown) => (isPick(v) ? v : null);
  const pairs = Array.isArray(c.pairs)
    ? c.pairs.filter(
        (x): x is SeatMapPair =>
          !!x &&
          typeof x === "object" &&
          typeof (x as SeatMapPair).row === "number" &&
          Array.isArray((x as SeatMapPair).seats) &&
          typeof (x as SeatMapPair).combined_price === "number",
      )
    : undefined;
  return {
    kind: "seat_map",
    flight_id: p.flight_id,
    flight_no: p.flight_no,
    origin: p.origin,
    destination: p.destination,
    date: p.date,
    departs_at: p.departs_at,
    airline: {
      code: typeof (p.airline as Record<string, unknown> | undefined)?.code === "string" ? (p.airline as { code: string }).code : "",
      name: typeof (p.airline as Record<string, unknown> | undefined)?.name === "string" ? (p.airline as { name: string }).name : "",
    },
    cabin: typeof p.cabin === "string" ? p.cabin : null,
    currency: typeof p.currency === "string" ? p.currency : "EUR",
    letters: p.letters as string[],
    rows: [rowMin, rowMax],
    seats,
    computed: {
      available: typeof c.available === "number" ? c.available : seats.filter((s) => s.status === "available").length,
      min_price: num(c.min_price),
      cheapest_overall: pick(c.cheapest_overall),
      cheapest_window: pick(c.cheapest_window),
      cheapest_aisle: pick(c.cheapest_aisle),
      ...(pairs ? { pairs } : {}),
    },
  };
}

/** "held until 14:52" — HH:MM UTC from an ISO expiry. */
export function formatHoldExpiry(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  }).format(date);
}

/** Parse a persisted tool-message content string into a card, if it is one. */
export function seatMapCardFromToolContent(content: string): SeatMapCard | null {
  if (!content.includes('"seat_map"')) return null;
  try {
    return parseSeatMapPayload(JSON.parse(content));
  } catch {
    return null;
  }
}

export interface SeatMapGridRow {
  row: number;
  /** One cell per letter; `null` = physically absent seat (rendered ✕). */
  cells: (SeatMapSeat | null)[];
}

/**
 * Full grid rows × letters with gaps preserved — rows are never collapsed,
 * so a sold-out cell stays visible as ✕ in the right place.
 */
export function seatMapGrid(seats: SeatMapSeat[], letters: string[], rows: [number, number]): SeatMapGridRow[] {
  const byNo = new Map(seats.map((s) => [s.seat_no, s]));
  const out: SeatMapGridRow[] = [];
  for (let row = rows[0]; row <= rows[1]; row += 1) {
    out.push({
      row,
      cells: letters.map((letter) => byNo.get(`${row}${letter}`) ?? null),
    });
  }
  return out;
}

export interface CabinSection {
  cabin: string;
  letters: string[];
  rows: [number, number];
  grid: SeatMapGridRow[];
}

/** Group the map by cabin so business and economy never share a section. */
export function cabinSections(card: SeatMapCard): CabinSection[] {
  const byCabin = new Map<string, SeatMapSeat[]>();
  for (const seat of card.seats) {
    const list = byCabin.get(seat.class) ?? [];
    list.push(seat);
    byCabin.set(seat.class, list);
  }
  const order = [...byCabin.keys()].sort((a, b) => (a === "business" ? -1 : b === "business" ? 1 : a.localeCompare(b)));
  return order.map((cabin) => {
    const seats = byCabin.get(cabin)!;
    const letters = [...new Set(seats.map((s) => seatLetterOf(s.seat_no)))].sort();
    const rowNums = seats.map((s) => seatRowNumber(s.seat_no));
    const rows: [number, number] = [Math.min(...rowNums), Math.max(...rowNums)];
    return { cabin, letters, rows, grid: seatMapGrid(seats, letters, rows) };
  });
}

/** Index of the aisle gap: the spacer goes after column C (between C and D). */
export function aisleGapAfter(letters: string[]): number {
  const idx = letters.indexOf("C");
  return idx >= 0 ? idx : Math.floor(letters.length / 2) - 1;
}

/* ------------------------------------------------------------------ */
/* Phase 2: price heatmap scale + cheapest-first list (client-side    */
/* derived from the payload, per docs/SEAT_MAP_UX.md)                  */
/* ------------------------------------------------------------------ */

export const PRICE_BANDS = 4;

export interface PriceScale {
  min: number;
  max: number;
}

/** Per-flight scale over available seats only; null when nothing is available. */
export function priceScale(seats: SeatMapSeat[]): PriceScale | null {
  const prices = seats
    .filter((s) => s.status === "available")
    .map((s) => s.price)
    .filter((p) => Number.isFinite(p));
  if (prices.length === 0) return null;
  return { min: Math.min(...prices), max: Math.max(...prices) };
}

/** Band 0 = cheapest … band PRICE_BANDS-1 = most expensive. */
export function priceBand(price: number, scale: PriceScale): number {
  const span = scale.max - scale.min;
  if (span <= 0) return 0;
  const idx = Math.floor(((price - scale.min) / span) * PRICE_BANDS);
  return Math.min(PRICE_BANDS - 1, Math.max(0, idx));
}

/** Inclusive [lo, hi] display range of band i for the legend. */
export function bandRange(i: number, scale: PriceScale): [number, number] {
  const span = scale.max - scale.min;
  const lo = scale.min + (span * i) / PRICE_BANDS;
  const hi = i === PRICE_BANDS - 1 ? scale.max : scale.min + (span * (i + 1)) / PRICE_BANDS;
  return [lo, hi];
}

/**
 * Cheapest-first view: available seats only, stable sort by price, then row,
 * then letter — repeated opens never reshuffle.
 */
export function cheapestFirst(seats: SeatMapSeat[]): SeatMapSeat[] {
  return seats
    .filter((s) => s.status === "available")
    .sort(
      (a, b) =>
        a.price - b.price ||
        seatRowNumber(a.seat_no) - seatRowNumber(b.seat_no) ||
        seatLetterOf(a.seat_no).localeCompare(seatLetterOf(b.seat_no)),
    );
}

/** Recompute the summary picks from the seats' current statuses. */
export function computePicks(seats: SeatMapSeat[]): SeatMapCard["computed"] {
  const available = seats.filter((s) => s.status === "available");
  const prices = available.map((s) => s.price).filter((p) => Number.isFinite(p));
  const pick = (pred: (s: SeatMapSeat) => boolean): SeatMapPick | null => {
    let best: SeatMapSeat | null = null;
    for (const s of available) {
      if (!pred(s)) continue;
      if (!best || s.price < best.price) best = s;
    }
    return best ? { seat_no: best.seat_no, price: best.price, position: best.position } : null;
  };
  return {
    available: available.length,
    min_price: prices.length > 0 ? Math.min(...prices) : null,
    cheapest_overall: pick(() => true),
    cheapest_window: pick((s) => s.position === "window"),
    cheapest_aisle: pick((s) => s.position === "aisle"),
  };
}

/**
 * Phase 3: apply a successful hold to a card — the seat flips to held with
 * its expiry, and the summary picks/available count recompute.
 */
export function applyHoldToCard(
  card: SeatMapCard,
  seatNo: string,
  holdExpiresAt: string,
): SeatMapCard {
  const seats = card.seats.map((s) =>
    s.seat_no === seatNo ? { ...s, status: "held" as const, hold_expires_at: holdExpiresAt } : s,
  );
  return { ...card, seats, computed: computePicks(seats) };
}
