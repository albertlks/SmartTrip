// Run with: npx tsx lib/test-saved.ts
// Saved suggested trips on the page (Issue 065): which idea cards open one, the note, and the badges. No API calls.
import { loadIdeas } from "../agent/ideas";
import { getRun, publicRun } from "../agent/runStore";
import { loadSnapshots, type Snapshot } from "../agent/snapshotStore";
import { freshness } from "./freshness";
import { savedCards, savedOn, savedSearchNote } from "./savedSearch";
import { toRowView } from "./tripRow";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `\n      ${detail}` : ""}`);
}

async function main() {
  const ideas = loadIdeas();
  const card = (code: string) => ideas.find((i) => i.airport === code)!;
  // A snapshot made up for the test, so it doesn't change when the real ones are captured again.
  const make = (idea: string, departDate: string, total: number): Snapshot => ({
    snapshot: { idea, title: idea, capturedAt: "2026-12-11T03:00:00Z", origin: "HNL", message: "m", departDate, returnDate: "2027-01-13" },
    run: {
      runId: `00000000-0000-4000-8000-0000000065${idea === "CUN" ? "01" : "02"}`,
      createdAt: "2026-12-11T03:00:00Z",
      status: "done",
      message: "m",
      request: null,
      trips: [{ totals: { total } }] as unknown as Snapshot["run"]["trips"],
      answer: null,
      trace: [],
      usage: { llmCalls: 0, promptTokens: 0, completionTokens: 0 },
    },
  });

  // ---- which cards open a saved trip ----
  const snaps = [make("CUN", "2027-01-07", 1917), make("SAN", "2027-01-07", 579.5), make("PHX", "2026-12-10", 1299)];
  const cards = savedCards([card("CUN"), card("SAN"), card("PHX"), card("JFK")], snaps, "2026-12-10");
  check(
    "a card with a snapshot opens it, and says when, from where, and the best match's total",
    cards.CUN?.href === "/results/00000000-0000-4000-8000-000000006501" && cards.CUN.line === "Saved search · Jan 7–13 from Honolulu · best match $1,917",
    JSON.stringify(cards.CUN),
  );
  check("cents are kept in the card's total", cards.SAN?.line.endsWith("best match $579.50") ?? false, cards.SAN?.line);
  check("a snapshot whose trip leaves today or earlier isn't linked", !("PHX" in cards));
  check("a card without a snapshot isn't linked (it fills the search box as before)", !("JFK" in cards));
  check("a snapshot for a card that isn't shown isn't linked", !("CUN" in savedCards([card("SAN")], snaps, "2026-12-10")));

  // ---- the note and the badges ----
  check("the capture date is Honolulu's (03:00 UTC on Dec 11 is still Dec 10 there)", savedOn("2026-12-11T03:00:00Z") === "Dec 10, 2026");
  const note = savedSearchNote("2026-12-11T03:00:00Z", "2027-01-07", "2027-01-13");
  check(
    "the note says when it was searched, for which dates, that prices may have changed, and that changes need a code",
    note.title === "Saved search from Dec 10, 2026" && /searched this live on Dec 10, 2026 for Jan 7–13\./.test(note.body) && /may have changed/.test(note.body) && /access code/.test(note.body),
    JSON.stringify(note),
  );
  const now = Date.parse("2026-12-20T00:00:00Z");
  const fresh = Date.parse("2026-12-19T23:59:00Z");
  check("a live search a minute old is Live", freshness("serpapi", "miss", fresh, now).label === "Live");
  const saved = freshness("serpapi", "miss", fresh, now, "2026-12-11T03:00:00Z");
  check("the same data in a saved trip says Saved search, with the date in the tooltip", saved.label === "Saved search" && saved.tone === "neutral" && /from Dec 10, 2026/.test(saved.title), JSON.stringify(saved));
  check("sample data still says so in a saved trip", freshness("mock", undefined, undefined, now, "2026-12-11T03:00:00Z").label === "Sample data");

  // ---- the real snapshots in data/snapshots ----
  const real = [...loadSnapshots().values()];
  check("the committed snapshots load", real.length >= 1, `${real.length}`);
  const first = real[0];
  if (first) {
    const run = publicRun((await getRun(first.run.runId))!);
    check("a real snapshot's run carries its capture date to the page", run.savedSearch?.capturedAt === first.snapshot.capturedAt);
    const row = toRowView(run.trips![0], run.request, undefined, now, run.savedSearch?.capturedAt);
    check("its trip rows' flight and hotel badges say Saved search", row.sources.flight.label === "Saved search" && row.sources.hotel.label === "Saved search");
  }

  console.log(failures === 0 ? "\nAll saved-trip checks passed." : `\n${failures} saved-trip check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
