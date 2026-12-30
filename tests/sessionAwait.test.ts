// Vakt för inloggningen. Sedan Next 15 är cookies() asynkron, och därmed även
// getSessionUserId(). Glöms `await` bort räknas en Promise som inloggad, och
// typkontrollen ser det inte alltid. Testet läser koden och fäller varje anrop
// utan `await`, och varje API-handler som saknar inloggningskoll.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const ROOT = path.resolve(__dirname, "..");
const GUARDED: Record<string, string[]> = {
  "@/lib/auth": ["getSessionUserId", "getSessionUser"],
  "next/headers": ["cookies", "headers", "draftMode"],
};
const SESSION = GUARDED["@/lib/auth"];
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
// Rutter som ska gå att nå utan inloggning. Cron kräver CRON_SECRET i stället.
const PUBLIC = ["app/api/cron/[job]/route.ts", "app/api/login/route.ts", "app/api/password-reset/route.ts", "app/api/register/route.ts"];

const parse = (file: string, text: string) =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

function visit(node: ts.Node, fn: (n: ts.Node) => void) {
  fn(node);
  node.forEachChild((c) => visit(c, fn));
}

/** Lokalt namn → ursprungsnamn, för det som måste väntas in i filen. */
function guardedNames(src: ts.SourceFile): Map<string, string> {
  const names = new Map<string, string>();
  for (const s of src.statements) {
    if (ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier)) {
      const spec = s.moduleSpecifier.text;
      const from = GUARDED[/(^|\/)lib\/auth$/.test(spec) || spec === "./auth" ? "@/lib/auth" : spec];
      const bound = s.importClause?.namedBindings;
      if (!from || !bound) continue;
      // `import * as auth` går inte att följa här, så hela namnet spärras.
      if (ts.isNamespaceImport(bound)) names.set(bound.name.text, "*");
      else for (const e of bound.elements) {
        const orig = (e.propertyName ?? e.name).text;
        if (from.includes(orig)) names.set(e.name.text, orig);
      }
    } else if (ts.isFunctionDeclaration(s) && s.name && SESSION.includes(s.name.text)) {
      names.set(s.name.text, s.name.text);
    }
  }
  return names;
}

const isAwaitedCall = (id: ts.Identifier) =>
  ts.isCallExpression(id.parent) && id.parent.expression === id && ts.isAwaitExpression(id.parent.parent);

/** Varje användning som inte är `await namn(...)`, som "fil:rad namn". */
function missingAwait(file: string, text: string): string[] {
  const src = parse(file, text);
  const names = guardedNames(src);
  const out: string[] = [];
  visit(src, (n) => {
    if (!ts.isIdentifier(n) || !names.has(n.text)) return;
    const p = n.parent;
    if (ts.isImportSpecifier(p) || ts.isNamespaceImport(p) || (ts.isFunctionDeclaration(p) && p.name === n)) return;
    if ((ts.isPropertyAccessExpression(p) || ts.isPropertyAssignment(p)) && p.name === n) return;
    if (!isAwaitedCall(n)) out.push(`${file}:${src.getLineAndCharacterOfPosition(n.getStart()).line + 1} ${n.text}`);
  });
  return out;
}

/** HTTP-handlers i en rutt som inte både läser sessionen och kan svara 401. */
function openHandlers(file: string, text: string): string[] {
  const src = parse(file, text);
  const names = guardedNames(src);
  const out: string[] = [];
  const check = (name: string, body: ts.Node | undefined) => {
    let session = false;
    let denies = false;
    if (body) visit(body, (n) => {
      if (!ts.isIdentifier(n)) return;
      if (SESSION.includes(names.get(n.text) ?? "") && isAwaitedCall(n)) session = true;
      if (n.text === "apiUnauthorized" && ts.isCallExpression(n.parent)) denies = true;
    });
    if (!session || !denies) out.push(`${file} ${name}`);
  };
  for (const s of src.statements) {
    const exported = ts.canHaveModifiers(s) && ts.getModifiers(s)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (exported && ts.isFunctionDeclaration(s) && s.name && METHODS.includes(s.name.text)) check(s.name.text, s.body);
    if (exported && ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) {
      if (ts.isIdentifier(d.name) && METHODS.includes(d.name.text)) check(d.name.text, d.initializer);
    }
    // `export { GET } from …` går inte att följa: skriv handlern i rutten.
    if (ts.isExportDeclaration(s)) {
      if (!s.exportClause) out.push(`${file} *`);
      else if (ts.isNamedExports(s.exportClause)) for (const e of s.exportClause.elements) {
        if (METHODS.includes(e.name.text)) out.push(`${file} ${e.name.text}`);
      }
    }
  }
  return out;
}

function sources(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    return e.isDirectory() ? sources(rel) : /\.tsx?$/.test(e.name) ? [rel] : [];
  });
}
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");
const routes = sources("app/api").filter((f) => f.endsWith("/route.ts"));

describe("inloggningskollen i appen", () => {
  it("varje sessions- och cookie-anrop väntas in", () => {
    const files = ["app", "components", "lib"].flatMap(sources);
    expect(files.length).toBeGreaterThan(100);
    expect(files.flatMap((f) => missingAwait(f, read(f)))).toEqual([]);
  });

  it("varje API-handler utom de öppna kollar inloggningen", () => {
    expect(routes.length).toBeGreaterThan(30);
    expect(routes.filter((f) => !PUBLIC.includes(f)).flatMap((f) => openHandlers(f, read(f)))).toEqual([]);
  });

  it("listan över öppna rutter är aktuell", () => {
    expect(PUBLIC.filter((f) => !routes.includes(f))).toEqual([]);
  });
});

describe("vakten fäller", () => {
  const imp = 'import { getSessionUserId, apiUnauthorized } from "@/lib/auth";\n';
  it.each([
    ["utan await i ett villkor", `${imp}export async function GET() { if (!getSessionUserId()) return apiUnauthorized(); }`],
    ["utan await i en variabel", `${imp}export async function GET() { const u = getSessionUserId(); if (!u) return apiUnauthorized(); }`],
    ["omdöpt import", 'import { getSessionUserId as who } from "@/lib/auth";\nexport async function GET() { return who(); }'],
    ["relativ import", 'import { getSessionUser } from "../../lib/auth";\nexport const f = () => getSessionUser();'],
    ["funktionen skickad som värde", `${imp}export const f = getSessionUserId;`],
    ["namnrymdsimport", 'import * as auth from "@/lib/auth";\nexport const f = async () => await auth.getSessionUserId();'],
    ["cookies() utan await", 'import { cookies } from "next/headers";\nexport const f = () => cookies().get("a");'],
  ])("%s", (_namn, code) => {
    expect(missingAwait("x.ts", code)).toHaveLength(1);
  });

  it.each([
    ["handler utan koll", `${imp}export async function GET() { return Response.json({}); }`],
    ["koll som aldrig nekar", `${imp}export async function GET() { const u = await getSessionUserId(); return Response.json({ u }); }`],
    ["pilfunktion utan koll", "export const POST = async () => Response.json({});"],
    ["återexport", 'export { GET } from "./other";'],
  ])("%s", (_namn, code) => {
    expect(openHandlers("x/route.ts", code)).toHaveLength(1);
  });

  it("men släpper igenom rätt skriven kod", () => {
    const ok = `${imp}export async function GET() { if (!(await getSessionUserId())) return apiUnauthorized(); return Response.json({}); }`;
    expect(missingAwait("x.ts", ok)).toEqual([]);
    expect(openHandlers("x/route.ts", ok)).toEqual([]);
  });
});
