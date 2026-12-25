// Odds och facit: sporter, tävlingar och bolag.

export type DsSport = "football" | "nba" | "cs2";

/** OddsPapis sport-id. */
export const SPORT_ID: Record<DsSport, number> = { football: 10, nba: 11, cs2: 17 };

// Ett /historical-odds-anrop tar högst tre bolag, så varje grupp är ett anrop.
const SHARP = ["svenskaspel", "coolbet", "pinnacle"];
const SOFT = ["expekt.se", "mrgreen", "nordicbet"];

export const BOOK_GROUPS: Record<DsSport, string[][]> = {
  football: [SHARP, SOFT],
  nba: [SHARP, SOFT],
  cs2: [SHARP],
};

/** Vilket bolag som får sätta det rättvisa priset, bäst först. */
export const FAIR_ORDER: readonly string[] = [
  "pinnacle",
  "svenskaspel",
  "unibet.se",
  "coolbet",
  "expekt.se",
  "nordicbet",
  "mrgreen",
];

/** Tak för debiterade OddsPapi-anrop i en körning, och vad som alltid lämnas kvar till andra jobb. */
export const MAX_BILLED_PER_RUN = 40;
export const KEEP_QUOTA = 60;

export interface Competition {
  key: string;
  sport: DsSport;
  /** null = slås upp med /tournaments (fotboll) eller saknar turnering (CS2). */
  tournamentId: number | null;
  /** Första matchdag i arkivet, och första dag som hämtas (äldre NBA läses in från gammal historik). */
  from: string;
  fetchFrom: string;
  /** Bara matcher med egna spel. Räknas inte i kostnadstabellen. */
  ownBetsOnly: boolean;
}

function competition(
  key: string,
  sport: DsSport,
  tournamentId: number | null,
  opts: { from?: string; fetchFrom?: string; ownBetsOnly?: boolean } = {},
): Competition {
  const from = opts.from ?? "2026-01-08";
  return { key, sport, tournamentId, from, fetchFrom: opts.fetchFrom ?? from, ownBetsOnly: opts.ownBetsOnly ?? false };
}

export const COMPETITIONS: Competition[] = [
  competition("premier-league", "football", 17),
  competition("la-liga", "football", 8),
  competition("serie-a", "football", 23),
  competition("bundesliga", "football", 35),
  competition("champions-league", "football", 7),
  competition("vm-2026", "football", 16),
  competition("allsvenskan", "football", 40, { ownBetsOnly: true }),
  competition("europa-league", "football", null, { ownBetsOnly: true }),
  competition("nations-league", "football", null, { ownBetsOnly: true }),
  competition("nba", "nba", 132, { fetchFrom: "2026-10-20" }),
  competition("cs2", "cs2", null, { from: "2026-08-01" }),
];
