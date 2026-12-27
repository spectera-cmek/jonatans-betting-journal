"use client";

// "Ditt pris mot marknaden": egna odds mot det rättvista slutpriset.
// All räkning ligger i lib/ownPrice; här ritas den bara.

import { useState } from "react";
import { Card } from "./ui";
import { clvText, clvTone } from "@/lib/closingKind";
import { pctFmt, profitTone, signedPct, uFmt } from "@/lib/format";
import type { OwnPrices, PriceRow, PriceView } from "@/lib/ownPrice";

const VIEWS: [PriceView, string][] = [
  ["type", "Speltyp"],
  ["book", "Bolag"],
];

/** Färg bara när felmarginalen inte når över noll. */
function Price({ row: { pct, moe, kind } }: { row: PriceRow }) {
  const sure = moe !== null && Math.abs(pct) > moe;
  return (
    <span className={sure ? clvTone(pct, kind) : "ap-t-dim2"} title={sure ? undefined : "Går inte att skilja från noll"}>
      {clvText(pct, kind)}
      {!sure && <span className="ap-sr"> osäkert</span>}
    </span>
  );
}

export function OwnPriceCard({ prices }: { prices: OwnPrices }) {
  const [view, setView] = useState<PriceView>("type");
  const rows = prices[view];
  const viewName = VIEWS.find(([key]) => key === view)![1];

  return (
    <Card style={{ padding: 0, marginBottom: 12 }}>
      <div className="ap-card-head">
        <div className="ap-seg" role="group" aria-label="Visa per">
          {VIEWS.map(([key, name]) => (
            <button key={key} className={view === key ? "is-active" : ""} aria-pressed={view === key} onClick={() => setView(key)}>
              {name}
            </button>
          ))}
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="ap-note ap-cost-empty">Inga spel med rättvist slutpris i perioden.</p>
      ) : (
        <div className="ap-cost-scroll">
          <table className="ap-table ap-cost">
            <caption className="ap-sr">Dina odds mot det rättvista slutpriset per {viewName.toLowerCase()}</caption>
            <thead>
              <tr>
                <th scope="col">{viewName}</th>
                <th scope="col">Spel</th>
                <th scope="col" className="is-wide">Insats</th>
                <th scope="col">Ditt pris</th>
                <th scope="col">±</th>
                <th scope="col" className="is-wide" title="Andel spel med högre odds än det rättvista slutpriset">Över slutpris</th>
                <th scope="col" className="is-own" title="Utfallet för samma spel">ROI</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={`${row.label}|${row.kind}`}>
                  <th scope="row">
                    {row.label}
                    {row.kind === "estimated" && <small className="ap-t-dim2"> uppskattat</small>}
                  </th>
                  <td className="ap-num">{row.bets.toLocaleString("sv-SE")}</td>
                  <td className="ap-num is-wide">{uFmt(row.stakeUnits)}</td>
                  <td className="ap-num">
                    <Price row={row} />
                  </td>
                  <td className="ap-num ap-t-dim2">{row.moe === null ? "–" : pctFmt(row.moe)}</td>
                  <td className="ap-num is-wide">{Math.round(row.beatPct)}%</td>
                  <td className={"ap-num is-own " + (row.roiPct === null ? "ap-t-dim2" : profitTone(row.roiPct))}>
                    {row.roiPct === null ? "–" : signedPct(row.roiPct)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
