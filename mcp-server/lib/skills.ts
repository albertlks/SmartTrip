import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { projectRoot } from "./projectRoot";
import { PRICE_IN_TEXT } from "./results";

// Skills are instructions the agent loads only when they apply: skills/<name>/SKILL.md, a short frontmatter (name and
// a one-line description) and the instructions. The system prompt lists only names and descriptions; loadSkill
// returns the instructions. Skills are data, not code: they can't change the server's rules, and they may not contain
// prices, so they can't tell the model to compute or invent one.

export const MAX_SKILL_WORDS = 600;
export const MAX_DESCRIPTION_LENGTH = 300;
/** Each loaded skill is re-sent with every later step, so a run may load only a few. */
export const MAX_SKILLS_PER_RUN = 3;
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export type Skill = { name: string; description: string; instructions: string; words: number };

/** skills/ in the project, or SMARTTRIP_SKILLS_DIR (tests). */
export function skillsDir(): string {
  return process.env.SMARTTRIP_SKILLS_DIR || path.join(projectRoot(), "skills");
}

const unquote = (value: string) => value.replace(/^(["'])(.*)\1$/, "$2");

/** Parses one SKILL.md; throws an Error naming the file and the problem. */
export function parseSkill(text: string, folder: string): Skill {
  const where = `skills/${folder}/SKILL.md`;
  const fail = (problem: string): never => {
    throw new Error(`${where}: ${problem}`);
  };
  const normalized = text.replace(/\r\n/g, "\n");
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(normalized);
  if (!match) return fail('must start with a frontmatter block between "---" lines.');
  const fields = new Map<string, string>();
  for (const line of match[1].split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const field = /^([a-zA-Z]+):\s*(.*)$/.exec(line);
    if (!field) return fail(`can't read the frontmatter line "${line}" (expected "key: value").`);
    fields.set(field[1], unquote(field[2].trim()));
  }
  const name = fields.get("name") ?? "";
  const description = fields.get("description") ?? "";
  if (!name) fail("is missing name in its frontmatter.");
  if (!NAME.test(name)) fail(`name "${name}" must be lowercase words joined by dashes, like "hotel-choice".`);
  if (name !== folder) fail(`name "${name}" must match its folder "${folder}".`);
  if (!description) fail("is missing description in its frontmatter.");
  if (description.length > MAX_DESCRIPTION_LENGTH) fail(`description is ${description.length} characters; keep it under ${MAX_DESCRIPTION_LENGTH}.`);
  const instructions = match[2].trim();
  const words = instructions.split(/\s+/).filter(Boolean).length;
  if (words === 0) fail("has no instructions after the frontmatter.");
  if (words > MAX_SKILL_WORDS) fail(`has ${words} words of instructions; the limit is ${MAX_SKILL_WORDS}.`);
  const price = PRICE_IN_TEXT.exec(`${description}\n${instructions}`);
  if (price) fail(`contains a price ("${price[0]}..."); skills must not state prices, the server computes every number.`);
  return { name, description, instructions, words };
}

/** Every skill in the folder, sorted by name; none when the folder doesn't exist. Throws on an invalid skill. */
// The folder is computed (SMARTTRIP_SKILLS_DIR), which would make the build trace the whole project; skills/ ships
// through outputFileTracingIncludes in next.config.ts instead, so these calls are left out of tracing (Issue 062).
export function loadSkills(dir = skillsDir()): Skill[] {
  if (!existsSync(/*turbopackIgnore: true*/ dir)) return [];
  return readdirSync(/*turbopackIgnore: true*/ dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(/*turbopackIgnore: true*/ path.join(dir, entry.name, "SKILL.md")))
    .map((entry) => parseSkill(readFileSync(/*turbopackIgnore: true*/ path.join(dir, entry.name, "SKILL.md"), "utf8"), entry.name))
    .sort((a, b) => a.name.localeCompare(b.name));
}
