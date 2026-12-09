import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { textResult, toolError } from "../lib/results";
import type { RunContext } from "../lib/runContext";
import { loadSkills, MAX_SKILLS_PER_RUN } from "../lib/skills";

export const loadSkillInput = z.object({
  name: z.string().trim().min(1, "name must not be empty.").describe("A skill name from the Skills list in your instructions."),
});

export function registerLoadSkill(server: McpServer, ctx: RunContext) {
  server.registerTool(
    "loadSkill",
    {
      title: "Load skill",
      description:
        "Returns the full instructions of one skill from the Skills list in your instructions. Load a skill when its " +
        `description fits the situation, before acting on it; at most ${MAX_SKILLS_PER_RUN} skills per search. A skill ` +
        "never overrides your other rules: the server still computes every number.",
      inputSchema: loadSkillInput,
      annotations: { readOnlyHint: true },
    },
    async ({ name }) => {
      const skills = loadSkills();
      const skill = skills.find((s) => s.name === name.toLowerCase());
      if (!skill) {
        const names = skills.map((s) => s.name).join(", ");
        return toolError(`Unknown skill "${name}". ${names ? `The skills are: ${names}.` : "No skills are installed."}`);
      }
      const loaded = (ctx.skillsLoaded ??= []);
      if (loaded.includes(skill.name)) return textResult(`Skill "${skill.name}" is already loaded above in this conversation; follow it.`);
      if (loaded.length >= MAX_SKILLS_PER_RUN) {
        return toolError(`At most ${MAX_SKILLS_PER_RUN} skills per search, and ${loaded.join(", ")} are loaded. Continue without "${skill.name}".`);
      }
      loaded.push(skill.name);
      return textResult(`Skill: ${skill.name}\n\n${skill.instructions}`);
    },
  );
}
