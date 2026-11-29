"use client";

import { Fragment, useState } from "react";
import {
  aisleGapAfter,
  cabinSections,
  formatCardDate,
  formatPrice,
  type CabinSection,
  type SeatMapCard,
  type SeatMapPick,
} from "../lib/seatMap.ts";

function pickLine(label: string, pick: SeatMapPick | null, currency: string): string | null {
  if (!pick) return null;
  const row = Number(pick.seat_no.replace(/[A-F]$/, ""));
  return `${label}  ${pick.seat_no}  ${formatPrice(pick.price, currency)}   ${pick.position}, row ${row}`;
}

function SeatGrid({ card, section }: { card: SeatMapCard; section: CabinSection }) {
  const gap = aisleGapAfter(section.letters);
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
                    className="seat available"
                    aria-label={`Seat ${cell.seat_no}, ${cell.position}, ${cell.class}, ${formatPrice(cell.price, card.currency)}, available`}
                  >
                    {formatPrice(cell.price, card.currency)}
                  </td>
                ) : (
                  <td
                    className="seat taken"
                    title={cell.status}
                    aria-label={`Seat ${cell.seat_no}, ${cell.position}, ${cell.status}`}
                  >
                    ✕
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

/**
 * Phase 1 of docs/SEAT_MAP_UX.md: collapsed summary block + collapsible map
 * with ✕ gaps. Rendered from the structured payload — the model never types
 * the seats or prices.
 */
export default function SeatMapCard({ card }: { card: SeatMapCard }) {
  const [expanded, setExpanded] = useState(false);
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
      <button
        type="button"
        className="seatmap-toggle"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
      >
        {expanded ? "Hide map ▴" : "Show seat map ▾"}
      </button>
      {expanded && (
        <div className="seatmap-body">
          {sections.map((section) => (
            <section key={section.cabin} className="seatmap-cabin-section">
              <h4 className="seatmap-cabin">
                {section.cabin} · rows {section.rows[0]}–{section.rows[1]}
              </h4>
              <SeatGrid card={card} section={section} />
            </section>
          ))}
          <p className="seatmap-legend">✕ unavailable · prices are per seat</p>
        </div>
      )}
    </div>
  );
}
