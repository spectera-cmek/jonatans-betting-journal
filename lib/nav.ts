// The one list of destinations. The side panel, the phone's bottom tabs and
// "Mer" sheet, the tabs in a page's head and the quick search (Ctrl/⌘K) all
// read it, so a page added here shows up everywhere at once.

import type { LucideIcon } from "lucide-react";
import { IC, SPORT_IC } from "../components/icons";

interface Destination {
  href: string;
  label: string;
  icon: LucideIcon;
  /** One line shown in the phone sheet and matched by the quick search. */
  desc: string;
}

/** A page that shares a menu entry with others. */
export type NavTab = Destination;

export interface NavItem extends Destination {
  /** What this page is called among its own tabs. */
  tabLabel?: string;
  /** Pages reached through this entry, shown as tabs in the page head. Each
   *  keeps an address of its own. */
  tabs?: NavTab[];
}

export interface NavGroup {
  key: string;
  label: string;
  items: NavItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    key: "journal",
    label: "Journal",
    items: [
      { href: "/", label: "Idag", icon: IC.dashboard, desc: "Översikt: dagens spel, resultat och form" },
      {
        href: "/bets", label: "Bets", icon: IC.ticket, desc: "Alla spel, sök och filter", tabLabel: "Lista",
        tabs: [
          { href: "/calendar", label: "Kalender", icon: IC.calendar, desc: "Dag för dag" },
          { href: "/kassa", label: "Kassa", icon: IC.wallet, desc: "Saldo, insättningar och uttag per bolag" },
        ],
      },
      { href: "/rattning", label: "Rättning", icon: IC.zap, desc: "Rätta öppna spel" },
      {
        href: "/analytics", label: "Analys", icon: IC.chart, desc: "ROI, CLV och fördelningar", tabLabel: "Statistik",
        tabs: [
          { href: "/insights", label: "Insikter", icon: IC.spark, desc: "Mönster, form och edge" },
          { href: "/vm2026", label: "VM 2026", icon: IC.trophy, desc: "Turneringsöversikt" },
        ],
      },
    ],
  },
  {
    key: "modeller",
    label: "Modeller och verktyg",
    items: [
      { href: "/skott", label: "Skottmodell", icon: IC.bars, desc: "Skott och hörnor" },
      { href: "/cs2", label: "CS2", icon: IC.gamepad, desc: "Lag, spelare och props" },
      { href: "/nba", label: "NBA", icon: SPORT_IC.basketball, desc: "Simulering mot marknaden" },
      {
        href: "/verktyg", label: "Verktyg", icon: IC.wrench, desc: "Hedge, cashout och Kelly", tabLabel: "Kalkylatorer",
        tabs: [{ href: "/fairodds", label: "Fair odds", icon: IC.percent, desc: "Räkna ut rättvist odds" }],
      },
    ],
  },
];

/** Pinned to the foot of the side panel, last in the phone sheet. */
export const SETTINGS_NAV: NavItem = {
  href: "/settings",
  label: "Inställningar",
  icon: IC.gear,
  desc: "Konto och konfiguration",
};

export const ALL_NAV: NavItem[] = [...NAV_GROUPS.flatMap((g) => g.items), SETTINGS_NAV];

/** Every page by its own name, tabs included, for the quick search. */
export const SEARCH_PAGES: (Destination & { group: string; words: string })[] = [
  ...NAV_GROUPS.flatMap((g) =>
    g.items.flatMap((n) => [n, ...(n.tabs ?? [])].map((p) => ({ ...p, group: g.label, words: `${g.label} ${n.label} ${p.href}` })))
  ),
  { ...SETTINGS_NAV, group: "Konto", words: "settings konto" },
];

/** The four destinations that get a bottom tab on phones; the rest sit under "Mer". */
const TAB_HREFS = ["/", "/bets", "/rattning", "/analytics"];
export const MOBILE_TABS: NavItem[] = TAB_HREFS.map((h) => ALL_NAV.find((n) => n.href === h)!);

function under(pathname: string, href: string): boolean {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(href + "/");
}

/** The aria-current value of a menu entry: "page" on its own page, "true" on
 *  one of its other tabs, undefined elsewhere. */
export function navCurrent(pathname: string, item: NavItem): "page" | "true" | undefined {
  if (under(pathname, item.href)) return "page";
  return item.tabs?.some((t) => under(pathname, t.href)) ? "true" : undefined;
}

/** The tabs a page shares its menu entry with, itself included. */
export function pageTabs(pathname: string): { label: string; tabs: { href: string; label: string }[] } | null {
  const item = ALL_NAV.find((n) => n.tabs && navCurrent(pathname, n));
  if (!item) return null;
  return { label: item.label, tabs: [{ href: item.href, label: item.tabLabel ?? item.label }, ...item.tabs!] };
}
