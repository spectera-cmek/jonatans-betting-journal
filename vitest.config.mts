import { defineConfig } from "vitest/config";

// Servern (Vercel) och CI går i UTC. På en svensk dator skulle ett datum som
// räknas i serverns tid annars se rätt ut i testerna och bli fel i drift.
process.env.TZ = "UTC";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
