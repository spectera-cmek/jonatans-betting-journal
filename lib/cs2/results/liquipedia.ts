// Spelade matcher ur Liquipedias wikitext (turneringssidornas {{Match}}-mallar).
//
// Mallarna har HLTV:s match-id (`hltv=`) och per karta HLTV:s kart-id
// (`stats=`), rundor per lag och sida (`t1t/t1ct/t2t/t2ct`, övertidens
// halvlekar som `o1t1t` …) och vilken sida lag 1 började på. Inget veto.
// Wikitexten hämtas med action=query (Liquipedias 2 s-regel), inte parse.

import { canonicalMap } from "../maps";
import type { Side } from "../types";

export interface LpWikiMap {
  mapName: string;
  finished: boolean;
  t1FirstSide: Side | null;
  /** Rundor per lag och sida, övertid inräknad. */
  t1t: number | null;
  t1ct: number | null;
  t2t: number | null;
  t2ct: number | null;
  /** HLTV:s mapstatsid. */
  statsId: number | null;
}

export interface LpWikiMatch {
  hltvId: number;
  /** Liquipedias lagmall, t.ex. "bb team" — inte visningsnamnet. */
  opponent1: string;
  opponent2: string;
  date: Date | null;
  finished: boolean;
  walkover: boolean;
  bestOf: number | null;
  /** Bara spelade kartor, i ordning. */
  maps: LpWikiMap[];
}

/** Timmar före UTC för tidszonerna Liquipedia skriver ut ({{Abbr/SGT}} …). */
const TZ: Record<string, number> = {
  SGT: 8, CST: 8, KST: 9, JST: 9, AEST: 10, AEDT: 11, IST: 5.5, GST: 4,
  CET: 1, CEST: 2, EET: 2, EEST: 3, MSK: 3, WET: 0, WEST: 1, BST: 1,
  BRT: -3, ART: -3, EST: -5, EDT: -4, CDT: -5, MST: -7, MDT: -6, PST: -8, PDT: -7,
  UTC: 0, GMT: 0,
};

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** "December 2, 2026 - 12:00 {{Abbr/SGT}}" → UTC. Okänd zon räknas som UTC. */
export function parseLpDate(raw: string | undefined): Date | null {
  if (!raw) return null;
  const m = raw.match(/([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})(?:\s*-\s*(\d{1,2}):(\d{2}))?/);
  if (!m) return null;
  const month = MONTHS.indexOf(m[1].toLowerCase());
  if (month < 0) return null;
  const tz = raw.match(/Abbr\/([A-Z]+)/)?.[1];
  const offset = tz && tz in TZ ? TZ[tz] : 0;
  const utc = Date.UTC(Number(m[3]), month, Number(m[2]), Number(m[4] ?? 0), Number(m[5] ?? 0));
  return new Date(utc - offset * 3600e3);
}

/** Mallarna `{{Namn …}}` i texten, med korrekt nästling. */
function templates(text: string, name: string): string[] {
  const out: string[] = [];
  const open = `{{${name}`;
  let i = text.indexOf(open);
  while (i >= 0) {
    const next = text[i + open.length];
    if (next !== "|" && next !== "\n" && next !== "}" && next !== " " && next !== "\t" && next !== "\r") {
      i = text.indexOf(open, i + 1);
      continue;
    }
    let depth = 0;
    let j = i;
    for (; j < text.length - 1; j++) {
      if (text[j] === "{" && text[j + 1] === "{") {
        depth++;
        j++;
      } else if (text[j] === "}" && text[j + 1] === "}") {
        depth--;
        j++;
        if (depth === 0) break;
      }
    }
    out.push(text.slice(i + 2, j - 1));
    i = text.indexOf(open, j);
  }
  return out;
}

/** Mallens parametrar på översta nivån: `|nyckel=värde` (positionella får "1", "2" …). */
function params(body: string): Record<string, string> {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (let i = 0; i < body.length; i++) {
    const two = body.slice(i, i + 2);
    if (two === "{{" || two === "[[") {
      depth++;
      cur += two;
      i++;
    } else if (two === "}}" || two === "]]") {
      depth--;
      cur += two;
      i++;
    } else if (body[i] === "|" && depth === 0) {
      parts.push(cur);
      cur = "";
    } else cur += body[i];
  }
  parts.push(cur);
  const out: Record<string, string> = {};
  let pos = 0;
  for (const p of parts.slice(1)) {
    const eq = p.indexOf("=");
    if (eq >= 0 && !p.slice(0, eq).includes("{{")) out[p.slice(0, eq).trim()] = p.slice(eq + 1).trim();
    else out[String(++pos)] = p.trim();
  }
  return out;
}

const int = (s: string | undefined): number | null => {
  const n = Number(s);
  return s != null && s !== "" && Number.isFinite(n) ? n : null;
};

function opponentName(raw: string | undefined): string {
  if (!raw) return "";
  const t = templates(raw, "TeamOpponent")[0];
  if (!t) return raw.trim();
  const p = params(t);
  return (p.template ?? p["1"] ?? "").trim();
}

function sideTotal(p: Record<string, string>, key: "t1t" | "t1ct" | "t2t" | "t2ct"): number | null {
  const base = int(p[key]);
  if (base == null) return null;
  let total = base;
  for (const k of Object.keys(p)) if (new RegExp(`^o\\d+${key}$`).test(k)) total += int(p[k]) ?? 0;
  return total;
}

export function mapRounds(m: Pick<LpWikiMap, "t1t" | "t1ct" | "t2t" | "t2ct">): { t1: number; t2: number } | null {
  if (m.t1t == null || m.t1ct == null || m.t2t == null || m.t2ct == null) return null;
  return { t1: m.t1t + m.t1ct, t2: m.t2t + m.t2ct };
}

export function parseWikitextMatches(wikitext: string): LpWikiMatch[] {
  const out: LpWikiMatch[] = [];
  for (const body of templates(wikitext, "Match")) {
    const p = params(body);
    const hltvId = int(p.hltv);
    if (hltvId == null) continue;
    const slots = Object.keys(p).filter((k) => /^map\d+$/.test(k));
    const maps: LpWikiMap[] = [];
    for (const k of slots.sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)))) {
      const t = templates(p[k], "Map")[0];
      if (!t) continue;
      const mp = params(t);
      const mapName = canonicalMap(mp.map);
      // Liquipedia skriver finished=true, men ibland finished=1; skip/tomt = ospelad.
      const played = !!mp.finished && !["skip", "false", "0"].includes(mp.finished.toLowerCase());
      if (!mapName || !played) continue;
      const side = mp.t1firstside === "ct" || mp.t1firstside === "t" ? mp.t1firstside : null;
      maps.push({ mapName, finished: true, t1FirstSide: side, t1t: sideTotal(mp, "t1t"), t1ct: sideTotal(mp, "t1ct"), t2t: sideTotal(mp, "t2t"), t2ct: sideTotal(mp, "t2ct"), statsId: int(mp.stats) });
    }
    const bestOf = int(p.bestof) ?? (slots.length > 0 ? slots.length : null);
    let w1 = 0,
      w2 = 0;
    for (const m of maps) {
      const r = mapRounds(m);
      if (r && r.t1 > r.t2) w1++;
      else if (r && r.t2 > r.t1) w2++;
    }
    const decided = bestOf != null && Math.max(w1, w2) > bestOf / 2;
    out.push({
      hltvId,
      opponent1: opponentName(p.opponent1),
      opponent2: opponentName(p.opponent2),
      date: parseLpDate(p.date),
      finished: p.finished === "true" || decided,
      walkover: !!p.walkover && p.walkover !== "",
      bestOf,
      maps,
    });
  }
  return out;
}
