import { dayLabel, profitTone, signedUnits } from "@/lib/format";
import type { DayTotal } from "@/lib/betDays";

/** "tis 22 dec · 8 spel · 5 öppna        −19,2u" above each day of the list. */
export function DayHeading({ day, total }: { day: string; total: DayTotal | undefined }) {
  if (!total) return null;
  const settled = total.bets - total.open;
  return (
    <h2 className="ap-dayhead">
      <span className="ap-num">
        <b>{dayLabel(day)}</b> · {total.bets} spel
        {total.open > 0 && <span className="is-open"> · {total.open} {total.open === 1 ? "öppet" : "öppna"}</span>}
      </span>
      {settled > 0 && <span className={`ap-num ${profitTone(total.profitUnits)}`}>{signedUnits(total.profitUnits)}</span>}
    </h2>
  );
}
