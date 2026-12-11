/**
 * Captures saved suggested trips (Issue 064): runs idea cards' searches once, live, and saves each finished run as
 * data/snapshots/<airport>.json, which ships with the build. Spends SerpApi searches and model tokens, so it prints
 * the plan and asks first.
 *
 * Usage: npm run snapshot                  (the cards the landing page shows now that are in season 4 weeks out)
 *        npm run snapshot -- --only CUN,SAN (these cards)
 *        add --yes to skip the question
 */
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { config } from "dotenv";
import { projectRoot } from "../mcp-server/lib/projectRoot";

const root = projectRoot();
config({ path: [path.join(root, ".env.local"), path.join(root, ".env")], quiet: true });

// Live data for the trips; activities only from saved searches, since no card asks for things to do.
process.env.FLIGHT_PROVIDER = "serpapi";
process.env.HOTEL_PROVIDER = "serpapi";
process.env.ACTIVITY_PROVIDER = "fixture";
delete process.env.DEMO_FALLBACK;
// Outbound flights and hotels, with room for one retry; the return lookup has its own limit of 1.
process.env.SERPAPI_MAX_CALLS_PER_RUN = "4";
// Files, not Redis: the runs are working copies, and the snapshot files are what gets published.
process.env.SMARTTRIP_STORAGE = "file";

async function main() {
  // Imported after the environment is set, since some modules read it when they load.
  const { loadIdeas } = await import("../agent/ideas");
  const { llmProvider } = await import("../agent/llm");
  const { captureSnapshot, defaultIdeas, SEARCHES_PER_SNAPSHOT, snapshotMessage, writeSnapshot } = await import("../agent/snapshots");
  const { reloadSnapshots } = await import("../agent/snapshotStore");
  const { dailyUsage, monthlyUsage } = await import("../mcp-server/lib/serpapi");
  const { serpapiMonthlyLimit } = await import("../mcp-server/lib/limits");
  const { todayIn } = await import("../mcp-server/lib/today");

  const provider = llmProvider();
  if (!provider.apiKey) throw new Error(`No API key: set ${provider.keyVar} in .env.local.`);
  if (!process.env.SERPAPI_API_KEY?.trim()) throw new Error("No SerpApi key: set SERPAPI_API_KEY in .env.local.");

  // The trips start from Honolulu, so "today" is Honolulu's.
  const today = todayIn("Pacific/Honolulu");
  const ideas = loadIdeas();
  const onlyArg = process.argv[process.argv.indexOf("--only") + 1];
  let chosen;
  if (process.argv.includes("--only")) {
    const codes = (onlyArg ?? "").split(",").map((c) => c.trim().toUpperCase()).filter(Boolean);
    chosen = codes.map((code) => {
      const idea = ideas.find((i) => i.airport === code);
      if (!idea) throw new Error(`No card for "${code}". Cards: ${ideas.map((i) => i.airport).join(", ")}.`);
      return idea;
    });
  } else {
    const picked = defaultIdeas(ideas, today);
    chosen = picked.chosen;
    for (const { idea, reason } of picked.skipped) console.log(`Skipping ${idea.airport} (${idea.title}): ${reason}.`);
  }
  if (chosen.length === 0) throw new Error("No cards to capture.");

  const month = await monthlyUsage();
  const day = await dailyUsage();
  console.log(`\nSnapshots: ${chosen.length} card(s), from ${today} (Honolulu).`);
  for (const idea of chosen) console.log(`- ${idea.airport}: ${snapshotMessage(idea, today).message}`);
  console.log(
    `\nSerpApi: about ${chosen.length * SEARCHES_PER_SNAPSHOT} live searches (${SEARCHES_PER_SNAPSHOT} each: flights, hotels, the best match's ` +
      `return flights); at most ${chosen.length * 5}. Used so far: ${month.calls} of ${serpapiMonthlyLimit()} this month, ${day.calls} today.`,
  );
  console.log(`Model: ${provider.model} via ${provider.name}, one run per card.`);

  if (!process.argv.includes("--yes")) {
    if (!process.stdin.isTTY) {
      console.log("Not a terminal: run again with --yes to go ahead. Nothing was spent.");
      return;
    }
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await rl.question("Go ahead? [y/N] ")).trim().toLowerCase();
    rl.close();
    if (answer !== "y" && answer !== "yes") {
      console.log("Nothing was spent.");
      return;
    }
  }

  const before = (await monthlyUsage()).calls;
  let saved = 0;
  for (const idea of chosen) {
    console.log(`\n${idea.airport}: searching…`);
    const result = await captureSnapshot(idea, { today, secrets: [process.env.SERPAPI_API_KEY, provider.apiKey] });
    if (!result.ok) {
      console.log(`  FAILED: ${result.error}${result.runId ? ` (run ${result.runId} in data/runs)` : ""}`);
      continue;
    }
    const file = await writeSnapshot(result.snapshot);
    saved++;
    const { run } = result.snapshot;
    const tokens = result.usage.promptTokens + result.usage.completionTokens;
    console.log(
      `  saved ${path.relative(root, file)}: ${run.trips?.length ?? 0} trip(s), return flights ${result.returnsSaved ? "saved" : "not saved"}, ` +
        `${result.usage.llmCalls} model calls, ${tokens.toLocaleString("en-US")} tokens. Opens at /results/${run.runId}`,
    );
  }
  reloadSnapshots();
  const after = (await monthlyUsage()).calls;
  console.log(`\nDone: ${saved} of ${chosen.length} saved. SerpApi searches used: ${after - before}.`);
}

main().catch((err) => {
  console.error(`FAILED: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
