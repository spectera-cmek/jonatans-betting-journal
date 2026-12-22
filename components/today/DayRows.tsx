"use client";

// The rows of Dagsläget. One bet is one row; several bets on the same match
// share a row that folds out. Settled rows show what they gave, open rows what
// they can give and cost.

import { useState } from "react";
import { SportMark } from "@/components/ui";
import { uFmt, dateShort } from "@/lib/format";
import { clockTime } from "@/lib/time";
import { settledProfit, isSettled } from "@/lib/betting";
import { groupByMatch, hasClock, type DayBet } from "@/lib/today";

/** Zero carries neither sign nor colour, also when it is −0.04 rounded. */
const isZero = (n: number) => Math.abs(n) < 0.05;
export const signedUnits = (n: number) => (isZero(n) ? uFmt(0) : uFmt(n, true));
export const profitTone = (n: number) => (isZero(n) ? "" : n > 0 ? "pos" : "neg");

function Money({ bets }: { bets: DayBet[] }) {
  const settled = bets.filter((b) => isSettled(b.outcome));
  const open = bets.filter((b) => !isSettled(b.outcome));
  const result = settled.reduce((a, b) => a + settledProfit(b), 0);
  const win = open.reduce((a, b) => a + b.stakeUnits * (b.odds - 1), 0);
  const stake = open.reduce((a, b) => a + b.stakeUnits, 0);
  return (
    <span className="ap-day-money ap-num">
      {settled.length > 0 && <b className={profitTone(result)}>{signedUnits(result)}</b>}
      {open.length > 0 && (
        <>
          <span className="pos">{uFmt(win, true)}</span>
          <span className="neg">{uFmt(-stake)}</span>
        </>
      )}
    </span>
  );
}

const when = (b: DayBet, dated: boolean) => {
  const clock = hasClock(b) ? clockTime(b.eventAt!) : null;
  if (!dated) return clock ?? "—";
  return dateShort(b.eventAt ?? b.placedAt);
};

interface RowProps {
  dated: boolean;
  /** Ids waiting to be graded: their time turns amber. */
  due?: ReadonlySet<string>;
  onPick: (b: DayBet) => void;
}

const timeTone = (bets: DayBet[], due?: ReadonlySet<string>) =>
  bets.some((b) => due?.has(b.id)) ? " is-due" : bets.some((b) => !isSettled(b.outcome)) ? " is-open" : "";

function BetRow({ bet, dated, due, nested, onPick }: RowProps & { bet: DayBet; nested?: boolean }) {
  const open = !isSettled(bet.outcome);
  return (
    <button
      type="button"
      className={"ap-day-row" + (nested ? " is-nested" : "")}
      onClick={() => onPick(bet)}
      title={open ? "Rätta spelet" : "Visa eller korrigera rättningen"}
    >
      <span className={"ap-day-time ap-num" + timeTone([bet], due)}>{nested ? "" : when(bet, dated)}</span>
      <span className="ap-day-main">
        <span className="ap-day-sel">{bet.selection || "—"}</span>
        <span className="ap-day-event">
          {nested ? (
            <span className="ap-num">{bet.odds.toFixed(2)} · {uFmt(bet.stakeUnits)}</span>
          ) : (
            <>
              <SportMark sport={bet.sport} /> {bet.event}
            </>
          )}
        </span>
      </span>
      <Money bets={[bet]} />
    </button>
  );
}

function MatchRow({ bets, dated, due, onPick }: RowProps & { bets: DayBet[] }) {
  const [expanded, setExpanded] = useState(false);
  const first = bets[0];
  return (
    <>
      <button type="button" className="ap-day-row" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
        <span className={"ap-day-time ap-num" + timeTone(bets, due)}>{when(first, dated)}</span>
        <span className="ap-day-main">
          <span className="ap-day-sel">{first.event}</span>
          <span className="ap-day-event">
            <SportMark sport={first.sport} /> {bets.length} spel {expanded ? "▴" : "▾"}
          </span>
        </span>
        <Money bets={bets} />
      </button>
      {expanded && bets.map((b) => <BetRow key={b.id} bet={b} dated={dated} nested onPick={onPick} />)}
    </>
  );
}

export function DayRows({ bets, dated = false, due, onPick }: Omit<RowProps, "dated"> & { bets: DayBet[]; dated?: boolean }) {
  return (
    <>
      {groupByMatch(bets).map((g) =>
        g.length === 1 ? (
          <BetRow key={g[0].id} bet={g[0]} dated={dated} due={due} onPick={onPick} />
        ) : (
          <MatchRow key={g[0].id} bets={g} dated={dated} due={due} onPick={onPick} />
        )
      )}
    </>
  );
}
