"use client";

// One bet in the phone list: two lines of text, the price, and the outcome.
// Everything that is only needed now and then folds out under it. Open bets
// keep win and loss on the row itself, since grading is the common errand.

import { I, IC } from "@/components/icons";
import { profitTone, signedUnits, stakeFmt } from "@/lib/format";
import { settledProfit } from "@/lib/betting";
import { clockTime } from "@/lib/time";
import { hasClock } from "@/lib/today";
import type { BetListDTO } from "@/lib/types";

/** "20:45", or nothing when only the date is known. */
export const startTime = (b: Pick<BetListDTO, "eventAt" | "placedAt" | "sport">): string | null =>
  hasClock(b) ? clockTime(b.eventAt!) : null;

const NEUTRAL: Partial<Record<BetListDTO["outcome"], string>> = { push: "Push", void: "Void" };

export function BetLine({
  bet,
  tone,
  expanded,
  onToggle,
  onSettle,
  children,
}: {
  bet: BetListDTO;
  /** is-win | is-loss | is-open | is-neutral */
  tone: string;
  expanded: boolean;
  onToggle: () => void;
  onSettle: (outcome: "win" | "loss") => void;
  /** Shown when the row is folded out. */
  children: React.ReactNode;
}) {
  const open = bet.outcome === "pending";
  const time = startTime(bet);
  const profit = open ? 0 : settledProfit(bet);
  const detailId = `bet-${bet.id}`;
  return (
    <div className={`ap-line ${tone}${expanded ? " is-expanded" : ""}`}>
      <div className="ap-line-row">
        <button type="button" className="ap-line-main" aria-expanded={expanded} aria-controls={detailId} onClick={onToggle}>
          <span className="ap-line-text">
            <span className="ap-line-sel">{bet.selection || "—"}</span>
            <span className="ap-line-event">
              {time && <span className="ap-num">{time} · </span>}
              {bet.event}
            </span>
          </span>
          <span className="ap-line-price ap-num">
            <span>{bet.odds.toFixed(2)}</span>
            <span>{stakeFmt(bet.stakeUnits)}</span>
          </span>
          {!open && (
            <span className={`ap-line-result ap-num ${profitTone(profit)}`}>
              {NEUTRAL[bet.outcome] && Math.abs(profit) < 0.05 ? NEUTRAL[bet.outcome] : signedUnits(profit)}
            </span>
          )}
        </button>
        {open && (
          <span className="ap-line-settle">
            <button type="button" className="ap-iconbtn w" aria-label={`Markera som vunnen: ${bet.selection || bet.event}`} onClick={() => onSettle("win")}>
              <I p={IC.check} size={16} />
            </button>
            <button type="button" className="ap-iconbtn l" aria-label={`Markera som förlorad: ${bet.selection || bet.event}`} onClick={() => onSettle("loss")}>
              <I p={IC.closeCircle} size={16} />
            </button>
          </span>
        )}
      </div>
      {expanded && (
        <div className="ap-line-detail" id={detailId}>
          {children}
        </div>
      )}
    </div>
  );
}
