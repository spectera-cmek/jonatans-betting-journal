import { describe, it, expect, vi } from "vitest";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ALL_NAV, MOBILE_TABS, SEARCH_PAGES, navCurrent, pageTabs } from "../lib/nav";

// The icons are JSX, which the node test environment does not read. That every
// icon exists is checked by tsc.
vi.mock("../components/icons", () => ({ IC: {}, SPORT_IC: {} }));

const item = (label: string) => ALL_NAV.find((n) => n.label === label)!;
const current = (path: string) => ALL_NAV.filter((n) => navCurrent(path, n)).map((n) => n.label);

describe("menyn", () => {
  it("har nio val i bestämd ordning", () => {
    expect(ALL_NAV.map((n) => n.label)).toEqual([
      "Idag", "Bets", "Rättning", "Analys", "Skottmodell", "CS2", "NBA", "Verktyg", "Inställningar",
    ]);
  });
  it("har fyra flikar på mobilen", () => {
    expect(MOBILE_TABS.map((n) => n.label)).toEqual(["Idag", "Bets", "Rättning", "Analys"]);
  });
  it("når varje sida som finns, en gång", () => {
    const root = join(__dirname, "../app/(app)");
    const pages = readdirSync(root).filter((d) => existsSync(join(root, d, "page.tsx"))).map((d) => "/" + d);
    expect(SEARCH_PAGES.map((p) => p.href).sort()).toEqual(["/", ...pages].sort());
  });
  it("har varje rubrik i snabbsöket en gång", () => {
    const heads = SEARCH_PAGES.map((p) => p.group).filter((g, i, all) => g !== all[i - 1]);
    expect(heads).toEqual(["Journal", "Modeller och verktyg", "Konto"]);
  });
});

describe("vilket val som är markerat", () => {
  it("flyttade sidor markerar sin nya plats", () => {
    expect(["/calendar", "/kassa", "/insights", "/vm2026", "/fairodds"].map(current)).toEqual([["Bets"], ["Bets"], ["Analys"], ["Analys"], ["Verktyg"]]);
  });
  it("är alltid precis ett, även på undersidor", () => {
    expect(["/", "/bets", "/rattning", "/cs2/lag/9565", "/nba/match/1", "/settings"].map(current)).toEqual([
      ["Idag"], ["Bets"], ["Rättning"], ["CS2"], ["NBA"], ["Inställningar"],
    ]);
  });
  it("skiljer på sidan själv och en av dess andra flikar", () => {
    expect([navCurrent("/bets", item("Bets")), navCurrent("/calendar", item("Bets")), navCurrent("/betsar", item("Bets"))]).toEqual(["page", "true", undefined]);
  });
});

describe("flikarna i sidhuvudet", () => {
  it("är desamma på alla sidor som hör ihop, med en vald", () => {
    for (const [path, labels, active] of [
      ["/bets", ["Lista", "Kalender", "Kassa"], "Lista"],
      ["/kassa", ["Lista", "Kalender", "Kassa"], "Kassa"],
      ["/vm2026", ["Statistik", "Insikter", "VM 2026"], "VM 2026"],
      ["/fairodds", ["Kalkylatorer", "Fair odds"], "Fair odds"],
    ] as const) {
      const group = pageTabs(path)!;
      expect(group.tabs.map((t) => t.label)).toEqual(labels);
      expect(group.tabs.filter((t) => t.href === path).map((t) => t.label)).toEqual([active]);
    }
  });
  it("finns inte på sidor som står för sig själva", () => {
    expect(["/", "/rattning", "/cs2", "/cs2/lag/1", "/settings"].map(pageTabs)).toEqual([null, null, null, null, null]);
  });
});
