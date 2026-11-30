"use client";

import { Fragment, useState } from "react";
import {
  aisleGapAfter,
  bandRange,
  cabinSections,
  cheapestFirst,
  formatCardDate,
  formatHoldExpiry,
  formatPrice,
  priceBand,
  priceScale,
  seatRowNumber,
  type CabinSection,
  type SeatMapCard,
  type SeatMapPair,
  type SeatMapPick,
} from "../lib/seatMap.ts";

const BAND_GLYPHS = ["░", "▓", "█", "▮"];

function pickLine(label: string, pick: SeatMapPick | null, currency: string): string | null {
  if (!pick) return null;
  return `${label}  ${pick.seat_no}  ${formatPrice(pick.price, currency)}   ${pick.position}, row ${seatRowNumber(pick.seat_no)}`;
}

function SeatGrid({
  card,
  section,
  selected,
  onSelectSeat,
}: {
  card: SeatMapCard;
  section: CabinSection;
  selected: string | null;
  onSelectSeat?: (seatNo: string) => void;
}) {
  const gap = aisleGapAfter(section.letters);
  const scale = priceScale(card.seats);
  return (
    <table className="seatmap-grid">
      <thead>
        <tr>
          <th scope="col" className="row-no" aria-label="Row number">
            ↥
          </th>
          {section.letters.map((letter, i) => (
            <Fragment key={letter}>
              {i === gap + 1 && <th className="aisle" aria-hidden="true" />}
              <th scope="col">{letter}</th>
            </Fragment>
          ))}
        </tr>
      </thead>
      <tbody>
        {section.grid.map((row) => (
          <tr key={row.row}>
            <th scope="row" className="row-no">
              {row.row}
            </th>
            {row.cells.map((cell, i) => (
              <Fragment key={section.letters[i]}>
                {i === gap + 1 && <td className="aisle" aria-hidden="true" />}
                {cell === null ? (
                  <td
                    className="seat gap"
                    aria-label={`Row ${row.row} ${section.letters[i]}: no seat in this position`}
                  >
                    ✕
                  </td>
                ) : cell.status === "available" ? (
                  <td
                    className={`seat available${scale ? ` band-${priceBand(cell.price, scale)}` : ""}${selected === cell.seat_no ? " selected" : ""}`}
                  >
                    <button
                      type="button"
                      className="seat-btn"
                      aria-pressed={selected === cell.seat_no}
                      aria-label={`Select seat ${cell.seat_no}, ${cell.position}, ${cell.class}, ${formatPrice(cell.price, card.currency)}, available`}
                      onClick={() => onSelectSeat?.(cell.seat_no)}
                    >
                      {formatPrice(cell.price, card.currency)}
                    </button>
                  </td>
                ) : (
                  <td
                    className={`seat taken${cell.status === "held" ? " held" : ""}`}
                    title={
                      cell.status === "held" && cell.hold_expires_at
                        ? `held until ${formatHoldExpiry(cell.hold_expires_at)} UTC`
                        : cell.status
                    }
                    aria-label={`Seat ${cell.seat_no}, ${cell.position}, ${cell.status}${cell.status === "held" && cell.hold_expires_at ? ` until ${formatHoldExpiry(cell.hold_expires_at)} UTC` : ""}`}
                  >
                    {cell.status === "held" ? "◐" : "✕"}
                  </td>
                )}
              </Fragment>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function PriceLegend({ card }: { card: SeatMapCard }) {
  const scale = priceScale(card.seats);
  if (!scale) return <p className="seatmap-legend">✕ unavailable · no seats available</p>;
  return (
    <p className="seatmap-legend">
      {BAND_GLYPHS.map((glyph, i) => {
        const [lo, hi] = bandRange(i, scale);
        return (
          <span key={i} className={`legend-band band-${i}`}>
            {glyph} {formatPrice(lo, card.currency)}–{formatPrice(hi, card.currency)}{" "}
          </span>
        );
      })}
      ✕ unavailable
    </p>
  );
}

function PairsView({ card }: { card: SeatMapCard }) {
  const pairs = card.computed.pairs ?? [];
  if (pairs.length === 0) {
    return <p className="seatmap-legend">No adjacent available pairs on this flight.</p>;
  }
  return (
    <table className="seatmap-list">
      <thead>
        <tr>
          <th scope="col">Row</th>
          <th scope="col">Seats</th>
          <th scope="col">Combined</th>
          <th scope="col">Pair</th>
        </tr>
      </thead>
      <tbody>
        {pairs.map((pair: SeatMapPair) => (
          <tr key={`${pair.row}-${pair.seats.join("+")}`}>
            <th scope="row">{pair.row}</th>
            <td>{pair.seats.join(" + ")}</td>
            <td>{formatPrice(pair.combined_price, card.currency)}</td>
            <td>{pair.pair_type}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function CheapestList({ card }: { card: SeatMapCard }) {
  const seats = cheapestFirst(card.seats);
  if (seats.length === 0) {
    return <p className="seatmap-legend">No seats available on this flight.</p>;
  }
  return (
    <table className="seatmap-list">
      <thead>
        <tr>
          <th scope="col">Seat</th>
          <th scope="col">Price</th>
          <th scope="col">Position</th>
          <th scope="col">Row</th>
          <th scope="col">Cabin</th>
        </tr>
      </thead>
      <tbody>
        {seats.map((seat) => (
          <tr key={seat.seat_no}>
            <th scope="row">{seat.seat_no}</th>
            <td>{formatPrice(seat.price, card.currency)}</td>
            <td>{seat.position}</td>
            <td>{seatRowNumber(seat.seat_no)}</td>
            <td>{seat.class}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * Phases 1–4 of docs/SEAT_MAP_UX.md: collapsed summary + collapsible map
 * with ✕ gaps, price heatmap (per-flight scale) + legend, cheapest-first
 * list toggle, click-to-select + hold prefill (Phase 3), and a "for 2
 * together" pairs view with held ◐ expiry markers (Phase 4). Rendered
 * from the structured payload — the model never types seats or prices.
 */
export default function SeatMapCard({
  card,
  onSelectSeat,
}: {
  card: SeatMapCard;
  onSelectSeat?: (seatNo: string) => void;
}) {
  const [view, setView] = useState<"map" | "list" | "pairs" | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const { computed } = card;
  const currency = card.currency;
  const cabinLabel = card.cabin
    ? card.cabin.charAt(0).toUpperCase() + card.cabin.slice(1)
    : "All cabins";

  const picks: string[] = [];
  const overall = pickLine("Cheapest overall", computed.cheapest_overall, currency);
  if (overall) picks.push(overall);
  const window = pickLine("Cheapest window", computed.cheapest_window, currency);
  if (window && computed.cheapest_window?.seat_no !== computed.cheapest_overall?.seat_no) {
    picks.push(window);
  }
  const aisle = pickLine("Cheapest aisle", computed.cheapest_aisle, currency);
  if (
    aisle &&
    computed.cheapest_aisle?.seat_no !== computed.cheapest_overall?.seat_no &&
    computed.cheapest_aisle?.seat_no !== computed.cheapest_window?.seat_no
  ) {
    picks.push(aisle);
  }

  const sections = cabinSections(card);

  return (
    <div className="seatmap">
      <div className="seatmap-head">
        {cabinLabel} · {card.flight_no} · {card.origin} → {card.destination} ·{" "}
        {formatCardDate(card.departs_at)}
      </div>
      <div className="seatmap-summary">
        {computed.available} available
        {computed.min_price !== null && ` · from ${formatPrice(computed.min_price, currency)}`}
      </div>
      {picks.length > 0 && (
        <ul className="seatmap-picks">
          {picks.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {selected && (
        <p className="seatmap-selected" role="status">
          Selected {selected} — the composer is prefilled; press Send to propose the hold.
        </p>
      )}
      <div className="seatmap-views">
        <button
          type="button"
          className="seatmap-toggle"
          aria-pressed={view === "map"}
          onClick={() => setView(view === "map" ? null : "map")}
        >
          {view === "map" ? "Hide map ▴" : "Show seat map ▾"}
        </button>
        <button
          type="button"
          className="seatmap-toggle"
          aria-pressed={view === "list"}
          onClick={() => setView(view === "list" ? null : "list")}
        >
          {view === "list" ? "Hide list ▴" : "Cheapest first ↕"}
        </button>
        <button
          type="button"
          className="seatmap-toggle"
          aria-pressed={view === "pairs"}
          onClick={() => setView(view === "pairs" ? null : "pairs")}
        >
          {view === "pairs" ? "Hide pairs ▴" : "For 2 together 👥"}
        </button>
      </div>
      {view === "map" && (
        <div className="seatmap-body">
          {sections.map((section) => (
            <section key={section.cabin} className="seatmap-cabin-section">
              <h4 className="seatmap-cabin">
                {section.cabin} · rows {section.rows[0]}–{section.rows[1]}
              </h4>
              <SeatGrid
                card={card}
                section={section}
                selected={selected}
                onSelectSeat={(seatNo) => {
                  setSelected(seatNo);
                  onSelectSeat?.(seatNo);
                }}
              />
            </section>
          ))}
          <PriceLegend card={card} />
        </div>
      )}
      {view === "list" && (
        <div className="seatmap-body">
          <CheapestList card={card} />
        </div>
      )}
      {view === "pairs" && (
        <div className="seatmap-body">
          <PairsView card={card} />
        </div>
      )}
    </div>
  );
}
