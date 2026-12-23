"use client";

// "Bra eller tur": the ROI with the interval chance leaves it, for everything
// and per sport. All the arithmetic lives in lib/luck; this only draws it.

import { useMemo } from "react";
import { Card } from "./ui";
import { MiniStat } from "./stats";
import { sportLabel } from "@/lib/constants";
import { luckReport, roundOneIn, MIN_MATCHES, type LuckStat, type LuckVerdict } from "@/lib/luck";
import { krFmt, pctFmt } from "@/lib/format";
import type { BetListDTO } from "@/lib/types";

const VERDICTS: Record<LuckVerdict, { text: string; tone: string }> = {
  sure_plus: { text: "Säkert plus", tone: "pos" },
  likely_plus: { text: "Troligen plus", tone: "pos" },
  unclear: { text: "Går inte att säga", tone: "" },
  likely_minus: { text: "Troligen minus", tone: "neg" },
  sure_minus: { text: "Säkert minus", tone: "neg" },
};

/** The axis never runs wider than this; a longer interval is cut at the edge. */
const MAX_AXIS = 30;

const tone = (n: number | null) => (n == null ? "" : n >= 0 ? "pos" : "neg");

function span(s: LuckStat): string {
  return `${pctFmt(s.loPct, true)} till ${pctFmt(s.hiPct, true)}`;
}

function Row({ name, s, axis, total = false }: { name: string; s: LuckStat; axis: number; total?: boolean }) {
  const v = VERDICTS[s.verdict];
  const at = (pct: number) => ((Math.max(-axis, Math.min(axis, pct)) + axis) / (2 * axis)) * 100;
  const lo = at(s.loPct);
  const hi = at(s.hiPct);
  return (
    <li className={"ap-luck-row" + (total ? " is-total" : "")}>
      <span className="ap-luck-name">
        <span className="ap-ell">{name}</span>
        <small className="ap-num">{s.bets.toLocaleString("sv-SE")} spel</small>
      </span>
      <span className="ap-luck-axis" aria-hidden="true">
        <i className="ap-luck-zero" />
        <i
          className={"ap-luck-span " + v.tone + (s.loPct < -axis ? " cut-lo" : "") + (s.hiPct > axis ? " cut-hi" : "")}
          style={{ left: `${lo}%`, width: `${hi - lo}%` }}
        />
        {Math.abs(s.roiPct) <= axis && <i className={"ap-luck-dot " + v.tone} style={{ left: `${at(s.roiPct)}%` }} />}
      </span>
      <span className="ap-num ap-luck-roi">
        <b className={tone(s.roiPct)}>{pctFmt(s.roiPct, true)}</b>
        <small>{span(s)}</small>
      </span>
      <span className={"ap-luck-verdict " + v.tone}>{v.text}</span>
    </li>
  );
}

export function LuckCard({
  bets,
  unit,
  minSportBets,
}: {
  bets: BetListDTO[];
  unit: number;
  /** Sample floor per sport — scales with the selected window. */
  minSportBets: number;
}) {
  const report = useMemo(() => luckReport(bets, minSportBets), [bets, minSportBets]);

  if (!report) {
    return (
      <Card style={{ padding: 0, marginBottom: 12 }}>
        <p className="ap-note ap-luck-empty">Färre än {MIN_MATCHES} avgjorda matcher. Välj en längre period.</p>
      </Card>
    );
  }

  const { overall, sports } = report;
  const rows = [overall, ...sports];
  const widest = Math.max(...rows.map((r) => Math.max(Math.abs(r.loPct), Math.abs(r.hiPct))));
  const axis = Math.min(MAX_AXIS, Math.max(10, Math.ceil(widest / 10) * 10));
  const chance = roundOneIn(report.oneIn);

  return (
    <Card style={{ padding: 0, marginBottom: 12 }}>
      <div className="ap-luck-stats">
        <MiniStat label="Resultat" value={krFmt(overall.profitUnits * unit, true)} tone={tone(overall.profitUnits)} />
        <MiniStat
          label={overall.profitUnits >= 0 ? "Så bra av ren tur" : "Så dåligt av ren otur"}
          value={`${chance.capped ? "under " : ""}1 av ${chance.value.toLocaleString("sv-SE")}`}
        />
        <MiniStat label="ROI utan bästa matchen" value={pctFmt(report.roiWithoutBest, true)} tone={tone(report.roiWithoutBest)} />
        {report.roiWithoutTop10 != null && (
          <MiniStat label="ROI utan 10 bästa" value={pctFmt(report.roiWithoutTop10, true)} tone={tone(report.roiWithoutTop10)} />
        )}
      </div>
      <div className="ap-luck-scale" aria-hidden="true">
        <span className="ap-num">
          <i>−{axis}%</i>
          <i>0</i>
          <i>+{axis}%</i>
        </span>
        <span>ROI · troligt spann</span>
      </div>
      <ul className="ap-luck-rows">
        <Row name="Alla spel" s={overall} axis={axis} total />
        {sports.map((s) => (
          <Row key={s.sport ?? "-"} name={s.sport ? sportLabel(s.sport) : "Utan sport"} s={s} axis={axis} />
        ))}
      </ul>
    </Card>
  );
}
