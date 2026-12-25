import { describe, it, expect } from "vitest";
import { actionsLogGroup, freshnessKinds, isSkipped, jobArea, lastMeaningfulLine, parseRunArgs, runSummary, shouldNotify, SKIPPED_EXIT, syncKind } from "../lib/localJobs";

describe("lokala jobb", () => {
  it("område och SyncLog-typ ur npm-skriptet", () => {
    expect(jobArea("cs2:update")).toBe("cs2");
    expect(jobArea("shots:ingest")).toBe("shots");
    expect(syncKind("nba:update")).toBe("lokal:nba:update");
  });

  it("sammanfattning av en körning", () => {
    // Skriptets sista rad följer med även när det gick bra — t.ex. vilka matcher cs2:lines prissatte.
    expect(runSummary({ exitCode: 0, seconds: 42, lastLine: "3/5 matcher hos Unibet", notified: false })).toBe("ok · 42 s · 3/5 matcher hos Unibet");
    expect(runSummary({ exitCode: 0, seconds: 42, lastLine: "", notified: false })).toBe("ok · 42 s");
    expect(runSummary({ exitCode: 0, seconds: 1, lastLine: "z".repeat(900), notified: false }).length).toBe(500);
    expect(runSummary({ exitCode: 1, seconds: 3, lastLine: "Can't reach database server", notified: true })).toBe(
      "FEL (notis) · exit 1 · 3 s · Can't reach database server"
    );
    expect(runSummary({ exitCode: null, seconds: 3, lastLine: "", notified: false })).toBe("FEL · exit ? · 3 s");
    expect(runSummary({ exitCode: 1, seconds: 1, lastLine: "y".repeat(900), notified: false }).length).toBe(500);
  });

  it("högst en notis per dygn", () => {
    const now = new Date("2026-11-18T12:00:00Z");
    expect(shouldNotify(null, now)).toBe(true);
    expect(shouldNotify(new Date("2026-11-18T01:00:00Z"), now)).toBe(false);
    expect(shouldNotify(new Date("2026-11-17T11:59:00Z"), now)).toBe(true);
  });

  it("sista meningsfulla utskriftsraden", () => {
    expect(lastMeaningfulLine("a\n> tsx x\nfel här\n\n")).toBe("fel här");
    expect(lastMeaningfulLine("")).toBe("");
    // npm:s hänvisning till sin egen logg säger inget om felet.
    expect(
      lastMeaningfulLine('npm error Missing script: "x"\nnpm error\nnpm error A complete log of this run can be found in: C:\\x.log')
    ).toBe('npm error Missing script: "x"');
  });

  it("ett utskrivet Prisma-fel ger felraden, inte objektets avslutande klammer", () => {
    // Slutet av nba.log när NBA-databasen svarade 402 (2026-11-17).
    const tail = [
      "Can't reach database server at `ep-x-pooler.c-14.us-east-1.aws.neon.tech:5432`",
      "",
      "Please make sure your database server is running at `ep-x-pooler.c-14.us-east-1.aws.neon.tech:5432`.",
      "    at $n.handleRequestError (C:\\x\\library.js:121:7615)",
      "    at async l (C:\\x\\library.js:130:9633) {",
      "  clientVersion: '5.22.0',",
      "  errorCode: undefined",
      "}",
    ].join("\n");
    expect(lastMeaningfulLine(tail)).toBe("Please make sure your database server is running at `ep-x-pooler.c-14.us-east-1.aws.neon.tech:5432`.");
    // Ett fel som ingen fångat: Node skriver sin version sist.
    expect(lastMeaningfulLine("x.ts:1\nError: filen saknas\n    at run (x.ts:1:7)\n\nNode.js v24.11.0")).toBe("Error: filen saknas");
    // Ett vanligt felmeddelande med kolon ska inte tas för en objektrad.
    expect(lastMeaningfulLine("Error: CS2_DATABASE_URL saknas")).toBe("Error: CS2_DATABASE_URL saknas");
  });

  it("molnkörningar får eget prefix, lokala är som förut", () => {
    expect(syncKind("cs2:lines", "moln")).toBe("moln:cs2:lines");
    expect(syncKind("cs2:lines")).toBe("lokal:cs2:lines");
  });

  it("--origin och --max-minutes i valfri ordning före skriptet", () => {
    expect(parseRunArgs(["--origin", "moln", "--max-minutes", "25", "cs2:lines"])).toEqual({ origin: "moln", maxMinutes: 25, echo: false, script: "cs2:lines", args: [] });
    expect(parseRunArgs(["--max-minutes", "25", "--origin", "moln", "nba:live-watch", "--until", "6"])).toEqual({
      origin: "moln",
      maxMinutes: 25,
      echo: false,
      script: "nba:live-watch",
      args: ["--until", "6"],
    });
    expect(parseRunArgs(["cs2:lines"]).origin).toBe("lokal");
    expect(() => parseRunArgs(["--origin", "x", "a:b"])).toThrow();
  });

  it("färskheten läser både lokala och molnkörningar", () => {
    expect(freshnessKinds("nba:update")).toEqual(["lokal:nba:update", "moln:nba:update"]);
  });
});

describe("hoppade körningar och utskrift i Actions", () => {
  it("exit 75 blir hoppad — inte fel, ingen notis", () => {
    expect(runSummary({ exitCode: SKIPPED_EXIT, seconds: 7, lastLine: "Liquipedia svarade 429 på Liquipedia:Matches (3 försök)", notified: false })).toBe(
      "hoppad · 7 s · Liquipedia svarade 429 på Liquipedia:Matches (3 försök)"
    );
    expect(isSkipped({ exitCode: SKIPPED_EXIT })).toBe(true);
    expect(isSkipped({ exitCode: 1 })).toBe(false);
    expect(isSkipped({ exitCode: 0 })).toBe(false);
    // En avbruten körning är alltid ett fel, vad exit-koden än blev.
    expect(isSkipped({ exitCode: SKIPPED_EXIT, timedOutAfterMin: 25 })).toBe(false);
  });

  it("--echo var som helst bland kör-filens flaggor", () => {
    expect(parseRunArgs(["--origin", "moln", "--max-minutes", "25", "--echo", "cs2:lines"])).toEqual({ origin: "moln", maxMinutes: 25, echo: true, script: "cs2:lines", args: [] });
    expect(parseRunArgs(["--echo", "cs2:fixtures", "--echo"])).toEqual({ origin: "lokal", maxMinutes: null, echo: true, script: "cs2:fixtures", args: ["--echo"] });
  });

  it("utskriften blir en hopfällbar grupp där workflow-kommandon är avstängda", () => {
    const out = actionsLogGroup("cs2:lines — utskrift", "rad 1\r\n::error::inte ett kommando\n\n", "nyckel");
    expect(out.split("\n")).toEqual(["::group::cs2:lines — utskrift", "::stop-commands::nyckel", "rad 1", "::error::inte ett kommando", "::nyckel::", "::endgroup::"]);
  });
});
