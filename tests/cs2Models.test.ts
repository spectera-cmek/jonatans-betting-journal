import { describe, it, expect } from "vitest";
import {
  conversionRates,
  fitRatings,
  pistolObsFromMap,
  pistolWinProb,
  roundWinProb,
  lineupsFromPlayers,
  matchSpread,
  TOP_TIER_SPREAD,
  sideObsFromMap,
  timeWeight,
  DEFAULT_CONV2,
} from "../lib/cs2/ratings";
import { flipDistribution, handicapProbs, mapDistribution, roundsPmf, type MapInputs } from "../lib/cs2/mapModel";
import { SERIES_FORM_SD, knownVeto, pSplit, seriesProbs, vetoDistribution, vetoProfile, vetoSequence } from "../lib/cs2/veto";
import { headshotPmf, killPmfForMap, killRates, medianLine, pmfMean, seriesPmf, DEFAULT_LEAGUE_PRIOR } from "../lib/cs2/killModel";
import { firstKillProb, log5, openingRates, playerFirstKillProb } from "../lib/cs2/openingModel";
import { CS2_BLEND_W, DEFAULT_CS2_BLEND_W, cs2BlendW, priceTwoWay } from "../lib/cs2/pricing";
import { buildAngles } from "../lib/cs2/angles";
import { buildMatchupView, modelProb, priceLine, propLadder, suggestedScope, type MatchupContext } from "../lib/cs2/matchup";
import type { RoundOutcome } from "../lib/cs2/types";

const even: MapInputs = { pCtA: 0.53, pCtB: 0.53, pistolCtA: 0.5, pistolCtB: 0.5, conv2: 0.8, conv3: 0.7, pAStartsCt: 0.5, sigma: 0.3 };

function moments(pmf: number[]) {
  const sum = pmf.reduce((a, b) => a + (b ?? 0), 0);
  const mean = pmf.reduce((a, b, k) => a + (b ?? 0) * k, 0);
  const v = pmf.reduce((a, b, k) => a + (b ?? 0) * k * k, 0) - mean * mean;
  return { sum, mean, sd: Math.sqrt(v) };
}

describe("ratings", () => {
  it("bygger observationer ur kartor och rundhistorik", () => {
    const m = { mapName: "nuke", team1Id: 1, team2Id: 2, team1CtRounds: 8, team1TRounds: 5, team2CtRounds: 7, team2TRounds: 2 };
    expect(sideObsFromMap(m, 1)).toEqual([
      { map: "nuke", ctTeam: 1, tTeam: 2, ctWins: 8, rounds: 10, w: 1, team1: 1 },
      { map: "nuke", ctTeam: 2, tTeam: 1, ctWins: 7, rounds: 12, w: 1, team1: 1 },
    ]);
    expect(sideObsFromMap({ ...m, team1CtRounds: null }, 1)).toEqual([]);
    const hist: RoundOutcome[] = [
      { n: 1, winner: "team2", side: "t", reason: "elimination" },
      { n: 13, winner: "team1", side: "ct", reason: "elimination" },
    ];
    expect(pistolObsFromMap({ team1Id: 1, team2Id: 2, roundHistory: hist }, 1)).toEqual([
      { ctTeam: 1, tTeam: 2, ctWon: false, w: 1 },
      { ctTeam: 1, tTeam: 2, ctWon: true, w: 1 },
    ]);
    expect(timeWeight(new Date("2026-01-01"), new Date("2026-05-01"), 120)).toBeCloseTo(0.5, 1);
  });

  it("konvertering efter pistol krymps mot standardvärdet", () => {
    expect(conversionRates([]).conv2).toBeCloseTo(DEFAULT_CONV2);
    const always = Array(200).fill([
      { n: 1, winner: "team1" },
      { n: 2, winner: "team1" },
      { n: 3, winner: "team1" },
    ]);
    const c = conversionRates(always);
    expect(c.conv2).toBeGreaterThan(0.95);
    expect(c.n2).toBe(200);
  });

  it("hittar det starkare laget och kartans CT-fördel", () => {
    const obs = [];
    for (let i = 0; i < 20; i++) {
      // Lag 1 vinner 70 % som CT och 55 % som T mot lag 2 och 3.
      for (const opp of [2, 3]) {
        obs.push({ map: "nuke", ctTeam: 1, tTeam: opp, ctWins: 7, rounds: 10, w: 1 });
        obs.push({ map: "nuke", ctTeam: opp, tTeam: 1, ctWins: 9, rounds: 20, w: 1 });
      }
      obs.push({ map: "nuke", ctTeam: 2, tTeam: 3, ctWins: 6, rounds: 10, w: 1 });
      obs.push({ map: "nuke", ctTeam: 3, tTeam: 2, ctWins: 6, rounds: 10, w: 1 });
    }
    const pistols = Array.from({ length: 40 }, (_, i) => ({ ctTeam: 1, tTeam: 2, ctWon: i % 4 !== 0, w: 1 }));
    const model = fitRatings(obs, pistols, { conv2: 0.8, conv3: 0.7 });
    expect(roundWinProb(model, "nuke", 1, 2)).toBeGreaterThan(roundWinProb(model, "nuke", 2, 1));
    expect(roundWinProb(model, "nuke", 1, 2)).toBeGreaterThan(0.6);
    // Okänt lag och okänd karta faller tillbaka mot neutralt.
    expect(roundWinProb(model, "inferno", 9, 8)).toBeCloseTo(0.5, 5);
    expect(pistolWinProb(model, 1, 2)).toBeGreaterThan(0.55);
    // Dämpad lagskillnad mellan topplag: närmare mitten, samma favorit.
    const full = roundWinProb(model, "nuke", 1, 2);
    const damped = roundWinProb(model, "nuke", 1, 2, undefined, TOP_TIER_SPREAD);
    expect(damped).toBeLessThan(full);
    expect(damped).toBeGreaterThan(roundWinProb(model, "nuke", 1, 2, undefined, 0));
    expect(roundWinProb(model, "nuke", 1, 2, undefined, 0)).toBeCloseTo(roundWinProb(model, "nuke", 2, 1, undefined, 0), 1);
  });
  it("spelarläge: en spelare tar med sig sin nivå till ett nytt lag", () => {
    // Lag 1 (spelare 1–5) och lag 3 (11–15) möter lag 2 (6–10). I lag 1 och
    // lag 3 spelar varannan karta en stjärna (1) resp. en svag (11) som femte man.
    const obs = [];
    for (let i = 0; i < 40; i++) {
      const star = i % 2 === 0;
      const l1 = star ? [1, 2, 3, 4, 5] : [16, 2, 3, 4, 5];
      const l3 = star ? [11, 12, 13, 14, 15] : [17, 12, 13, 14, 15];
      const l2 = [6, 7, 8, 9, 10];
      const lu = (a: number[], b: number[], ta: number, tb: number) => lineupsFromPlayers([...a.map((p) => ({ playerId: p, teamId: ta })), ...b.map((p) => ({ playerId: p, teamId: tb }))]);
      const m = (ta: number, tb: number, a: number, d: number, c: number, b: number) => ({ mapName: "nuke", team1Id: ta, team2Id: tb, team1CtRounds: a, team1TRounds: b, team2CtRounds: c, team2TRounds: d });
      // Med stjärnan vinner laget klart, utan är det jämnt.
      obs.push(...sideObsFromMap(m(1, 2, star ? 9 : 6, star ? 3 : 6, star ? 3 : 6, star ? 8 : 6), 1, lu(l1, l2, 1, 2)));
      obs.push(...sideObsFromMap(m(3, 2, 6, 6, 6, 6), 1, lu(l3, l2, 3, 2)));
    }
    const model = fitRatings(obs, [], { conv2: 0.8, conv3: 0.7 }, { tauPlayer: 1.2, tauTeam: 0.3, iterations: 60 });
    expect(model.playerCt![1]).toBeGreaterThan(model.playerCt![16]);
    const withStar = roundWinProb(model, "nuke", 3, 2, undefined, 1, { 3: [1, 12, 13, 14, 15], 2: [6, 7, 8, 9, 10] });
    const usual = roundWinProb(model, "nuke", 3, 2, undefined, 1, { 3: [11, 12, 13, 14, 15], 2: [6, 7, 8, 9, 10] });
    const unknown = roundWinProb(model, "nuke", 3, 2, undefined, 1, { 3: [99, 12, 13, 14, 15], 2: [6, 7, 8, 9, 10] });
    expect(withStar).toBeGreaterThan(usual + 0.01);
    expect(Math.abs(unknown - usual)).toBeLessThan(withStar - usual);
    // Utan uppgivna femmor används lagets senaste.
    expect(model.lineups![2]).toEqual([6, 7, 8, 9, 10]);
    // Lagläget (utan tauPlayer) har inga spelarvärden.
    expect(fitRatings(obs, [], { conv2: 0.8, conv3: 0.7 }).playerCt).toBeUndefined();
  });
  it("dämpar bara när båda lagen är topplag", () => {
    expect(matchSpread(true, true)).toBe(TOP_TIER_SPREAD);
    expect(matchSpread(true, false)).toBe(1);
    expect(matchSpread(false, false)).toBe(1);
  });
});

describe("ratings återskapar en känd liga", () => {
  it("hittar sanna rundsannolikheter inom några procentenheter", () => {
    const sig = (x: number) => 1 / (1 + Math.exp(-x));
    const ctTrue: Record<number, number> = { 1: 0.4, 2: 0.2, 3: 0, 4: -0.1, 5: -0.2, 6: -0.3 };
    const tTrue: Record<number, number> = { 1: 0.3, 2: 0.1, 3: 0.1, 4: 0, 5: -0.2, 6: -0.3 };
    const mu = 0.15;
    const obs = [];
    for (let rep = 0; rep < 10; rep++)
      for (let a = 1; a <= 6; a++)
        for (let b = 1; b <= 6; b++) {
          if (a === b) continue;
          const p = sig(mu + ctTrue[a] - tTrue[b]);
          obs.push({ map: "mirage", ctTeam: a, tTeam: b, ctWins: Math.round(12 * p * 10) / 10, rounds: 12, w: 1 });
        }
    const model = fitRatings(obs, [], { conv2: 0.8, conv3: 0.7 });
    let worst = 0;
    for (let a = 1; a <= 6; a++)
      for (let b = 1; b <= 6; b++) {
        if (a === b) continue;
        worst = Math.max(worst, Math.abs(roundWinProb(model, "mirage", a, b) - sig(mu + ctTrue[a] - tTrue[b])));
      }
    // Krympningen drar något mot mitten — men inte mer än några procent.
    expect(worst).toBeLessThan(0.04);
  });

  it("pistolanpassningen konvergerar mot rätt håll", () => {
    const pistols = Array.from({ length: 200 }, (_, i) => ({ ctTeam: 1, tTeam: 2, ctWon: i % 4 !== 0, w: 1 }));
    const model = fitRatings([], pistols, { conv2: 0.8, conv3: 0.7 });
    const p = pistolWinProb(model, 1, 2);
    expect(p).toBeGreaterThan(0.65);
    expect(p).toBeLessThan(0.78);
  });

  it("hittar lag 1-fördelen när lag 1 vinner oftare", () => {
    // Sex jämbördiga lag; den som listas som lag 1 vinner 58 % av rundorna.
    const obs = [];
    for (let rep = 0; rep < 10; rep++)
      for (let a = 1; a <= 6; a++)
        for (let b = 1; b <= 6; b++) {
          if (a === b) continue;
          // a är lag 1: 7 av 12 som CT, 7 av 12 som T (motståndaren vinner 5 som CT).
          obs.push({ map: "mirage", ctTeam: a, tTeam: b, ctWins: 7, rounds: 12, w: 1, team1: a });
          obs.push({ map: "mirage", ctTeam: b, tTeam: a, ctWins: 5, rounds: 12, w: 1, team1: a });
        }
    const model = fitRatings(obs, [], { conv2: 0.8, conv3: 0.7 });
    expect(model.team1Bias).toBeGreaterThan(0.2);
    expect(roundWinProb(model, "mirage", 1, 2, 1)).toBeGreaterThan(roundWinProb(model, "mirage", 1, 2, 2));
    // Utan känt lag 1: ingen fördel åt något håll.
    const off = fitRatings(obs, [], { conv2: 0.8, conv3: 0.7 }, { tauTeam1: 0 });
    expect(off.team1Bias).toBe(0);
  });

  it("rundspridningen gör få kartor mindre övertygande", () => {
    // Lag 1 vann 10 av 12 CT-rundor i en enda karta.
    const obs = [{ map: "nuke", ctTeam: 1, tTeam: 2, ctWins: 10, rounds: 12, w: 1 }];
    const naive = fitRatings(obs, [], { conv2: 0.8, conv3: 0.7 }, { roundDispersion: 1 });
    const damped = fitRatings(obs, [], { conv2: 0.8, conv3: 0.7 }, { roundDispersion: 4 });
    const pNaive = roundWinProb(naive, "nuke", 1, 2);
    const pDamped = roundWinProb(damped, "nuke", 1, 2);
    expect(pNaive).toBeGreaterThan(pDamped);
    expect(pDamped).toBeGreaterThan(0.5);
  });
});

describe("kartmodellen", () => {
  const d = mapDistribution(even);
  it("summerar till 1 och har bara giltiga slutställningar", () => {
    expect(d.outcomes.reduce((a, o) => a + o.p, 0)).toBeCloseTo(1, 9);
    for (const o of d.outcomes) {
      const reg = o.aReg === 13 || o.bReg === 13;
      const ot = o.aReg === 12 && o.bReg === 12 && Math.abs(o.aOt - o.bOt) >= 1;
      expect(reg || ot).toBe(true);
      if (reg) expect(o.aOt + o.bOt).toBe(0);
    }
    expect(moments(d.roundsPmf).sum).toBeCloseTo(1, 9);
  });

  it("jämna lag: 50 %, rimligt antal rundor och övertid", () => {
    expect(d.pAWin).toBeCloseTo(0.5, 6);
    expect(d.expRounds).toBeGreaterThan(20);
    expect(d.expRounds).toBeLessThan(24);
    expect(d.pOt).toBeGreaterThan(0.06);
    expect(d.pOt).toBeLessThan(0.25);
    const h = handicapProbs(d, -1.5);
    const h2 = handicapProbs(flipDistribution(d), -1.5);
    expect(h.pCover).toBeCloseTo(h2.pCover, 6);
  });

  it("starkt lag vinner oftare och kartan blir kortare", () => {
    const strong = mapDistribution({ ...even, pCtA: 0.66, pCtB: 0.42 });
    expect(strong.pAWin).toBeGreaterThan(0.75);
    expect(strong.expRounds).toBeLessThan(d.expRounds);
  });

  it("formeffekten breddar fördelningen", () => {
    const narrow = mapDistribution({ ...even, sigma: 0 });
    const wide = mapDistribution({ ...even, sigma: 0.6 });
    const margin = (dist: typeof d) => {
      let v = 0;
      for (const o of dist.outcomes) v += o.p * Math.pow(o.aReg + o.aOt - o.bReg - o.bOt, 2);
      return v;
    };
    expect(margin(wide)).toBeGreaterThan(margin(narrow));
  });

  it("rundor utan övertid stannar på 24", () => {
    const pmf = roundsPmf(d, false);
    expect(pmf.length).toBe(25);
    expect(moments(pmf).sum).toBeCloseTo(1, 9);
  });
});

describe("veto och serie", () => {
  const pool = ["ancient", "anubis", "dust2", "inferno", "mirage", "nuke", "train"];
  it("följer formatens vetoordning", () => {
    expect(vetoSequence("bo3", 7).map((s) => s.action)).toEqual(["ban", "ban", "pick", "pick", "ban", "ban", "decider"]);
    expect(vetoSequence("bo1", 7).filter((s) => s.action === "ban")).toHaveLength(6);
    expect(vetoSequence("bo5", 7).filter((s) => s.action === "pick")).toHaveLength(4);
  });

  it("permaban spelas nästan aldrig och favoritpick ofta", () => {
    const now = new Date("2026-10-01");
    const rows = [];
    for (let i = 0; i < 12; i++) {
      rows.push({ teamId: 1, action: "ban", mapName: "anubis", at: now });
      rows.push({ teamId: 1, action: "pick", mapName: "nuke", at: now });
      rows.push({ teamId: 2, action: "ban", mapName: "train", at: now });
    }
    const v = vetoDistribution("bo3", pool, vetoProfile(rows, 1, pool, now), vetoProfile(rows, 2, pool, now));
    expect(v.paths.reduce((a, p) => a + p.p, 0)).toBeCloseTo(1, 9);
    const played = (m: string) => v.marginal[m].p1 + v.marginal[m].p2 + v.marginal[m].p3;
    expect(played("anubis")).toBeLessThan(0.1);
    expect(played("nuke")).toBeGreaterThan(0.6);
    expect(Object.values(v.marginal).reduce((a, x) => a + x.p1, 0)).toBeCloseTo(1, 9);
  });

  it("serien ur kartorna (oberoende kartor)", () => {
    const v = knownVeto(["nuke", "mirage", "inferno"], pool);
    const s = seriesProbs("bo3", v, () => 0.5, 0);
    expect(s.pA).toBeCloseTo(0.5);
    expect(s.scores["2,0"]).toBeCloseTo(0.25);
    expect(s.pMapPlayed[2]).toBeCloseTo(0.5);
    const sure = seriesProbs("bo3", v, () => 1);
    expect(sure.pA).toBeCloseTo(1, 12);
    expect(sure.pMapPlayed[2]).toBeCloseTo(0, 12);
  });

  it("serieformen: färre avgörande kartor, symmetrisk, kartans p bevarad", () => {
    const v = knownVeto(["nuke", "mirage", "inferno"], pool);
    const even = seriesProbs("bo3", v, () => 0.5);
    expect(SERIES_FORM_SD).toBeGreaterThan(0);
    expect(even.pA).toBeCloseTo(0.5, 9);
    expect(even.scores["2,0"]).toBeCloseTo(even.scores["0,2"], 9);
    expect(Object.values(even.scores).reduce((a, p) => a + p, 0)).toBeCloseTo(1, 9);
    // 2–0 och 0–2 blir vanligare än med oberoende kartor: karta 3 spelas mer sällan.
    expect(even.pMapPlayed[2]).toBeLessThan(0.48);
    expect(even.pMapPlayed[2]).toBeGreaterThan(0.4);
    expect(pSplit(0.5, 0.5)).toBeCloseTo(even.pMapPlayed[2], 9);
    expect(pSplit(0.5, 0.5, 0)).toBeCloseTo(0.5, 9);
    // En favorit på 70 % per karta vinner serien mer sällan än med oberoende kartor, men oftare än en karta.
    const fav = seriesProbs("bo3", v, () => 0.7);
    const favIndependent = seriesProbs("bo3", v, () => 0.7, 0);
    expect(fav.pA).toBeLessThan(favIndependent.pA);
    expect(fav.pA).toBeGreaterThan(0.7);
    // bo1 påverkas inte alls.
    expect(seriesProbs("bo1", knownVeto(["nuke"], pool), () => 0.64).pA).toBe(0.64);
  });

  it("serieformen bevarar kartans sannolikhet i snitt", () => {
    // P(A vinner karta 1) = P(2–0) + P(A vann karta 1 och serien gick till 3) — räknat via pSplit.
    for (const [a, b] of [
      [0.5, 0.5],
      [0.7, 0.6],
      [0.3, 0.8],
    ]) {
      const v = knownVeto(["nuke", "mirage", "inferno"], pool);
      const s = seriesProbs("bo3", v, (m) => (m === "nuke" ? a : m === "mirage" ? b : 0.5));
      // P(1–1 efter två kartor) = P(karta 3 spelas).
      expect(s.pMapPlayed[2]).toBeCloseTo(pSplit(a, b), 9);
      // Summan av P(A vinner karta 1) över utfallen: 2–0 + 1–1-grenen där A tog karta 1.
      // Med bevarad marginal ska P(2–0) + P(A vann 1, B vann 2) ligga nära a.
      const aWonFirstThenLost = (pSplit(a, b) + (a - b)) / 2;
      expect(s.scores["2,0"] + aWonFirstThenLost).toBeCloseTo(a, 2);
    }
  });
});

describe("kills och headshots", () => {
  it("krymper mot ligan utan data och mot observerat med mycket data", () => {
    const none = killRates({ demo: {}, hltv: {} }, DEFAULT_LEAGUE_PRIOR, ["nuke"]);
    expect(none.nuke.kw).toBeCloseTo(DEFAULT_LEAGUE_PRIOR.kw);
    const lots = killRates(
      { demo: { nuke: { killsWon: 1100, killsLost: 300, roundsWon: 1000, rounds: 1600, headshots: 600, kills: 1400 } }, hltv: {} },
      DEFAULT_LEAGUE_PRIOR,
      ["nuke"]
    );
    expect(lots.nuke.kw).toBeCloseTo(1.1, 1);
    expect(lots.nuke.kl).toBeCloseTo(0.5, 1);
    // Bara HLTV: kills delas upp med ligans kvot.
    const hl = killRates({ demo: {}, hltv: { nuke: { kills: 900, headshots: null, roundsWon: 500, roundsLost: 500 } } }, DEFAULT_LEAGUE_PRIOR, ["nuke"]);
    expect(hl.nuke.kw / hl.nuke.kl).toBeGreaterThan(1.5);
  });

  it("kill-fördelningens medel följer rundorna", () => {
    const d = mapDistribution(even);
    const rates = { kw: 0.9, kl: 0.4, hs: 0.5, rounds: 100 };
    const pmf = killPmfForMap(rates, d, true);
    const expected = d.outcomes.reduce((a, o) => a + o.p * ((o.aReg + o.aOt) * 0.9 + (o.bReg + o.bOt) * 0.4), 0);
    expect(moments(pmf).sum).toBeCloseTo(1, 5);
    expect(pmfMean(pmf)).toBeCloseTo(expected, 3);
    expect(pmfMean(headshotPmf(pmf, 0.5))).toBeCloseTo(expected * 0.5, 3);
  });

  it("karta 1–2 är summan av kartorna", () => {
    const d = mapDistribution(even);
    const v = knownVeto(["nuke", "mirage", "inferno"], ["nuke", "mirage", "inferno"]);
    const perMap = () => killPmfForMap({ kw: 0.9, kl: 0.4, hs: 0.5, rounds: 1 }, d, true);
    const one = pmfMean(perMap());
    expect(pmfMean(seriesPmf("maps12", v, perMap).pmf)).toBeCloseTo(2 * one, 3);
    const s3 = seriesPmf("map3", v, perMap, [1, 1, 0.4]);
    expect(s3.pPlayed).toBe(0.4);
    expect(pmfMean(seriesPmf("match", v, perMap, [1, 1, 0.5], 140, () => 0.5).pmf)).toBeCloseTo(2.5 * one, 2);
  });

  it("fair line ligger vid medianen", () => {
    const pmf = [0, 0.1, 0.2, 0.4, 0.2, 0.1];
    expect(medianLine(pmf)).toBe(2.5);
  });
});

describe("öppningar och prissättning", () => {
  it("log5 och första kill", () => {
    expect(log5(0.5, 0.5)).toBeCloseTo(0.5);
    expect(log5(0.6, 0.5)).toBeCloseTo(0.6);
    const strong = openingRates(Array(200).fill({ side: "ct", firstKillBy: "own" }), [
      { key: "1", side: "ct", openingKills: 30 },
      { key: "2", side: "ct", openingKills: 10 },
    ]);
    const neutral = openingRates([], []);
    expect(firstKillProb(strong, neutral, 1)).toBeGreaterThan(0.75);
    expect(playerFirstKillProb(strong, neutral, "1", 1)).toBeGreaterThan(playerFirstKillProb(strong, neutral, "2", 1));
  });

  it("spelarens andel summeras över kartrader", () => {
    const rows = [1, 2, 3, 4, 5].flatMap((k) =>
      Array.from({ length: 10 }, () => ({ key: String(k), side: "ct" as const, openingKills: k === 1 ? 4 : 1.5 }))
    );
    const o = openingRates([], rows);
    // Spelare 1 står för 40 av 100 öppningskills.
    expect(o.players["1"].ct).toBeCloseTo((40 + 10 * 0.2) / (100 + 10), 6);
    const total = ["1", "2", "3", "4", "5"].reduce((a, k) => a + o.players[k].ct, 0);
    expect(total).toBeGreaterThan(0.9);
  });

  it("edge, fair odds och push", () => {
    const p = priceTwoWay(0.6, 0, 2.0, null, 1);
    expect(p.fairOver).toBeCloseTo(1 / 0.6);
    expect(p.edgeOver).toBeCloseTo(0.2);
    expect(p.bestSide).toBe("over");
    // Bokens två sidor avviggas och vägs in.
    const b = priceTwoWay(0.6, 0, 1.9, 1.9, 0.5);
    expect(b.pMarket).toBeCloseTo(0.5);
    expect(b.pFinal).toBeCloseTo(0.55);
    // Push: insatsen tillbaka.
    const push = priceTwoWay(0.5, 0.2, 2.0, 2.0, 1);
    expect(push.edgeOver).toBeCloseTo(2 * 0.5 * 0.8 + 0.2 - 1);
  });

  it("en linje modellen och boken är fundamentalt oense om prissätts inte", () => {
    // Fallet som gav påhittade edgar på +50 till +150 %: bokens kartlinje
    // jämfördes med modellens summa över hela serien, så modellen var nästan
    // säker på över medan boken satt nära 50/50.
    const bad = priceTwoWay(0.995, 0, 2.6, 1.45, 0.5);
    expect(bad.implausible).toBe(true);
    expect(bad.edge).toBeNull();
    expect(bad.bestSide).toBeNull();
    expect(bad.bestOdds).toBeNull();
    // Sannolikheterna finns kvar: raden ska gå att inspektera, inte spelas.
    expect(bad.pModel).toBeCloseTo(0.995);
    expect(bad.pMarket).toBeGreaterThan(0.3);

    // En stor men rimlig avvikelse är fortfarande en edge. 2,5 i log-odds
    // motsvarar ungefär tolv gånger i odds; databasens rimliga rader låg alla
    // under 1,8.
    const good = priceTwoWay(0.62, 0, 1.95, 1.85, 0.5);
    expect(good.implausible).toBe(false);
    expect(good.edge).not.toBeNull();
    expect(priceTwoWay(0.9, 0, 2.0, 2.0, 0.5).implausible).toBe(false);

    // Ett ensidigt pris räcker som jämförelse: att boken håller 2,00 på något
    // modellen kallar nästan säkert är lika misstänkt.
    expect(priceTwoWay(0.999, 0, 2.0, null, 1).implausible).toBe(true);
    // Finns inget bokpris alls finns inget att jämföra med.
    expect(priceTwoWay(0.999, 0, null, null, 1).implausible).toBe(false);
  });
});

describe("angles", () => {
  it("lyfter kartspecifik KPR och lägger edge först", () => {
    const a = buildAngles({
      players: [
        {
          playerId: 7,
          nickname: "ZywOo",
          teamId: 1,
          teamName: "Vitality",
          kprByMap: { nuke: { kpr: 1.0, maps: 8 } },
          kprAll: 0.8,
          mapsAll: 30,
          mapsForTeam: 30,
          awpRounds: 0,
          awpEarlyKills: 0,
          openingShare: null,
          openingRounds: 0,
        },
      ],
      maps: [{ mapName: "nuke", label: "Nuke", pIn12: 0.7, expRounds: 21.5, pOt: 0.1 }],
      teams: [],
      pTeam1: 0.6,
      team1Name: "Vitality",
      team2Name: "FaZe",
      leagueRounds: 21.5,
      pricedLines: [{ label: "ZywOo kills", edge: 0.08, bestSide: "over", market: "kills", playerId: 7 }],
    });
    expect(a[0].kind).toBe("edge");
    expect(a.some((x) => x.kind === "map_kpr" && x.playerId === 7)).toBe(true);
  });
});

describe("matchup utan databas", () => {
  const pool = ["nuke", "mirage", "inferno"];
  const dists = Object.fromEntries(pool.map((m) => [m, mapDistribution({ ...even, pCtA: 0.58, pCtB: 0.48 })]));
  const veto = knownVeto(pool, pool);
  const series = seriesProbs("bo3", veto, (m) => dists[m].pAWin);
  const rates = killRates({ demo: {}, hltv: {} }, DEFAULT_LEAGUE_PRIOR, pool);
  const neutral = openingRates([], []);
  const ctx: MatchupContext = {
    match: { id: 1, startAt: new Date("2026-10-10T18:00:00Z"), status: "scheduled", eventName: "Test", lan: true },
    team1: { id: 10, name: "Alpha", rank: 1, tracked: true },
    team2: { id: 20, name: "Beta", rank: 9, tracked: true },
    format: "bo3",
    pool,
    veto,
    vetoKnown: true,
    vetoManual: false,
    dists,
    series,
    pistolCt1: 0.55,
    pistolCt2: 0.5,
    opening: { team1: neutral, team2: neutral },
    players: [10, 20].flatMap((teamId, ti) =>
      [1, 2, 3, 4, 5].map((n) => ({
        playerId: teamId * 10 + n,
        nickname: `p${teamId * 10 + n}`,
        teamId,
        side: (ti === 0 ? 1 : 2) as 1 | 2,
        role: null,
        rates,
        kprByMap: {},
        kprAll: 0.7,
        mapsAll: 20,
        mapsForTeam: 20,
        demoMaps: 0,
        awpRounds: 0,
        awpEarlyKills: 0,
        openingShare: null,
        openingRounds: 0,
        boardMaps: [],
      }))
    ),
    spread: 0.8,
    lineupChanges: [],
    lineupKnown: false,
    fives: {},
    global: {
      ratings: { mapBias: {}, ct: {}, t: {}, pistolBias: 0, pistol: {}, team1Bias: 0, conv2: 0.8, conv3: 0.7, rounds: {} },
      concession: {},
      league: DEFAULT_LEAGUE_PRIOR,
      leagueRounds: 21.5,
      trainedMaps: 100,
      key: "x",
      at: 0,
    },
    teamAngles: [],
    oppTeams: {},
    warnings: [],
  };

  it("lagens sannolikheter är komplement", () => {
    const a = modelProb(ctx, { market: "match_winner", scope: "match", teamId: 10 })!;
    const b = modelProb(ctx, { market: "match_winner", scope: "match", teamId: 20 })!;
    expect(a.p + b.p).toBeCloseTo(1, 9);
    expect(a.p).toBeGreaterThan(0.5);
    const maps = modelProb(ctx, { market: "total_maps", scope: "match", line: 2.5 })!;
    expect(maps.p).toBeCloseTo(series.pMapPlayed[2], 9);
    const h = modelProb(ctx, { market: "match_handicap", scope: "match", teamId: 10, line: -1.5 })!;
    expect(h.p).toBeCloseTo(series.scores["2,0"], 9);
  });

  it("killduell: lagkamrater lika, starkare lagets spelare favorit", () => {
    // Samma rater: inom laget är duellen symmetrisk.
    const same = modelProb(ctx, { market: "kill_duel", scope: "map1", playerId: 101, player2Id: 102 })!;
    expect(same.p).toBeCloseTo(0.5, 5);
    expect(same.pPush).toBeGreaterThan(0.03);
    // Alpha vinner fler rundor → fler kills för dess spelare.
    const cross = modelProb(ctx, { market: "kill_duel", scope: "map1", playerId: 101, player2Id: 201 })!;
    const back = modelProb(ctx, { market: "kill_duel", scope: "map1", playerId: 201, player2Id: 101 })!;
    expect(cross.p).toBeGreaterThan(0.5);
    expect(cross.p + back.p).toBeCloseTo(1, 5);
    expect(cross.pPush).toBeCloseTo(back.pPush, 5);
    // Bara per karta, och två olika spelare.
    expect(modelProb(ctx, { market: "kill_duel", scope: "maps12", playerId: 101, player2Id: 201 })).toBeNull();
    expect(modelProb(ctx, { market: "kill_duel", scope: "map1", playerId: 101, player2Id: 101 })).toBeNull();
    const priced = priceLine(ctx, { market: "kill_duel", scope: "map2", playerId: 101, player2Id: 201, overOdds: 1.8, underOdds: 2.0 });
    expect(priced.label).toBe("p101 vs p201 · Killduell · Karta 2");
    expect(priced.price?.pPush).toBeGreaterThan(0);
  });

  it("duelltabellen i vyn: alla par lag 1 × lag 2 per karta", () => {
    const t0 = Date.now();
    const duels = buildMatchupView(ctx, []).duels;
    // Byggs vid varje sidladdning — ska gå fort.
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(Object.keys(duels).sort()).toEqual(["map1", "map2", "map3"]);
    expect(duels.map1).toHaveLength(25);
    const row = duels.map1!.find((r) => r.a === 101 && r.b === 201)!;
    expect(row.pA).toBeCloseTo(modelProb(ctx, { market: "kill_duel", scope: "map1", playerId: 101, player2Id: 201 })!.p, 9);
    expect(row.pA).toBeGreaterThan(0.5);
  });

  it("prissätter spelarlinjer och bygger vyn", () => {
    const priced = priceLine(ctx, { market: "kills", scope: "maps12", playerId: 101, line: 30.5, overOdds: 1.85, underOdds: 1.85 });
    expect(priced.label).toContain("p101");
    expect(priced.mean).toBeGreaterThan(25);
    expect(priced.price?.pModel).toBeGreaterThan(0);
    const view = buildMatchupView(ctx, [{ market: "kills", scope: "maps12", playerId: 101, line: 30.5, overOdds: 1.85, underOdds: 1.85 }]);
    expect(view.players).toHaveLength(10);
    expect(view.players[0].kills12?.line).toBeGreaterThan(20);
    expect(view.maps).toHaveLength(3);
    expect(view.series.pMap3).toBeCloseTo(series.pMapPlayed[2]);
    expect(view.lines[0].price).not.toBeNull();
  });

  it("modellvikt per marknad: kills lutar mot boken, rundhandikapp mot modellen, ett val tvingar alla", () => {
    expect(cs2BlendW("kills")).toBe(0.2);
    expect(cs2BlendW("map_handicap")).toBe(0.8);
    // Antal kartor: modellen var sämre än Unibet i alla perioder (2026-12-13).
    expect(cs2BlendW("total_maps")).toBe(0.2);
    expect(cs2BlendW("first_kill")).toBe(DEFAULT_CS2_BLEND_W);
    expect(cs2BlendW("kills", 0.7)).toBe(0.7);
    expect(cs2BlendW("kills", 1.4)).toBe(1);
    // Inga vikter utanför 0–1.
    for (const w of Object.values(CS2_BLEND_W)) expect(w! >= 0 && w! <= 1).toBe(true);

    const line = { market: "kills" as const, scope: "maps12" as const, playerId: 101, line: 30.5, overOdds: 1.85, underOdds: 1.85 };
    const auto = priceLine(ctx, line).price!;
    const forced = priceLine(ctx, line, 0.5).price!;
    const pMarket = auto.pMarket!;
    // pFinal = w·modell + (1−w)·bok.
    expect(auto.pFinal).toBeCloseTo(0.2 * auto.pModel + 0.8 * pMarket, 9);
    expect(forced.pFinal).toBeCloseTo(0.5 * auto.pModel + 0.5 * pMarket, 9);
    expect(auto.pModel).toBeCloseTo(forced.pModel, 12);

    const view = buildMatchupView(ctx, [line]);
    expect(view.model.blendW).toBeNull();
    expect(view.model.byMarket.kills).toBe(0.2);
    expect(view.lines[0].price!.pFinal).toBeCloseTo(auto.pFinal, 12);
    expect(buildMatchupView(ctx, [line], 0.5).lines[0].price!.pFinal).toBeCloseTo(forced.pFinal, 12);
  });

  it("odds-stegen: alla kartor och marknader, P(över) avtar med linjen", () => {
    const ladder = propLadder(ctx);
    for (const scope of ["map1", "map2", "map3", "maps12"] as const) {
      for (const market of ["kills", "headshots"] as const) {
        const rows = ladder[scope]![market];
        expect(rows).toHaveLength(10);
        for (const r of rows) {
          expect(r.lines.length).toBeGreaterThanOrEqual(5);
          for (let i = 1; i < r.lines.length; i++) expect(r.lines[i].pOver).toBeLessThan(r.lines[i - 1].pOver);
          const mid = r.lines.find((x) => x.line === r.median)!;
          expect(Math.abs(mid.pOver - 0.5)).toBeLessThan(0.15);
        }
      }
    }
    // Karta 1–2 är summan av två kartor — högre linje än en karta.
    const k1 = ladder.map1!.kills[0].median;
    expect(ladder.maps12!.kills.find((r) => r.playerId === ladder.map1!.kills[0].playerId)!.median).toBeGreaterThan(k1);
    // Stegen ger samma P(över) som en prissatt linje på samma linje.
    const row = ladder.map2!.kills[0];
    const p = modelProb(ctx, { market: "kills", scope: "map2", playerId: row.playerId, line: row.median })!;
    expect(row.lines.find((x) => x.line === row.median)!.pOver).toBeCloseTo(p.p, 9);
    expect(buildMatchupView(ctx, []).ladder.map2!.kills).toHaveLength(10);
    expect(Object.keys(propLadder({ ...ctx, format: "bo1" }))).toEqual(["map1"]);
  });

  it("gissar aktuell karta ur tiden sedan start", () => {
    const start = new Date("2026-10-10T18:00:00Z");
    const at = (min: number) => new Date(start.getTime() + min * 60_000);
    expect(suggestedScope("bo3", start, at(-30))).toBe("maps12");
    expect(suggestedScope("bo3", start, at(20))).toBe("map1");
    expect(suggestedScope("bo3", start, at(70))).toBe("map2");
    expect(suggestedScope("bo3", start, at(130))).toBe("map3");
    expect(suggestedScope("bo1", start, at(70))).toBe("map1");
  });
});

import { pseudoVetoRows } from "../lib/cs2/veto";

describe("pseudoveto ur spelade kartor", () => {
  const pool = ["ancient", "anubis", "dust2", "inferno", "mirage", "nuke", "train"];
  const at = new Date("2026-12-01T12:00:00Z");

  it("ger pick för de valda kartorna och ban för de ospelade, med vikt 0,5 för båda lagen", () => {
    const rows = pseudoVetoRows({ format: "bo3", team1Id: 1, team2Id: 2, at, played: ["mirage", "inferno", "nuke"], pool });
    expect(rows).toHaveLength(12);
    expect(rows.every((r) => r.w === 0.5)).toBe(true);
    expect(rows.filter((r) => r.teamId === 1 && r.action === "pick").map((r) => r.mapName)).toEqual(["mirage", "inferno"]);
    expect(rows.filter((r) => r.teamId === 2 && r.action === "ban").map((r) => r.mapName).sort()).toEqual(["ancient", "anubis", "dust2", "train"]);
  });

  it("bo1 har inga pick, bara ban för de sex ospelade", () => {
    const rows = pseudoVetoRows({ format: "bo1", team1Id: 1, team2Id: 2, at, played: ["nuke"], pool });
    expect(rows.filter((r) => r.action === "pick")).toEqual([]);
    expect(rows.filter((r) => r.teamId === 1)).toHaveLength(6);
  });

  it("vetoProfile väger raderna med w", () => {
    const rows = pseudoVetoRows({ format: "bo3", team1Id: 1, team2Id: 2, at, played: ["mirage", "inferno", "nuke"], pool });
    const p = vetoProfile(rows, 1, pool, at);
    expect(p.pick.mirage).toBeCloseTo(0.5, 10);
    expect(p.ban.train).toBeCloseTo(0.5, 10);
    expect(p.weight).toBeCloseTo(3, 10);
  });
});
