"use client";

// Dagsläget: how today is going, where it can end, and every bet of the day in
// time order around a "now" line. What belongs where is decided in lib/today;
// this file only draws it and keeps the clock moving.

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Card } from "@/components/ui";
import { SettlementDialog } from "@/components/SettlementDialog";
import { DayRows, profitTone, signedUnits } from "./DayRows";
import { krFmt, uFmt, dateShort } from "@/lib/format";
import { clockTime } from "@/lib/time";
import { buildDay, groupByMatch, hasClock, type DayBet, type DayView, type LastDay } from "@/lib/today";

/** Refetches at 06:00 before giving up, in case the clocks simply disagree. */
const ROLLOVER_TRIES = 10;
/** Matches shown under a closed "Senare" where there is room beside the day. */
const PREVIEW = 5;
/** Settled bets beyond this fold into one line, so what is left stays in view. */
const FOLD_DONE_OVER = 5;

const WEEKDAYS = ["sön", "mån", "tis", "ons", "tor", "fre", "lör"];
const dayLabel = (iso: string) => {
  const noon = iso + "T12:00:00Z";
  return `${WEEKDAYS[new Date(noon).getUTCDay()]} ${dateShort(noon)}`;
};
const tone = (n: number) => " " + profitTone(n);
const startMs = (b: DayBet) => Date.parse(b.eventAt ?? b.placedAt);
const sumStake = (bets: DayBet[]) => bets.reduce((a, b) => a + b.stakeUnits, 0);

/** The current time, refreshed every half minute and when the tab comes back. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = setInterval(tick, 30_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  return now;
}

function Meter({ view }: { view: DayView }) {
  const span = view.ceilUnits - view.floorUnits;
  if (span <= 0) return null;
  const at = ((view.resultUnits - view.floorUnits) / span) * 100;
  return (
    <div className="ap-day-meter">
      <div className="ap-day-bar" aria-hidden="true">
        <i className="is-down" style={{ width: `${at}%` }} />
        <i className="is-up" style={{ width: `${100 - at}%` }} />
        <b style={{ left: `${at}%` }} />
      </div>
      <div className="ap-day-ends ap-num">
        <span className="neg">{uFmt(view.floorUnits, true)} om allt förloras</span>
        <span className="pos">{uFmt(view.ceilUnits, true)} om allt vinns</span>
      </div>
    </div>
  );
}

function Fold({ title, bets, preview = 0, onPick }: { title: string; bets: DayBet[]; preview?: number; onPick: (b: DayBet) => void }) {
  const [open, setOpen] = useState(false);
  if (bets.length === 0) return null;
  const fold = (
    <details className="ap-day-fold" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <span className="ap-card-title">
          {title}
          <span className="ap-count-badge">{bets.length}</span>
        </span>
        <span className="ap-num ap-t-dim">{uFmt(sumStake(bets))}</span>
      </summary>
      <DayRows bets={bets} dated onPick={onPick} />
    </details>
  );
  if (!preview || open) return fold;
  return (
    <>
      {fold}
      <div className="ap-day-preview">
        <DayRows bets={groupByMatch(bets).slice(0, preview).flat()} dated onPick={onPick} />
      </div>
    </>
  );
}

export function DayPanel({
  day,
  bets,
  lastDay,
  unit,
  onChanged,
}: {
  /** The betting day the server picked these bets for. */
  day: string;
  bets: DayBet[];
  lastDay: LastDay | null;
  unit: number;
  /** After a bet is graded, and when the betting day rolls over at 06:00. */
  onChanged: () => void;
}) {
  const now = useNow();
  const view = useMemo(() => buildDay(bets, now), [bets, now]);
  const [picked, setPicked] = useState<DayBet | null>(null);
  const [showDone, setShowDone] = useState(false);

  // A tab left open overnight needs the new day's settled rows from the server.
  // Asked again on every tick until it arrives, since the first try often runs
  // before a waking computer has its network back.
  const tries = useRef(0);
  useEffect(() => {
    if (view.day <= day) {
      tries.current = 0;
    } else if (tries.current < ROLLOVER_TRIES) {
      tries.current++;
      onChanged();
    }
  }, [view.day, day, now, onChanged]);

  const foldDone = view.done.length > FOLD_DONE_OVER;
  const due = useMemo(() => new Set(view.overdue.map((b) => b.id)), [view.overdue]);
  const left = [...view.untimed, ...view.started, ...view.upcoming].filter((b) => !due.has(b.id)).length;
  // Everything above the "now" line in time order, unless the settled ones fold.
  const past = foldDone
    ? view.started
    : [...view.done, ...view.started].sort((a, b) => startMs(a) - startMs(b));
  const next = view.later[0];

  return (
    <>
      <div className="ap-board c21 ap-day">
        <Card style={{ padding: 0 }}>
          <div className="ap-day-hero">
            <div className="ap-day-head">
              <h2 className="ap-card-title">Dagens resultat</h2>
              <span className="ap-num ap-t-dim">{dayLabel(view.day)}</span>
            </div>
            {view.isEmpty ? (
              <div className="ap-day-empty">
                <strong>Inga spel i dag</strong>
                {next && (
                  <span>
                    Nästa: <span className="ap-num">{dateShort(next.eventAt ?? next.placedAt)}{hasClock(next) ? ` ${clockTime(next.eventAt!)}` : ""}</span> · {next.selection || next.event}
                  </span>
                )}
                {lastDay && (
                  <span>
                    Senast: <span className="ap-num">{dayLabel(lastDay.day)}</span> · {lastDay.bets} spel ·{" "}
                    <b className={"ap-num" + tone(lastDay.profitUnits)}>{signedUnits(lastDay.profitUnits)}</b>
                  </span>
                )}
              </div>
            ) : (
              <>
                <div className="ap-day-result">
                  <strong className={"ap-num" + tone(view.resultUnits)}>{signedUnits(view.resultUnits)}</strong>
                  <span className="ap-num ap-t-dim">{krFmt(view.resultUnits * unit, Math.round(view.resultUnits * unit) !== 0)}</span>
                </div>
                <Meter view={view} />
              </>
            )}
          </div>

          {view.overdue.length > 0 && (
            <Link href="/rattning" className="ap-day-todo">
              <b>{view.overdue.length} spel att rätta</b>
              <span>Rätta →</span>
            </Link>
          )}

          {view.untimed.length > 0 && (
            <>
              <div className="ap-day-label">Utan tid</div>
              <DayRows bets={view.untimed} onPick={setPicked} />
            </>
          )}

          {foldDone && (
            <button type="button" className="ap-day-done" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
              <span>{view.done.length} klara {showDone ? "▴" : "▾"}</span>
              <b className={"ap-num" + tone(view.resultUnits)}>{signedUnits(view.resultUnits)}</b>
            </button>
          )}
          {foldDone && showDone && <DayRows bets={view.done} onPick={setPicked} />}
          <DayRows bets={past} due={due} onPick={setPicked} />
          {left > 0 && (
            <div className="ap-day-now ap-num">
              <span>nu {clockTime(now)}</span>
              <span>{left} kvar</span>
            </div>
          )}
          <DayRows bets={view.upcoming} onPick={setPicked} />
        </Card>

        <Card style={{ padding: 0 }}>
          <Fold title="Senare" bets={view.later} preview={PREVIEW} onPick={setPicked} />
          <Fold title="Långtidsspel" bets={view.longTerm} onPick={setPicked} />
          <div className="ap-day-foot">
            <Link className="ap-link" href="/bets?res=pending">Alla öppna →</Link>
            <Link className="ap-link" href="/bets">Alla spel →</Link>
          </div>
        </Card>
      </div>

      <SettlementDialog
        bet={picked}
        onClose={() => setPicked(null)}
        onChanged={() => {
          setPicked(null);
          onChanged();
        }}
      />
    </>
  );
}
