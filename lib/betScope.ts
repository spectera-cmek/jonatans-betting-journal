// Spel som arkivet aldrig har match till, fast sporten ser rätt ut.
// Ren modul utan node-beroenden: ska kunna användas i webbläsaren.

/** Andra spel och deras ligor. Samma organisationer spelar flera spel. */
const OTHER_GAMES = [
  "lol", "league of legends", "lec", "lck", "lpl", "lcs", "lta", "msi", "cblol",
  "rift legends", "demacia cup", "valorant", "vct", "dota",
];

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
  if (b.sport === "Basketball" && league && !/^nba\b/i.test(league)) return "annan liga än NBA";
  return null;
}
