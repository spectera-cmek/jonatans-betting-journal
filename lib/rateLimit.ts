// Spärr mot gissning av lösenord och inbjudningskod.
//
// Varje försök reserveras i LoginAttempt INNAN lösenordet prövas, så att många
// parallella anrop inte hinner förbi gränsen. Lyckas det tas reservationen bort.
// Nycklarna är HMAC av IP och användarnamn — inget sparas i klartext.
//
// Spärren får aldrig ta ner inloggningen: saknas tabellen (P2021/42P01), är
// klienten inte omgenererad eller faller databasen släpps försöket igenom och en
// rad loggas.

import { createHmac, randomUUID } from "node:crypto";

export const WINDOW_MS = 15 * 60 * 1000;
export const MAX_PER_ACCOUNT_IP = 10;
export const MAX_PER_IP = 30;
export const MAX_INVITE_PER_IP = 10;
export const TOO_MANY_MESSAGE = "För många försök. Vänta en stund och försök igen.";

/** Det av Prisma-klienten som spärren använder. */
export interface LoginAttemptDb {
  loginAttempt: {
    createMany(args: { data: { id: string; key: string; at: Date }[] }): Promise<unknown>;
    count(args: { where: { key: string; at: { gte: Date } } }): Promise<number>;
    findFirst(args: {
      where: { key: string; at: { gte: Date } };
      orderBy: { at: "asc" };
      select: { at: true };
    }): Promise<{ at: Date } | null>;
    deleteMany(args: {
      where: { id: { in: string[] } } | { key: { in: string[] } } | { at: { lt: Date } };
    }): Promise<unknown>;
  };
}

export interface Rule {
  key: string;
  max: number;
  /** Nollas helt när försöket lyckas. */
  clearOnSuccess?: boolean;
}

const hmac = (secret: string, value: string) => createHmac("sha256", secret).update(`rate-limit:${value}`).digest("base64url");

/** Vercel sätter huvudena själv och släpper inte igenom klientens egna värden. */
export function clientIp(headers: Headers): string {
  return headers.get("x-real-ip")?.trim() || headers.get("x-forwarded-for")?.split(",")[0].trim() || "okänd";
}

/** Konto+IP och IP. Inget konto-tak över alla IP: då kunde vem som helst låsa ute ägaren. */
export function loginRules(ip: string, username: string, secret: string): Rule[] {
  return [
    { key: `ip:${hmac(secret, ip)}`, max: MAX_PER_IP },
    { key: `konto:${hmac(secret, `${ip}\n${username}`)}`, max: MAX_PER_ACCOUNT_IP, clearOnSuccess: true },
  ];
}

export function inviteRules(ip: string, secret: string): Rule[] {
  return [{ key: `kod:${hmac(secret, ip)}`, max: MAX_INVITE_PER_IP }];
}

export type Attempt = { allowed: true; succeed(): Promise<void> } | { allowed: false; retryAfter: number };

const skipped: Attempt = { allowed: true, succeed: async () => {} };

function warn(error: unknown) {
  const code = (error as { code?: string })?.code ?? (error as Error)?.name ?? "okänt fel";
  console.warn(`[rate-limit] spärren är ur funktion (${code}) — försöket släpps igenom`);
}

export async function takeAttempt(db: LoginAttemptDb, rules: Rule[], now = new Date()): Promise<Attempt> {
  try {
    const since = new Date(now.getTime() - WINDOW_MS);
    await db.loginAttempt.deleteMany({ where: { at: { lt: since } } });
    const reserved = rules.map((r) => ({ id: randomUUID(), key: r.key, at: now }));
    const ids = reserved.map((r) => r.id);
    await db.loginAttempt.createMany({ data: reserved });

    let retryAfter = 0;
    for (const rule of rules) {
      const where = { key: rule.key, at: { gte: since } };
      if ((await db.loginAttempt.count({ where })) <= rule.max) continue;
      const oldest = await db.loginAttempt.findFirst({ where, orderBy: { at: "asc" }, select: { at: true } });
      const wait = Math.ceil(((oldest?.at ?? now).getTime() + WINDOW_MS - now.getTime()) / 1000);
      retryAfter = Math.max(retryAfter, wait, 1);
    }
    if (retryAfter) {
      // Ett avvisat försök räknas inte, annars förlängs spärren för evigt.
      await db.loginAttempt.deleteMany({ where: { id: { in: ids } } });
      return { allowed: false, retryAfter };
    }

    return {
      allowed: true,
      async succeed() {
        try {
          await db.loginAttempt.deleteMany({ where: { id: { in: ids } } });
          const keys = rules.filter((r) => r.clearOnSuccess).map((r) => r.key);
          if (keys.length) await db.loginAttempt.deleteMany({ where: { key: { in: keys } } });
        } catch (e) {
          warn(e);
        }
      },
    };
  } catch (e) {
    warn(e);
    return skipped;
  }
}
