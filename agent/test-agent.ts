// Run with: npx tsx agent/test-agent.ts
// No LLM or API calls: the agent loop is driven by a scripted fake LLM, and the tools use mock data.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type OpenAI from "openai";
import { loadAirports } from "../mcp-server/lib/data";
import { lookupAirport } from "../mcp-server/tools/lookupAirport";
import { IDEA_THEMES, loadIdeas } from "./ideas";
import { recordRequest } from "./recordRequest";
import { fakeLlm, type FakeTurn as Turn } from "./fakeLlm";
import { runAgent } from "./runAgent";
import { localToday, systemPrompt } from "./systemPrompt";

// Weather comes from saved Open-Meteo fixtures, so presentTrips makes no network calls.
process.env.SMARTTRIP_WEATHER = "fixture";

const root = path.resolve(import.meta.dirname, "..");
const readData = (file: string) => JSON.parse(readFileSync(path.join(root, "data", file), "utf8"));

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `\n      ${detail}` : ""}`);
}

const TODAY = "2026-11-01";
const complete = {
  origin: "Honolulu",
  destinations: ["Seattle"],
  destinationsFromIdeas: false,
  departDate: "2026-12-11",
  returnDate: "2026-12-15",
  travelers: 2,
  travelersDefaulted: false,
  budget: 1600,
  preferences: ["nonstop"],
  question: null,
};
const record = (changes: object) => recordRequest(JSON.stringify({ ...complete, ...changes }), TODAY);
const errorOf = (r: ReturnType<typeof recordRequest>) => ("error" in r ? r.error : "");


async function main() {
  // ---- data/ideas.json ----
  const ideas = loadIdeas();
  const airports = new Set(readData("airports.json").map((a: { code: string }) => a.code));
  check(`ideas.json has 10 to 14 ideas (${ideas.length})`, ideas.length >= 10 && ideas.length <= 14);
  const badIdeas = ideas.filter(
    (i) =>
      !i.title || !i.tagline || !i.destinationCity || !i.prompt.includes("{origin}") ||
      !IDEA_THEMES.includes(i.theme) || !i.months.length || i.months.some((m) => !Number.isInteger(m) || m < 1 || m > 12) ||
      Math.abs(i.cityLatitude) > 90 || Math.abs(i.cityLongitude) > 180,
  );
  check("every idea has all fields, a valid theme and months, and {origin} in its prompt", badIdeas.length === 0, badIdeas.map((i) => i.title).join(", "));
  const unknown = ideas.filter((i) => !airports.has(i.airport)).map((i) => i.airport);
  check("every idea airport is in airports.json", unknown.length === 0, unknown.join(", "));
  const thinMonths = [...Array(12).keys()].map((m) => m + 1).filter((m) => ideas.filter((i) => i.months.includes(m)).length < 4);
  check("every month has at least 4 ideas", thinMonths.length === 0, `months: ${thinMonths.join(", ")}`);

  // ---- mock data covers every idea ----
  const flights = readData("flights.json") as { origin: string; destination: string }[];
  const hotels = readData("hotels.json") as { destination: string }[];
  const uncovered = ideas.filter(
    (i) => !flights.some((f) => f.origin === "HNL" && f.destination === i.airport) || !hotels.some((h) => h.destination === i.airport),
  );
  check("mock flights from HNL and mock hotels exist for every idea airport", uncovered.length === 0, uncovered.map((i) => i.airport).join(", "));

  // ---- recordRequest validation ----
  const ok = record({});
  check("a complete request is recorded with nothing missing", "request" in ok && ok.request.missing.length === 0, errorOf(ok));
  check("no budget and no question -> error naming budget", /Missing: budget/.test(errorOf(record({ budget: null }))));
  const asked = record({ budget: null, question: "What's your total budget?" });
  check("no budget with a question -> recorded, missing budget", "request" in asked && asked.request.missing.join() === "budget", errorOf(asked));
  check("no origin -> missing origin", /Missing: origin/.test(errorOf(record({ origin: null }))));
  check("one date missing -> missing dates", /Missing: dates/.test(errorOf(record({ returnDate: null }))));
  const fromIdeas = record({ destinations: ["Cancún", "San Diego"], destinationsFromIdeas: true });
  check("destinations chosen from ideas count as a destination", "request" in fromIdeas && fromIdeas.request.missing.length === 0, errorOf(fromIdeas));
  check("more than 3 destinations -> error", /destinations/.test(errorOf(record({ destinations: ["A", "B", "C", "D"] }))));
  check("a past departDate -> error", /in the past/.test(errorOf(record({ departDate: "2026-10-01" }))));
  check("returnDate before departDate -> error", /must be after/.test(errorOf(record({ returnDate: "2026-12-10" }))));
  check("an impossible date -> error", /real date/.test(errorOf(record({ departDate: "2026-02-30" }))));
  check("invalid JSON -> error", /not valid JSON/.test(errorOf(recordRequest("{", TODAY))));

  // ---- system prompt ----
  const prompt = systemPrompt(TODAY);
  check("system prompt has today's date and weekday", prompt.includes("Sunday, 2026-11-01"));
  check("system prompt lists every idea airport", ideas.every((i) => prompt.includes(`(${i.airport})`)));
  check("system prompt no longer forbids questions", !/never ask/i.test(prompt));

  // ---- skills (Issue 051): listed by name and description only, loaded on demand ----
  const skillsDir = mkdtempSync(path.join(tmpdir(), "smarttrip-skills-"));
  mkdirSync(path.join(skillsDir, "over-budget-revision"));
  writeFileSync(
    path.join(skillsDir, "over-budget-revision", "SKILL.md"),
    "---\nname: over-budget-revision\ndescription: Use when no presented trip fits the budget.\n---\n\nCall budgetGap, then relax one preference at a time.\n",
  );
  process.env.SMARTTRIP_SKILLS_DIR = path.join(skillsDir, "none");
  check("without skills the prompt has no Skills section", !/^Skills:/m.test(systemPrompt(TODAY)));
  process.env.SMARTTRIP_SKILLS_DIR = skillsDir;
  const withSkills = systemPrompt(TODAY);
  check(
    "the prompt lists each skill's name and description, not its instructions",
    withSkills.includes("- over-budget-revision: Use when no presented trip fits the budget.") && !withSkills.includes("relax one preference at a time"),
  );
  check("localToday is YYYY-MM-DD", /^\d{4}-\d{2}-\d{2}$/.test(localToday()));

  // ---- one place named: it is the destination, not both ends ----
  const allAirports = await loadAirports();
  const airportOf = (place: string) => lookupAirport(allAirports, place)[0]?.code;
  const recordWith = (changes: object) => recordRequest(JSON.stringify({ ...complete, ...changes }), TODAY, airportOf);
  check(
    "an origin that is also a destination is refused, with what to do instead",
    /same place.*set origin to null/.test(errorOf(recordWith({ origin: "Seattle", destinations: ["SEA"] }))),
  );
  check("the same name in both is refused even without airport data", /same place/.test(errorOf(record({ origin: "seattle", destinations: ["Seattle"] }))));
  check("different places are fine", "request" in recordWith({ origin: "Honolulu", destinations: ["Seattle", "Portland"] }));
  check(
    "a lone destination with a question is accepted",
    "request" in recordWith({ origin: null, destinations: ["Seattle"], question: "Where are you flying from?" }),
  );

  // ---- the agent gets presentTrips for totals, not checkBudget or estimateTransport ----
  let offered: string[] = [];
  const spy = {
    chat: {
      completions: {
        create: async (params: { tools?: { function: { name: string } }[] }) => {
          offered = (params.tools ?? []).map((t) => t.function.name);
          return { choices: [{ message: { role: "assistant", content: "Hi." } }] };
        },
      },
    },
  };
  await runAgent([{ role: "user", content: "hi" }], undefined, { llm: spy as never });
  check(
    "the agent is offered the trip tools without checkBudget and estimateTransport",
    offered.join() === "recordRequest,lookupAirport,searchFlights,searchHotels,searchActivities,getWeather,presentTrips,budgetGap,loadSkill",
    offered.join(),
  );

  // ---- runAgent rules, with a scripted LLM ----
  const user: OpenAI.Chat.ChatCompletionMessageParam[] = [{ role: "user", content: "Honolulu to Seattle Dec 11-15, 2 of us" }];
  const futureRequest = { ...complete, departDate: "2027-12-11", returnDate: "2027-12-15" };
  const search = { origin: "HNL", destination: "SEA", departDate: "2027-12-11", returnDate: "2027-12-15" };
  const hotelSearch = { destination: "SEA", checkIn: search.departDate, checkOut: search.returnDate, travelers: complete.travelers };
  const searchTurn: Turn = {
    calls: [
      { name: "searchFlights", args: search },
      { name: "searchHotels", args: hotelSearch },
    ],
  };
  // Mock ids: f003 is the $385 Delta 1-stop and h002 the $135 Pike Place Inn (14 mi from the airport). The request says
  // "nonstop", so the 1-stop trip names it as relaxed (Issue 048).
  const relaxed = { preference: "nonstop", how: "1 stop" };
  const present = (travelers = 2): Turn => ({
    calls: [
      {
        name: "presentTrips",
        args: {
          budget: 1600,
          travelers,
          trips: [{ flightId: "f003", hotelId: "h002", reason: "Walkable hotel.", relaxedPreference: relaxed }],
          assumptions: ["Used SEA, Seattle's main airport."],
        },
      },
    ],
  });

  const question = await runAgent(user, undefined, {
    llm: fakeLlm([
      {
        calls: [
          { name: "recordRequest", args: { ...futureRequest, budget: null, question: "What's your total budget?" } },
          { name: "searchFlights", args: { origin: "HNL", destination: "SEA", departDate: "2027-12-11", returnDate: "2027-12-15" } },
        ],
      },
    ]),
  });
  const searched = question.trace.filter((t) => t.name !== "recordRequest" && !t.isError);
  check("a question ends the run as needs_input", question.status === "needs_input" && question.answer === "What's your total budget?");
  check("no search tool runs alongside the question", searched.length === 0, JSON.stringify(question.trace.map((t) => t.name)));
  check("the request is returned with missing budget", question.request?.missing.join() === "budget");
  const last = question.messages[question.messages.length - 1];
  check("the conversation ends on the question, ready for the answer", last.role === "assistant" && last.content === "What's your total budget?");

  const order = await runAgent(user, undefined, {
    llm: fakeLlm([
      { calls: [{ name: "lookupAirport", args: { query: "Seattle" } }] },
      { calls: [{ name: "recordRequest", args: futureRequest }] },
      { calls: [{ name: "lookupAirport", args: { query: "Seattle" } }] },
      searchTurn,
      present(),
      { text: "Plan." },
    ]),
  });
  check(
    "a search before recordRequest is refused, then works after it",
    /call recordRequest first/.test(order.trace[0]?.result ?? "") && order.trace[2]?.name === "lookupAirport" && !order.trace[2].isError,
    JSON.stringify(order.trace.map((t) => [t.name, t.isError])),
  );
  check("a complete run ends as done with the final text", order.status === "done" && order.answer === "Plan.");
  const [trip] = order.trips ?? [];
  // $385 x 2 + $135 x 4 + ($8 + $2.50 x 14) x 2 = 770 + 540 + 86
  check(
    "runAgent returns the server's trips: best match, totals, and sources",
    order.trips?.length === 1 && trip.bestMatch && trip.totals.total === 1396 && trip.withinBudget &&
      trip.flight.id === "f003" && trip.hotel.nights === 4 && trip.sources.flight === "mock",
    JSON.stringify(trip?.totals),
  );
  check(
    "the relaxed preference and the assumptions are saved on the trip",
    JSON.stringify(trip?.relaxedPreference) === JSON.stringify(relaxed) && JSON.stringify(trip?.assumptions) === JSON.stringify(["Used SEA, Seattle's main airport."]),
    JSON.stringify([trip?.relaxedPreference, trip?.assumptions]),
  );

  const nudge = await runAgent(user, undefined, {
    llm: fakeLlm([
      { text: "What's your budget?" },
      { calls: [{ name: "recordRequest", args: futureRequest }] },
      searchTurn,
      present(),
      { text: "Plan." },
    ]),
  });
  const nudgeMessage = nudge.messages.find((m) => m.role === "user" && String(m.content).startsWith("(SmartTrip)"));
  check("prose without recordRequest gets one nudge, then the run continues", Boolean(nudgeMessage) && nudge.status === "done" && nudge.request !== null);

  const unpresented = await runAgent(user, undefined, {
    llm: fakeLlm([
      { calls: [{ name: "recordRequest", args: futureRequest }] },
      searchTurn,
      { text: "Total $1,396." },
      present(),
      { text: "Plan." },
    ]),
  });
  const presentNudge = unpresented.messages.filter((m) => m.role === "user" && String(m.content).includes("call presentTrips"));
  check(
    "an answer without presentTrips gets one nudge, then presentTrips runs",
    presentNudge.length === 1 && unpresented.trips?.length === 1 && unpresented.answer === "Plan.",
  );

  const stubborn = await runAgent(user, undefined, {
    llm: fakeLlm([{ calls: [{ name: "recordRequest", args: futureRequest }] }, { text: "Total $1,396." }]),
  });
  check("the presentTrips nudge is sent only once", stubborn.status === "done" && stubborn.trips === null);

  const mismatch = await runAgent(user, undefined, {
    llm: fakeLlm([{ calls: [{ name: "recordRequest", args: futureRequest }] }, searchTurn, present(3), { text: "Plan." }]),
  });
  check(
    "presentTrips rejects travelers that differ from the recorded request",
    /recorded request says 2/.test(mismatch.trace.find((t) => t.name === "presentTrips")?.result ?? "") && mismatch.trips === null,
  );

  // ---- relaxed preferences and assumptions (Issue 048) ----
  /** One presentTrips call with these changes to the scripted plan; returns its result text and the trips shown. */
  const presentWith = async (trip: object, extra: object = {}) => {
    const args = { budget: 1600, travelers: 2, trips: [{ flightId: "f003", hotelId: "h002", reason: "Walkable hotel.", ...trip }], ...extra };
    const r = await runAgent(user, undefined, {
      llm: fakeLlm([{ calls: [{ name: "recordRequest", args: futureRequest }] }, searchTurn, { calls: [{ name: "presentTrips", args }] }, { text: "Plan." }]),
    });
    return { result: r.trace.find((t) => t.name === "presentTrips")?.result ?? "", trips: r.trips };
  };
  const unmarked = await presentWith({});
  check(
    "a 1-stop trip for a nonstop request is rejected until it names the relaxed preference",
    /PREFERENCE_NOT_MET: Trip 1: flight f003 has 1 stop, but the user asked for "nonstop"/.test(unmarked.result) && unmarked.trips === null,
    unmarked.result,
  );
  const unknownPref = await presentWith({ relaxedPreference: { preference: "cheap hotel", how: "budget inn" } });
  check("relaxing a preference the user never gave is rejected", /RELAXED_UNKNOWN_PREFERENCE/.test(unknownPref.result) && unknownPref.trips === null, unknownPref.result);
  const pricedHow = await presentWith({ relaxedPreference: { preference: "nonstop", how: "1 stop, saves $270" } });
  check("a price in relaxedPreference.how is rejected", /how must not contain prices/.test(pricedHow.result) && pricedHow.trips === null, pricedHow.result);
  const pricedAssumption = await presentWith({ relaxedPreference: relaxed }, { assumptions: ["Hotel is about $135 a night."] });
  check("a price in an assumption is rejected", /assumptions must not contain prices/.test(pricedAssumption.result) && pricedAssumption.trips === null, pricedAssumption.result);
  const tooMany = await presentWith({ relaxedPreference: relaxed }, { assumptions: ["One.", "Two.", "Three.", "Four.", "Five."] });
  check("more than 4 assumptions are rejected", /at most 4 assumptions/.test(tooMany.result) && tooMany.trips === null, tooMany.result);
  // ---- budgetGap (Issue 050): over budget, ask which package fits, then present it ----
  // f001 is the $520 Alaska nonstop and h001 the $240 Harbor View: 1040 + 960 + 86 = $2,086, over the $1,600 budget.
  const revised = await runAgent(user, undefined, {
    llm: fakeLlm([
      { calls: [{ name: "recordRequest", args: futureRequest }] },
      searchTurn,
      { calls: [{ name: "presentTrips", args: { budget: 1600, travelers: 2, trips: [{ flightId: "f001", hotelId: "h001", reason: "Nonstop, harbor views." }] } }] },
      { calls: [{ name: "budgetGap", args: {} }] },
      // The scripted model takes the first option, as the prompt says: h006, the $105 Lakeside Motel 22 mi out, is the
      // fitting package that keeps the most of the trip (1040 + 420 + 126 = $1,586).
      { calls: [{ name: "presentTrips", args: { budget: 1600, travelers: 2, trips: [{ flightId: "f001", hotelId: "h006", reason: "Nonstop, lakeside motel." }] } }] },
      { text: "Plan." },
    ]),
  });
  const gapEntry = revised.trace.find((t) => t.name === "budgetGap");
  const gapResult = gapEntry && !gapEntry.isError ? JSON.parse(gapEntry.result) : null;
  check(
    "budgetGap reports the gap of the over-budget trip from the server's totals",
    gapResult?.tripId === "t1" && gapResult.total === 2086 && gapResult.gap === 486,
    gapEntry?.result.slice(0, 300),
  );
  const firstOption = gapResult?.options?.[0];
  check(
    "its first option fits without relaxing nonstop, and presentTrips then shows it within budget",
    firstOption?.fits === true && firstOption.relaxes.length === 0 && firstOption.flightId === "f001" && firstOption.hotelId === "h006" &&
      revised.trips?.[0]?.totals.total === firstOption.total && revised.trips?.[0]?.withinBudget === true,
    JSON.stringify([firstOption, revised.trips?.[0]?.totals]),
  );

  // ---- loadSkill in a run: the instructions come back, and the step is in the trace ----
  const skilled = await runAgent(user, undefined, {
    llm: fakeLlm([
      { calls: [{ name: "recordRequest", args: futureRequest }] },
      { calls: [{ name: "loadSkill", args: { name: "over-budget-revision" } }] },
      { calls: [{ name: "loadSkill", args: { name: "packing-list" } }] },
      { text: "Plan." },
    ]),
  });
  const [loadedStep, unknownStep] = skilled.trace.filter((t) => t.name === "loadSkill");
  check(
    "a loaded skill's instructions reach the model and the step is in the trace",
    loadedStep && !loadedStep.isError && /relax one preference at a time/.test(loadedStep.result) &&
      skilled.messages.some((m) => m.role === "tool" && typeof m.content === "string" && m.content.includes("relax one preference at a time")),
    JSON.stringify(loadedStep),
  );
  check("an unknown skill comes back as a readable error", unknownStep?.isError === true && /Unknown skill "packing-list"/.test(unknownStep.result), unknownStep?.result);
  delete process.env.SMARTTRIP_SKILLS_DIR;

  // ---- the real over-budget-revision skill (Issue 052) ----
  const realPrompt = systemPrompt(TODAY);
  check("the real prompt lists over-budget-revision", /^- over-budget-revision: Use when presentTrips shows no trip within the budget/m.test(realPrompt));
  check(
    "step 6 points to the skill instead of spelling out the ladder",
    realPrompt.includes("6. If presentTrips shows no trip within budget, load the over-budget-revision skill and follow it.") && !/call budgetGap\./.test(realPrompt),
  );
  // Over budget (f001 + h001 is $2,086 for a $1,600 budget), load the skill, ask budgetGap, present its first option first
  // and keep the preferred trip second. The first revised presentTrips names a hotel that doesn't exist: the round stays
  // open until the call succeeds (Issue 053).
  const overBudget = await runAgent(user, undefined, {
    llm: fakeLlm([
      { calls: [{ name: "recordRequest", args: futureRequest }] },
      searchTurn,
      { calls: [{ name: "presentTrips", args: { budget: 1600, travelers: 2, trips: [{ flightId: "f001", hotelId: "h001", reason: "Nonstop, harbor views." }] } }] },
      { calls: [{ name: "loadSkill", args: { name: "over-budget-revision" } }] },
      { calls: [{ name: "budgetGap", args: {} }] },
      { calls: [{ name: "presentTrips", args: { budget: 1600, travelers: 2, trips: [{ flightId: "f001", hotelId: "h999", reason: "A typo." }] } }] },
      {
        calls: [
          {
            name: "presentTrips",
            args: {
              budget: 1600,
              travelers: 2,
              trips: [
                { flightId: "f001", hotelId: "h006", reason: "Same nonstop, a cheaper lakeside motel." },
                { flightId: "f001", hotelId: "h001", reason: "The harbor-view hotel you'd prefer, over budget." },
              ],
            },
          },
        ],
      },
      { text: "Plan." },
    ]),
  });
  const skillStep = overBudget.trace.find((t) => t.name === "loadSkill");
  check("the agent loads the real skill text", Boolean(skillStep && !skillStep.isError && /## 2\. Go down the ladder/.test(skillStep.result)), skillStep?.result.slice(0, 120));
  const shownTotals = (overBudget.trips ?? []).map((t) => [t.hotel.id, t.withinBudget]);
  check(
    "the revised plan shows the fitting package first and the preferred one second",
    JSON.stringify(shownTotals) === JSON.stringify([["h006", true], ["h001", false]]),
    JSON.stringify(shownTotals),
  );
  // ---- the revision is recorded (Issue 053) ----
  const [, failedPresent, revisedPresent] = overBudget.trace.filter((t) => t.name === "presentTrips");
  check("a failed presentTrips in the round records nothing", failedPresent?.isError === true && !/"revision"/.test(failedPresent.result), failedPresent?.result);
  check(
    "the presentTrips that succeeds ends round 1 and tells the model what changed",
    JSON.stringify(JSON.parse(revisedPresent?.result ?? "{}").revision) ===
      JSON.stringify({ round: 1, changes: "same flight; hotel: Harbor View Hotel → Lakeside Motel" }),
    revisedPresent?.result,
  );
  const [recorded] = overBudget.revisions;
  check(
    "the run returns the revision: before, after and saving from the server's totals",
    overBudget.revisions.length === 1 && recorded.before.total === 2086 && recorded.before.overBy === 486 && recorded.after.hotelId === "h006" &&
      recorded.after.withinBudget && recorded.saves === 2086 - 1586 && recorded.relaxed === undefined,
    JSON.stringify(overBudget.revisions),
  );

  // ---- the activity-planning skill (Issue 055): search, load the skill, present a day plan ----
  check(
    "the prompt sends sights requests to the activity-planning skill",
    /^- activity-planning: Use when the user wants sights/m.test(realPrompt) &&
      realPrompt.includes("call searchActivities for each destination you will present, then load the activity-planning skill and follow it."),
  );
  process.env.ACTIVITY_PROVIDER = "fixture";
  // The saved Seattle search: 01 Kerry Park and 04 Chihuly Garden and Glass (area A), 06 Argosy Cruises and
  // 07 Sky View Observatory (area E), 08 the Klondike Gold Rush museum (area E, indoors).
  const sights = await runAgent(user, undefined, {
    llm: fakeLlm([
      { calls: [{ name: "recordRequest", args: futureRequest }] },
      { calls: [...(searchTurn.calls ?? []), { name: "searchActivities", args: { destination: "SEA" } }] },
      { calls: [{ name: "loadSkill", args: { name: "activity-planning" } }] },
      {
        calls: [
          {
            name: "presentTrips",
            args: {
              budget: 1600,
              travelers: 2,
              trips: [
                {
                  flightId: "f001",
                  hotelId: "h006",
                  activityIds: ["a-68c9-01", "a-68c9-04", "a-68c9-06", "a-68c9-07"],
                  reason: "Nonstop, with two days of sights around Seattle Center and downtown.",
                  dayPlan: [
                    { date: "2027-12-13", activityIds: ["a-68c9-06", "a-68c9-07"], rainyDayId: "a-68c9-08" },
                    { date: "2027-12-12", activityIds: ["a-68c9-01", "a-68c9-04"] },
                  ],
                },
              ],
            },
          },
        ],
      },
      { text: "Plan." },
    ]),
  });
  delete process.env.ACTIVITY_PROVIDER;
  const planStep = sights.trace.find((t) => t.name === "loadSkill");
  check("the agent loads the real activity-planning text", Boolean(planStep && !planStep.isError && /## 4\. Plan for rain/.test(planStep.result)), planStep?.result.slice(0, 120));
  const dayPlan = sights.trips?.[0]?.dayPlan;
  check(
    "the trip keeps the day plan by date, with the rainy-day place",
    JSON.stringify(dayPlan?.map((d) => [d.date, d.activityIds, d.rainyDay?.name ?? null])) ===
      JSON.stringify([
        ["2027-12-12", ["a-68c9-01", "a-68c9-04"], null],
        ["2027-12-13", ["a-68c9-06", "a-68c9-07"], "Klondike Gold Rush National Historical Park"],
      ]),
    JSON.stringify(dayPlan) ?? JSON.stringify(sights.trace.filter((t) => t.isError)),
  );

  // ---- the hotel-choice skill (Issue 056): loaded in the same turn as the searches ----
  check(
    "the prompt sends hotel preferences to the hotel-choice skill, alongside the searches",
    /^- hotel-choice: Use when choosing hotels from searchHotels/m.test(realPrompt) &&
      realPrompt.includes("call loadSkill for hotel-choice in the same turn as the searches"),
  );
  const hotelPick = await runAgent(user, undefined, {
    llm: fakeLlm([
      { calls: [{ name: "recordRequest", args: { ...futureRequest, preferences: ["walkable to downtown"] } }] },
      { calls: [...(searchTurn.calls ?? []), { name: "loadSkill", args: { name: "hotel-choice" } }] },
      {
        calls: [
          {
            name: "presentTrips",
            args: {
              budget: 1600,
              travelers: 2,
              trips: [{ flightId: "f001", hotelId: "h002", reason: "Nonstop; rated 4.2, half a mile from downtown." }],
            },
          },
        ],
      },
      { text: "Done." },
    ]),
  });
  const hotelSteps = hotelPick.trace.map((t) => t.name);
  const hotelSkill = hotelPick.trace.find((t) => t.name === "loadSkill");
  check(
    "the agent loads the real hotel-choice text in the search turn, before presentTrips",
    Boolean(hotelSkill && !hotelSkill.isError && /## 2\. Trust ratings that many guests gave/.test(hotelSkill.result)) &&
      hotelSteps.indexOf("loadSkill") < hotelSteps.indexOf("presentTrips"),
    `${hotelSteps.join(", ")} | ${hotelSkill?.result.slice(0, 120)}`,
  );
  check("the hotel-choice run presents its trip", hotelPick.trips?.[0]?.hotel.id === "h002", JSON.stringify(hotelPick.trips?.[0]?.hotel));

  // ---- limits on one run (Issue 059) ----
  /** A model that keeps searching, reports usage, and records what it was sent. */
  const sent: { max_tokens?: number; signal?: AbortSignal }[] = [];
  const looping = (promptTokens: number, wait?: (signal: AbortSignal) => Promise<void>) => {
    let n = 0;
    const create = async (body: { max_tokens?: number }, opts?: { signal?: AbortSignal }) => {
      sent.push({ max_tokens: body.max_tokens, signal: opts?.signal });
      if (wait && opts?.signal) await wait(opts.signal);
      n++;
      const calls = n === 1 ? [{ name: "recordRequest", args: futureRequest }] : [{ name: "lookupAirport", args: { query: `Seattle ${n}` } }];
      return {
        usage: { prompt_tokens: promptTokens, completion_tokens: 100 },
        choices: [{ message: { role: "assistant", content: null, tool_calls: calls.map((c, i) => ({ id: `c${n}_${i}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })) } }],
      };
    };
    return { chat: { completions: { create } } } as unknown as Pick<OpenAI, "chat">;
  };
  const limitEnv = ["AGENT_MAX_RUN_TOKENS", "AGENT_DEADLINE_SECONDS", "AGENT_MAX_COMPLETION_TOKENS"].map((k) => [k, process.env[k]] as const);

  process.env.AGENT_MAX_RUN_TOKENS = "250";
  const spent = await runAgent(user, undefined, { llm: looping(100) });
  check(
    "a run stops at its token budget, after at most one call past it",
    spent.status === "stopped_early" && spent.stopReason === "tokens" && spent.usage.llmCalls === 2 && spent.usage.promptTokens + spent.usage.completionTokens === 400,
    JSON.stringify({ status: spent.status, reason: spent.stopReason, usage: spent.usage }),
  );
  check("each model call is capped at 4000 completion tokens by default, and gets the run's abort signal", sent.every((s) => s.max_tokens === 4000 && s.signal instanceof AbortSignal), JSON.stringify(sent.map((s) => s.max_tokens)));
  delete process.env.AGENT_MAX_RUN_TOKENS;

  process.env.AGENT_MAX_COMPLETION_TOKENS = "1500";
  sent.length = 0;
  process.env.AGENT_DEADLINE_SECONDS = "1";
  const started = Date.now();
  // The second model call hangs until the deadline aborts it, as a slow gateway would.
  let calls = 0;
  const hung = await runAgent(user, undefined, {
    llm: looping(10, (signal) => {
      calls++;
      if (calls === 1) return Promise.resolve();
      return new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    }),
  });
  const took = Date.now() - started;
  check(
    "a model call still running at the deadline is aborted and the run stops early",
    hung.status === "stopped_early" && hung.stopReason === "deadline" && took >= 1000 && took < 3000 && hung.trace[0]?.name === "recordRequest",
    JSON.stringify({ status: hung.status, reason: hung.stopReason, took }),
  );
  check("AGENT_MAX_COMPLETION_TOKENS sets the per-call cap", sent.every((s) => s.max_tokens === 1500), JSON.stringify(sent.map((s) => s.max_tokens)));
  process.env.AGENT_DEADLINE_SECONDS = "0";
  const badLimit = await runAgent(user, undefined, { llm: looping(10) }).then(
    () => "",
    (err: Error) => err.message,
  );
  check("a limit set to 0 or a non-number is a configuration error", /AGENT_DEADLINE_SECONDS must be a whole number above 0, not "0"/.test(badLimit), badLimit);
  for (const [k, v] of limitEnv) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const looped = await runAgent(user, undefined, { llm: looping(10) });
  check("the step cap still stops a looping run, now saying so", looped.status === "stopped_early" && looped.stopReason === "steps", JSON.stringify(looped.stopReason));

  const none = await presentWith({ relaxedPreference: relaxed });
  check("assumptions are optional: none saves an empty list", JSON.stringify(none.trips?.[0]?.assumptions) === "[]", JSON.stringify(none.trips?.[0]));

  // ---- validateItinerary inside presentTrips: every problem with a fix, and the agent can recover ----
  const { travelers: _t, ...oneGuest } = hotelSearch;
  const guests = await runAgent(user, undefined, {
    llm: fakeLlm([
      { calls: [{ name: "recordRequest", args: futureRequest }] },
      { calls: [{ name: "searchFlights", args: search }, { name: "searchHotels", args: oneGuest }] },
      present(),
      { calls: [{ name: "searchHotels", args: hotelSearch }] },
      present(),
      { text: "Plan." },
    ]),
  });
  const presents = guests.trace.filter((t) => t.name === "presentTrips");
  check(
    "a hotel searched for 1 guest on a 2-person trip is rejected with HOTEL_GUESTS and a fix",
    presents[0]?.isError === true && /HOTEL_GUESTS: .*searched for 1 guest.* Fix: Search hotels again with travelers: 2\./.test(presents[0].result),
    presents[0]?.result,
  );
  check("after searching hotels for 2 guests the same plan is accepted", presents[1]?.isError === false && guests.status === "done" && guests.trips?.length === 1);

  const fromMaui = await runAgent(user, undefined, {
    llm: fakeLlm([{ calls: [{ name: "recordRequest", args: { ...futureRequest, origin: "Maui" } }] }, searchTurn, present(), { text: "Plan." }]),
  });
  check(
    "a flight from HNL when the recorded origin is Maui is rejected with ORIGIN_MISMATCH",
    /ORIGIN_MISMATCH: .*leaves from HNL, but the recorded origin is OGG/.test(fromMaui.trace.find((t) => t.name === "presentTrips")?.result ?? "") &&
      fromMaui.trips === null,
    fromMaui.trace.find((t) => t.name === "presentTrips")?.result,
  );

  const capped = await runAgent(user, undefined, { llm: fakeLlm([{ calls: [{ name: "recordRequest", args: futureRequest }] }]) });
  check("hitting the step cap ends as stopped_early", capped.status === "stopped_early" && capped.answer === null);

  console.log(failures ? `\n${failures} check(s) failed` : "\nAll agent checks passed");
  process.exit(failures ? 1 : 0);
}

main();
