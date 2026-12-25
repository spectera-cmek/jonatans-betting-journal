// Spel som arkivet aldrig har match till, fast sporten ser rätt ut.
// Ren modul utan node-beroenden: ska kunna användas i webbläsaren.

import type { DsSport } from "./dataset/config";

/** Andra spel och deras ligor. Samma organisationer spelar flera spel. */
const OTHER_GAMES = [
  "lol", "league of legends", "lec", "lck", "lpl", "lcs", "lta", "msi", "cblol",
  "rift legends", "demacia cup", "valorant", "vct", "dota",
];

/** Speltabellens sporter som arkivet har, även de svenska stavningarna. "Amerikansk fotboll" hör inte hit. */
export const BET_SPORTS: Record<string, DsSport> = {
  Football: "football",
  Fotboll: "football",
  Basketball: "nba",
  Basket: "nba",
  Esports: "cs2",
};

const words = (text: string) => ` ${text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(" ")} `;

export function outOfScope(b: {
  sport: string | null;
  league: string | null;
  event: string;
  market: string;
  selection: string;
}): string | null {
  if (b.sport === "Esports") {
    const fields = [b.league ?? "", b.event, b.market, b.selection].map(words);
    if (OTHER_GAMES.some((game) => fields.some((f) => f.includes(` ${game} `)))) return "annat spel än CS2";
  }
  const league = b.league?.trim();
  if (BET_SPORTS[b.sport ?? ""] === "nba" && league && !/^nba\b/i.test(league)) return "annan liga än NBA";
  return null;
}
