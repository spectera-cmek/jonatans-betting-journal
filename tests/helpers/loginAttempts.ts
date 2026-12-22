import type { LoginAttemptDb } from "../../lib/rateLimit";

export type Attempt = { id: string; key: string; at: Date };

/** LoginAttempt-tabellen i minnet. */
export function memoryAttempts() {
  let rows: Attempt[] = [];
  const db: LoginAttemptDb = {
    loginAttempt: {
      async createMany({ data }) {
        rows.push(...data);
      },
      async count({ where }) {
        return rows.filter((r) => r.key === where.key && r.at >= where.at.gte).length;
      },
      async findFirst({ where }) {
        const hits = rows.filter((r) => r.key === where.key && r.at >= where.at.gte);
        return hits.sort((a, b) => a.at.getTime() - b.at.getTime())[0] ?? null;
      },
      async deleteMany({ where }) {
        rows = rows.filter((r) => {
          if ("id" in where) return !where.id.in.includes(r.id);
          if ("key" in where) return !where.key.in.includes(r.key);
          return !(r.at < where.at.lt);
        });
      },
    },
  };
  return { db, rows: () => rows };
}
