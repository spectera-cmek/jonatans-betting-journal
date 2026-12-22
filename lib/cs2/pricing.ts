// Från modellens sannolikhet till fair odds och edge mot bokens pris.
//
// Samma principer som skottmodellen: fair odds sätts på P(över | ingen push),
// bokens egna två sidor avviggas till en marknadsreferens, och modellen vägs
// mot den. Edge är EV per satsad enhet, med insatsen tillbaka vid push.

import { blendProb, marketProbOver } from "../shotModel";
import type { Cs2Market } from "./types";

/** Modellvikt mot bokens avviggade pris för marknader utan eget facit. 1 = ren modell. */
export const DEFAULT_CS2_BLEND_W = 0.5;
/** cs2-v7 (2026-12-13): serieform mellan kartorna (SERIES_FORM_SD) och antal kartor vikt 0,2. */
export const CS2_MODEL_VERSION = "cs2-v7";

/**
 * Modellvikt per marknad, ur facit (cs2-v5, Unibet, senaste versionen per
 * linje), mätt 2026-12-04 i två delar som gav samma svar: före PGL Major
 * Singapore (~50 matcher) och majoren Stage 1–3 (25 matcher).
 *
 * - Kills och headshots: modellen har sämre log-loss än Unibet i båda
 *   perioderna (kills 0,6675 mot 0,6609 på majoren), och 50/50-blandningen är
 *   fortfarande sämre än Unibet ensam. Bästa vikt 0,2–0,3 före majoren och 0,2
 *   på majoren. Killduellen bygger på samma kills-fördelningar och följer med.
 * - Rundhandikapp, totala rundor och pistol: modellen slår Unibet, och bästa
 *   vikt är 1,0 i båda perioderna. 0,8 är nästan lika bra och lämnar marginal
 *   för att stegarnas linjer inte är oberoende spel.
 * - Övriga lagmarknader växlar mellan perioderna (0,2–1,0) på 30–100 linjer
 *   och står kvar på 0,5.
 *
 * Plattspel på huvudlinjen per spelare/lag/karta: majoren 297 spel +23,5 u
 * med 0,5 överallt mot 106 spel +33,3 u med de här vikterna; före majoren
 * 246 spel +25,1 u mot 204 spel +28,1 u.
 *
 * Omprövat 2026-12-13 efter hela majoren, med perioden efter 4/12 som prov
 * utanför anpassningen (19 matcher): kills 0,1–0,4 och headshots 0,1–0,3 per
 * period, så 0,2 står kvar. Rundhandikapp och rundor gick sämre efter 4/12
 * (bästa vikt 0,3 och 0,1), men över alla 108 matcher är bästa vikt 0,9 för
 * båda, så 0,8 står kvar.
 *
 * - Antal kartor (Ö/U 2,5): modellen var sämre än Unibet i alla tre
 *   perioderna (106 linjer: 0,6830 mot 0,6741), för att den trodde att
 *   47 % av serierna går till karta 3. Serieformen (SERIES_FORM_SD i veto.ts)
 *   rättar det mesta (0,6784), men boken är fortfarande bättre och bästa
 *   vikt är 0–0,3. Därför 0,2.
 */
export const CS2_BLEND_W: Partial<Record<Cs2Market, number>> = {
  kills: 0.2,
  headshots: 0.2,
  kill_duel: 0.2,
  map_handicap: 0.8,
  rounds: 0.8,
  pistol: 0.8,
  total_maps: 0.2,
};

/** Modellvikten för en marknad: ett uttryckligt val vinner, annars marknadens egen. */
export function cs2BlendW(market: Cs2Market, override?: number | null): number {
  if (override != null && Number.isFinite(override)) return Math.min(1, Math.max(0, override));
  return CS2_BLEND_W[market] ?? DEFAULT_CS2_BLEND_W;
}

export interface Price {
  /** P(över / sida 1) ur modellen, betingat på ingen push. */
  pModel: number;
  pMarket: number | null;
  pFinal: number;
  pPush: number;
  fairOver: number;
  fairUnder: number;
  edgeOver: number | null;
  edgeUnder: number | null;
  bestSide: "over" | "under" | null;
  bestOdds: number | null;
  /** Bästa sidans EV per satsad enhet. 0.05 = +5 %. */
  edge: number | null;
  /**
   * true när modellen och boken är så oense att marknaden troligen är
   * feltolkad. Då sätts edge, bestSide och bestOdds till null: raden visas,
   * men den är inget spel. Se PLAUSIBLE_GAP.
   */
  implausible: boolean;
}

const clamp = (p: number) => Math.min(1 - 1e-6, Math.max(1e-6, p));
const logit = (p: number) => Math.log(clamp(p) / (1 - clamp(p)));

/**
 * Hur långt ifrån bokens pris modellen får ligga, i log-odds, innan raden
 * räknas som feltolkad i stället för som en edge.
 *
 * Boken har hela marknaden bakom sig. Ligger modellen tolv gånger ifrån den i
 * odds är det nästan alltid vi som läst marknaden fel — fel karta, fel
 * marknad, fel spelare — inte boken som missat. Mätt på databasens 4 979
 * sparade prissättningar: de 3 785 rader där marknaden lästs rätt ligger alla
 * under 1,8 (99,9-percentilen 1,4), medan alla 1 194 rader från den
 * feltolkade kartlinjen ligger över 3,5 i median 4,5. 2,5 skiljer dem åt utan
 * att röra en enda rimlig rad.
 */
export const PLAUSIBLE_GAP = 2.5;

/** Är modellen och boken så oense att marknaden troligen är feltolkad? */
export function isImplausible(pModel: number, pMarket: number | null | undefined): boolean {
  return pMarket != null && Math.abs(logit(pModel) - logit(pMarket)) > PLAUSIBLE_GAP;
}

export function priceTwoWay(
  pModelNoPush: number,
  pPush: number,
  overOdds: number | null | undefined,
  underOdds: number | null | undefined,
  blendW = DEFAULT_CS2_BLEND_W
): Price {
  const hasOver = overOdds != null && overOdds > 1;
  const hasUnder = underOdds != null && underOdds > 1;
  const pMarket = hasOver ? marketProbOver(overOdds, hasUnder ? underOdds : null) : hasUnder ? (() => {
    const pu = marketProbOver(underOdds, null);
    return pu == null ? null : 1 - pu;
  })() : null;
  const pFinal = clamp(blendProb(clamp(pModelNoPush), pMarket, blendW));
  const live = 1 - pPush;
  const edgeOver = hasOver ? overOdds! * pFinal * live + pPush - 1 : null;
  const edgeUnder = hasUnder ? underOdds! * (1 - pFinal) * live + pPush - 1 : null;
  let bestSide: Price["bestSide"] = null;
  if (edgeOver != null || edgeUnder != null) bestSide = (edgeOver ?? -Infinity) >= (edgeUnder ?? -Infinity) ? "over" : "under";
  const implausible = isImplausible(pModelNoPush, pMarket);
  const odds = bestSide === "over" ? overOdds ?? null : bestSide === "under" ? underOdds ?? null : null;
  return {
    pModel: clamp(pModelNoPush),
    pMarket,
    pFinal,
    pPush,
    fairOver: 1 / pFinal,
    fairUnder: 1 / (1 - pFinal),
    edgeOver,
    edgeUnder,
    bestSide: implausible ? null : bestSide,
    bestOdds: implausible ? null : odds,
    edge: implausible ? null : bestSide === "over" ? edgeOver : bestSide === "under" ? edgeUnder : null,
    implausible,
  };
}
