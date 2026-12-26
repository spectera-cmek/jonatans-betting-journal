// Raden per eget spel i csv/mina-spel.csv.

import { clvPct } from "../betting";
import { isArchivePrice } from "../closingKind";
import type { Priced } from "./link";
import { cell } from "./rows";

export const OWN_HEADER = [
  "id", "placerat", "sport", "liga", "match", "spel", "odds", "bolag", "matchId", "marknad", "period", "sida", "linje", "spelare",
  "rättvist", "källa", "stängning", "tid", "clv %", "skäl", "kontrollera", "lag", "bästa pris vid läggning",
];

export interface OwnResult {
  bet: {
    id: string;
    placedAt: Date;
    league: string | null;
    event: string;
    selection: string;
    odds: number;
    bookmaker: string | null;
    closingOdds: number | null;
    closingSource: string | null;
    closingCapturedAt: Date | null;
  };
  sport: string;
  fixtureId: string | null;
  priced: Priced;
  /** Vad priset skulle bli i dag, för spel som redan har ett. */
  again: Priced | null;
}

/** Ett sparat arkivpris visas som det sparades. Marknaden och bästa priset sparas inte, så de räknas om. */
export function ownRecord({ bet, sport, fixtureId, priced, again }: OwnResult, team: string | null): string {
  const saved = again !== null && bet.closingOdds !== null && isArchivePrice(bet.closingSource);
  const read = saved ? again : priced;
  const price = saved
    ? { closingOdds: bet.closingOdds!, closingSource: bet.closingSource, closingCapturedAt: bet.closingCapturedAt?.toISOString() }
    : priced.ok
      ? priced.price
      : null;
  const refused = saved || priced.ok ? null : priced;
  const hit = read.hit;
  return [
    bet.id, bet.placedAt.toISOString(), sport, bet.league, bet.event, bet.selection, bet.odds, bet.bookmaker, fixtureId,
    hit?.row, hit?.period, hit?.side, hit?.line, hit?.name,
    price?.closingOdds, price?.closingSource, read.ok ? read.price.raw : read.raw, price?.closingCapturedAt,
    price ? Math.round(clvPct(bet.odds, price.closingOdds) * 10) / 10 : null,
    refused?.reason, refused?.check ? "ja" : null, hit ? team : null, read.best,
  ].map(cell).join(";");
}
