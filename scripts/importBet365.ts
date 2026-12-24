// Import / sync real bet history from a bet365 account-statement PDF.
//
// Usage:
//   npm run import:bet365                 # dry-run: parse + print stats, DB untouched
//   npm run import:bet365 -- --confirm --user <username>
//                                         # INCREMENTAL: settle pending + add new slips
//                                         #   (matches on slip ref, never wipes, keeps
//                                         #    manually-added bets & enrichment)
//   npm run import:bet365 -- --confirm --user <username> --wipe   # full reset for that user
//                                         #   (--wipe requires --confirm, refuses a PDF with
//                                         #    0 slips, deletes + inserts in one transaction.
//                                         #    Run npm run backup first.)
//   npm run import:bet365 -- --sample 8   # also print first N parsed slips
//
// --user is required with --confirm: bets are imported into that account's log.
//
// Parsing + DB logic live in lib/bet365.mts (shared with the in-app import button).
// Profit is taken from the ACTUAL payout column (after tax), not recomputed.

import { PrismaClient } from "@prisma/client";
import fs from "node:fs";
import {
  parseSlipsFromBuffer,
  slipOutcome,
  unknownBetTypes,
  combinedOdds,
  importSlips,
  CONTROL_STAKE,
  CONTROL_PAYOUT,
  UNIT_KR,
  type Slip,
} from "../lib/bet365";

const PDF_PATH = process.env.BET365_PDF || "./statement.pdf";

function fmt(n: number): string {
  return n.toLocaleString("sv-SE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function printStats(slips: Slip[]) {
  let stake = 0;
  let payout = 0;
  const byOutcome: Record<string, number> = {};
  const byType: Record<string, number> = {};
  let noOdds = 0;
  let zeroStake = 0;
  for (const s of slips) {
    stake += s.stakeKr;
    payout += s.payoutKr;
    const o = slipOutcome(s);
    byOutcome[o] = (byOutcome[o] || 0) + 1;
    byType[s.type] = (byType[s.type] || 0) + 1;
    if (combinedOdds(s) === null && o !== "void") noOdds++;
    if (s.stakeKr === 0 && o !== "pending") zeroStake++;
  }

  console.log(`\nParsed slips: ${slips.length}`);
  console.log("By type:", byType);
  const unknown = Object.entries(unknownBetTypes(slips));
  if (unknown.length) {
    console.warn(`WARNING, unknown bet types: ${unknown.map(([t, n]) => `${t} (${n})`).join(", ")}`);
    console.warn("  Stake and payout are read as usual, but the odds are not. Add the type to lib/bet365.ts.");
  }
  console.log("By outcome:", byOutcome);
  console.log(`Slips with odds truncated in source PDF (non-void): ${noOdds} (estimated from payout where won)`);
  console.log(`Slips with unreadable stake (non-pending): ${zeroStake}`);
  if (CONTROL_STAKE > 0 && CONTROL_PAYOUT > 0) {
    console.log(`\nSum stake:   ${fmt(stake)} kr   (control ${fmt(CONTROL_STAKE)} kr, diff ${fmt(stake - CONTROL_STAKE)} / ${((stake / CONTROL_STAKE - 1) * 100).toFixed(2)}%)`);
    console.log(`Sum payout:  ${fmt(payout)} kr   (control ${fmt(CONTROL_PAYOUT)} kr, diff ${fmt(payout - CONTROL_PAYOUT)} / ${((payout / CONTROL_PAYOUT - 1) * 100).toFixed(2)}%)`);
  } else {
    console.log(`\nSum stake:   ${fmt(stake)} kr`);
    console.log(`Sum payout:  ${fmt(payout)} kr`);
  }
  console.log(`Net P/L:     ${fmt(payout - stake)} kr  = ${fmt((payout - stake) / UNIT_KR)} units`);
}

async function main() {
  const args = process.argv.slice(2);
  const confirm = args.includes("--confirm");
  const wipe = args.includes("--wipe");
  const sampleN = args.includes("--sample") ? Number(args[args.indexOf("--sample") + 1]) || 8 : 0;
  const username = args.includes("--user")
    ? (args[args.indexOf("--user") + 1] || "").trim().toLowerCase()
    : "";

  if (confirm && !username) {
    console.error("--confirm requires --user <username> (the account to import into).");
    process.exit(1);
  }

  if (wipe && !confirm) {
    console.error("--wipe deletes every bet for the user and requires --confirm.");
    process.exit(1);
  }

  console.log(`Reading ${PDF_PATH} ...`);
  const data = new Uint8Array(fs.readFileSync(PDF_PATH));
  const slips = await parseSlipsFromBuffer(data);

  printStats(slips);

  if (wipe && slips.length === 0) {
    console.error("\nRefusing --wipe: the PDF yielded 0 slips. Nothing was deleted.");
    process.exit(1);
  }

  if (sampleN) {
    console.log(`\n--- First ${sampleN} slips ---`);
    for (const s of slips.slice(0, sampleN)) {
      console.log(`\n[${s.date}] ${s.ref} ${s.type}  stake=${s.stakeKr} payout=${s.payoutKr} -> ${slipOutcome(s)} odds=${combinedOdds(s)}`);
      for (const l of s.legs) console.log(`   * "${l.selection}" | ${l.event} | mkt=${l.market} | odds=${l.odds} | ${l.outcome}`);
    }
  }

  if (!confirm) {
    console.log("\nDRY RUN — database not touched.");
    console.log("  --confirm         incremental: settle pending + add new (recommended)");
    console.log("  --confirm --wipe  full reset: delete all + re-import");
    return;
  }

  const prisma = new PrismaClient();
  try {
    const user = await prisma.user.findUnique({ where: { username } });
    if (!user) {
      console.error(`No user "${username}" found — register the account in the app first.`);
      process.exit(1);
    }
    if (wipe) {
      const existing = await prisma.bet.count({ where: { userId: user.id } });
      console.log(`\n--wipe: deleting ${existing} existing bets for ${username}, then re-importing ...`);
    } else {
      console.log(`\n--confirm: incremental import for ${username} (matching on slip ref) ...`);
    }
    const summary = await importSlips(prisma, slips, {
      userId: user.id,
      wipe,
      onProgress: (done, total) => {
        if (done % 500 === 0 || done === total) process.stdout.write(`\r  ${done}/${total}`);
      },
    });
    console.log("\nDone.");
    if (summary.wiped) {
      console.log(`  Imported ${summary.added} bets (wiped first).`);
    } else {
      console.log(`  Added new:        ${summary.added}`);
      console.log(`  Newly settled:    ${summary.settled}`);
      console.log(`  Updated (outcome/profit changed): ${summary.updated}`);
      console.log(`  importRef backfilled: ${summary.refBackfilled}`);
      console.log(`  Unchanged:        ${summary.unchanged}`);
    }
    console.log(`  Net P/L over parsed slips: ${fmt(summary.netUnits)} units (${fmt(summary.netUnits * UNIT_KR)} kr)`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
