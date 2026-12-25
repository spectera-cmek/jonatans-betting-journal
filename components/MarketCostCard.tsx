"use client";

// "Vad marknaden kostar": kostnaden per marknad och bolag bredvid egna spel.
// All räkning ligger i lib/marketCost; här ritas den bara.

import { useMemo, useState } from "react";
import { Card } from "./ui";
import { COST_BOOKS, cheapestBook, costRows, type CostRow, type MarketCostTable } from "@/lib/marketCost";
import { closingBook } from "@/lib/closingKind";
import type { DsSport } from "@/lib/dataset/config";
import { pctFmt, profitTone } from "@/lib/format";
import type { BetListDTO } from "@/lib/types";

const SPORTS: [DsSport, string][] = [
  ["football", "Fotboll"],
  ["nba", "NBA"],
  ["cs2", "CS2"],
];

const bookName = (book: string) => (book === "svenskaspel" ? "Sv.Spel" : closingBook(`fair:${book}`) ?? book);

/** Telefonen visar bara Svenska Spel bland bolagen; billigaste står i en egen kolumn. */
const bookClass = (book: string) => (book === "svenskaspel" ? "" : book === "pinnacle" ? "is-wide is-ref" : "is-wide");

function Cost({ row, book }: { row: CostRow; book: string }) {
  const pct = row.cost[book];
  if (pct == null) return <span className="ap-t-dim2">–</span>;
  if (!row.uncertain.includes(book)) return <>{pctFmt(pct)}</>;
  return (
    <span className="ap-t-dim2" title="Går inte att skilja från noll">
      ≈ {pctFmt(pct)}
      <span className="ap-sr"> osäkert</span>
    </span>
  );
}

export function MarketCostCard({ table, bets }: { table: MarketCostTable; bets: BetListDTO[] }) {
  const [sport, setSport] = useState<DsSport>("football");
  const rows = useMemo(() => costRows(table, bets, sport), [table, bets, sport]);
  const sportName = SPORTS.find(([key]) => key === sport)![1];

  return (
    <Card style={{ padding: 0, marginBottom: 12 }}>
      <div className="ap-card-head">
        <div className="ap-seg" role="group" aria-label="Sport">
          {SPORTS.map(([key, name]) => (
            <button key={key} className={sport === key ? "is-active" : ""} aria-pressed={sport === key} onClick={() => setSport(key)}>
              {name}
            </button>
          ))}
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="ap-note ap-cost-empty">Inga marknader för {sportName}.</p>
      ) : (
        <div className="ap-cost-scroll">
          <table className="ap-table ap-cost">
            <caption className="ap-sr">Kostnad per marknad och bolag, {sportName}</caption>
            <thead>
              <tr>
                <th scope="col">Marknad</th>
                <th scope="col" className="is-narrow">Billigast</th>
                {COST_BOOKS.map((book) => (
                  <th key={book} scope="col" className={bookClass(book)}>{bookName(book)}</th>
                ))}
                <th scope="col" className="is-own">Du antal</th>
                <th scope="col">Du ROI</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const cheapest = cheapestBook(row);
                const { bets: own, roiPct } = row.own;
                return (
                  <tr key={`${row.key}|${row.side ?? ""}`}>
                    <th scope="row">{row.label}</th>
                    <td className="is-narrow ap-num">
                      {cheapest ? (
                        <>
                          <small>{bookName(cheapest)}</small>
                          {pctFmt(row.cost[cheapest])}
                        </>
                      ) : (
                        <span className="ap-t-dim2">–</span>
                      )}
                    </td>
                    {COST_BOOKS.map((book) => (
                      <td key={book} className={"ap-num " + bookClass(book)}>
                        <Cost row={row} book={book} />
                      </td>
                    ))}
                    <td className={"ap-num is-own" + (own ? "" : " ap-t-dim2")}>{own.toLocaleString("sv-SE")}</td>
                    <td className={"ap-num " + (roiPct == null ? "ap-t-dim2" : profitTone(roiPct))}>
                      {roiPct == null ? "–" : pctFmt(roiPct, Math.abs(roiPct) >= 0.05)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
