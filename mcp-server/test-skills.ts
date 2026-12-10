// Run with: npx tsx mcp-server/test-skills.ts
// No API calls: the skills loader on temporary skill folders, the loadSkill tool's rules, and a check that every real
// skill in skills/ is valid (frontmatter, name, length, no prices).
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { TRIP_TOOLS } from "../agent/runAgent";
import { GAP_FIELDS } from "./lib/budgetGap";
import { newRunContext } from "./lib/runContext";
import { loadSkills, MAX_SKILL_WORDS, parseSkill } from "./lib/skills";
import { registerLoadSkill } from "./tools/loadSkill";
import { dayPlanDayInput, presentTripsInput, relaxedPreferenceInput } from "./tools/presentTrips";
import { ACTIVITY_FIELDS } from "./tools/searchActivities";
import { HOTEL_FIELDS } from "./tools/searchHotels";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `\n      ${detail}` : ""}`);
}
const same = (name: string, actual: unknown, expected: unknown) =>
  check(name, JSON.stringify(actual) === JSON.stringify(expected), `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
const errorOf = (fn: () => unknown) => {
  try {
    fn();
    return "";
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
};

const skillText = (name: string, description: string, body: string) => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;

// ---- every real skill is valid ----
const real = loadSkills(path.resolve(import.meta.dirname, "../skills"));
check(`every skill in skills/ is valid (${real.length}: ${real.map((s) => s.name).join(", ") || "none yet"})`, true);
check(`real skills are at most ${MAX_SKILL_WORDS} words`, real.every((s) => s.words <= MAX_SKILL_WORDS), real.map((s) => `${s.name}: ${s.words}`).join(", "));

// Every name a skill puts in backticks must be a tool the agent has or a field of presentTrips, budgetGap,
// searchActivities or searchHotels, so a rename breaks this test rather than the agent's instructions.
const known = new Set<string>([
  "recordRequest",
  ...TRIP_TOOLS,
  ...Object.keys(presentTripsInput.shape),
  ...Object.keys(presentTripsInput.shape.trips.element.shape),
  ...Object.keys(relaxedPreferenceInput.shape),
  ...Object.keys(dayPlanDayInput.shape),
  ...GAP_FIELDS,
  ...ACTIVITY_FIELDS,
  ...HOTEL_FIELDS,
]);
for (const skill of real) {
  const named = [...skill.instructions.matchAll(/`([A-Za-z][A-Za-z0-9]*)`/g)].map((m) => m[1]);
  const unknown = named.filter((n) => !known.has(n));
  check(`${skill.name} names only real tools and fields (${[...new Set(named)].join(", ")})`, unknown.length === 0, `unknown: ${unknown.join(", ")}`);
}
const overBudget = real.find((s) => s.name === "over-budget-revision");
check(
  "over-budget-revision starts with budgetGap, relaxes one preference at a time and stops after two rounds",
  Boolean(overBudget) && /Call `budgetGap`/.test(overBudget!.instructions) && /Never relax two preferences at once/.test(overBudget!.instructions) &&
    /After two rounds, stop/.test(overBudget!.instructions),
);
const activities = real.find((s) => s.name === "activity-planning");
check(
  "activity-planning paces 2 to 3 a day, groups by area, plans for rain, leaves meals free and never prices a place",
  Boolean(activities) &&
    /2 to 3 places on a full day, never more/.test(activities!.instructions) &&
    /`area` letter/.test(activities!.instructions) &&
    /set `rainyDayId` to an indoor place/.test(activities!.instructions) &&
    /lunch/.test(activities!.instructions) &&
    /Never state or estimate what a place costs/.test(activities!.instructions),
);
const hotels = real.find((s) => s.name === "hotel-choice");
check(
  "hotel-choice weighs rating by review count, never claims an unchecked location, and leaves totals to the server",
  Boolean(hotels) &&
    /4\.0 or higher with 100 or more `reviews`/.test(hotels!.instructions) &&
    /Live hotels have neither/.test(hotels!.instructions) &&
    /never call a 4\.5 rating "4\.5 stars"/.test(hotels!.instructions) &&
    /Never\s+compare totals yourself/.test(hotels!.instructions) &&
    /Never put a price in it/.test(hotels!.instructions),
);
check(
  "over-budget-revision hands a choice between fitting hotels to hotel-choice",
  Boolean(overBudget) && /the hotel the hotel-choice skill would choose/.test(overBudget!.instructions),
);

// ---- parsing ----
const ok = parseSkill(skillText("hotel-choice", '"Use when choosing between hotels."', "Prefer a rating of 4 or more.\n\nExample: ..."), "hotel-choice");
same("name, description and instructions are read; quotes are removed", [ok.name, ok.description, ok.instructions.split("\n")[0], ok.words], [
  "hotel-choice",
  "Use when choosing between hotels.",
  "Prefer a rating of 4 or more.",
  9,
]);
check("Windows line endings are read too", parseSkill(skillText("a", "Use when testing.", "Do it.").replace(/\n/g, "\r\n"), "a").name === "a");
const problems: [string, string, string, RegExp][] = [
  ["no frontmatter", "Just text.", "x", /must start with a frontmatter block/],
  ["no name", "---\ndescription: Use it.\n---\nDo it.", "x", /missing name/],
  ["a name unlike its folder", skillText("hotel-choice", "Use it.", "Do it."), "hotels", /must match its folder "hotels"/],
  ["a name with capitals", skillText("Hotel", "Use it.", "Do it."), "Hotel", /lowercase words joined by dashes/],
  ["no description", "---\nname: x\n---\nDo it.", "x", /missing description/],
  ["no instructions", skillText("x", "Use it.", ""), "x", /no instructions/],
  ["too long", skillText("x", "Use it.", "word ".repeat(MAX_SKILL_WORDS + 1)), "x", /601 words of instructions; the limit is 600/],
  ["a price in the instructions", skillText("x", "Use it.", "Never spend more than $200 a night."), "x", /contains a price \("\$2/],
  ["a price in the description", skillText("x", "Use it for 50 dollars.", "Do it."), "x", /contains a price/],
  ["an unreadable frontmatter line", "---\nname: x\njust words\n---\nDo it.", "x", /can't read the frontmatter line "just words"/],
];
for (const [label, text, folder, pattern] of problems) {
  const message = errorOf(() => parseSkill(text, folder));
  check(`rejects ${label}, naming the file`, pattern.test(message) && message.startsWith(`skills/${folder}/SKILL.md:`), message);
}

async function main() {
  // ---- a skills folder ----
  const dir = await mkdtemp(path.join(tmpdir(), "smarttrip-skills-"));
  const write = async (name: string, description: string, body: string) => {
    await mkdir(path.join(dir, name), { recursive: true });
    await writeFile(path.join(dir, name, "SKILL.md"), skillText(name, description, body));
  };
  await write("over-budget-revision", "Use when no trip fits the budget.", "Call budgetGap first.");
  await write("hotel-choice", "Use when choosing between hotels.", "Prefer rated hotels.");
  await write("activity-planning", "Use when the user wants sights.", "Two or three places a day.");
  await write("packing-list", "Use when asked what to pack.", "List layers.");
  await mkdir(path.join(dir, "empty-folder"));
  same("skills are listed by name; a folder without SKILL.md is skipped", loadSkills(dir).map((s) => s.name), [
    "activity-planning",
    "hotel-choice",
    "over-budget-revision",
    "packing-list",
  ]);
  same("a missing folder means no skills", loadSkills(path.join(dir, "nope")), []);

  // ---- the loadSkill tool ----
  process.env.SMARTTRIP_SKILLS_DIR = dir;
  type Result = { isError?: boolean; content: { text: string }[] };
  let handler: ((args: { name: string }) => Promise<Result>) | null = null;
  const ctx = newRunContext();
  registerLoadSkill({ registerTool: (_n: string, _d: unknown, h: typeof handler) => (handler = h) } as never, ctx);
  const load = async (name: string) => {
    const r = await handler!({ name });
    return { error: r.isError === true, text: r.content[0].text };
  };
  same("a skill loads with its instructions", await load("over-budget-revision"), { error: false, text: "Skill: over-budget-revision\n\nCall budgetGap first." });
  same("loading it again doesn't repeat the text or count again", await load("over-budget-revision"), {
    error: false,
    text: 'Skill "over-budget-revision" is already loaded above in this conversation; follow it.',
  });
  same("names are matched without case", (await load("Hotel-Choice")).text.split("\n")[0], "Skill: hotel-choice");
  const unknown = await load("budget-tips");
  check("an unknown skill is an error listing the skills", unknown.error && /Unknown skill "budget-tips"\. The skills are: activity-planning, hotel-choice/.test(unknown.text), unknown.text);
  await load("activity-planning");
  const fourth = await load("packing-list");
  check(
    "a fourth skill in one run is refused, naming the three loaded",
    fourth.error && /At most 3 skills per search, and over-budget-revision, hotel-choice, activity-planning are loaded/.test(fourth.text),
    fourth.text,
  );
  same("the run records which skills it loaded", ctx.skillsLoaded, ["over-budget-revision", "hotel-choice", "activity-planning"]);

  process.env.SMARTTRIP_SKILLS_DIR = path.join(dir, "nope");
  check("with no skills installed the error says so", /No skills are installed/.test((await load("hotel-choice")).text));
  delete process.env.SMARTTRIP_SKILLS_DIR;

  console.log(failures ? `\n${failures} check(s) failed` : "\nAll skills checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
