import { describe, it, expect } from "vitest";
import { createOnce, parseSaveId } from "../lib/createOnce";

const ID = "3f2b8c1e-5a4d-4c3b-9e2f-1a2b3c4d5e6f";
type Row = { id: string; userId: string };

function table(userId: string, rows: Row[] = []) {
  let n = 0;
  return {
    rows,
    save: (id: string | null) =>
      createOnce<Row>(
        id,
        async (own) => {
          const row = { id: own ?? `auto${++n}`, userId };
          if (rows.some((r) => r.id === row.id)) throw Object.assign(new Error("unique"), { code: "P2002" });
          rows.push(row);
          return row;
        },
        async (own) => rows.find((r) => r.id === own && r.userId === userId) ?? null
      ),
  };
}

describe("createOnce", () => {
  it("ett omförsök efter tappat svar ger samma spel, inte ett till", async () => {
    const t = table("jag");
    expect((await t.save(ID)).replayed).toBe(false);
    expect(await t.save(ID)).toEqual({ row: { id: ID, userId: "jag" }, replayed: true });
    expect(t.rows).toHaveLength(1);
  });
  it("utan spar-id skapas ett spel per anrop, som förut", async () => {
    const t = table("jag");
    await t.save(null);
    await t.save(null);
    expect(t.rows).toHaveLength(2);
  });
  it("lämnar aldrig ut någon annans spel", async () => {
    const t = table("jag", [{ id: ID, userId: "annan" }]);
    await expect(t.save(ID)).rejects.toThrow("unique");
  });
  it("andra fel går vidare", async () => {
    await expect(createOnce(ID, async () => { throw new Error("nere"); }, async () => "x")).rejects.toThrow("nere");
  });
  it("tar bara emot riktiga id:n", () => {
    expect(parseSaveId(ID.toUpperCase())).toBe(ID);
    expect([parseSaveId("cmx123"), parseSaveId(5), parseSaveId(undefined), parseSaveId("")]).toEqual([null, null, null, null]);
  });
});
