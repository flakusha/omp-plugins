/**
 * `/task` — build and dispatch an implementation task prompt. Flags shape
 * generic implementation/finalization recommendations (worktree, research
 * depth, skills/docs reading, subagent budget, gates posture); the user's
 * task text lands verbatim as the final authoritative section. Same
 * kill-switch as the rest of the plugin (`PI_INTEGRATION_DISABLE=1`).
 */

import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { isGateCsv, type ParsedTask, parseTaskArgs, TaskArgError, taskSlug } from "./task/parse";

export type { ParsedTask, SkillsMode, TaskDepth } from "./task/parse";
export { isGateCsv, parseTaskArgs, TaskArgError, taskSlug } from "./task/parse";

export const TASK_USAGE = `usage: /task <task text...> [flags]
  -m, -d, --message, --directive <t>   explicit task text (conflicts positional)
  -j, --jobs <n>            finalization jobs; 0 = do not finalize
  -a, --agents <n>          subagent budget: 0 none, -1 unbounded, N cap
  --good, --fast <n>        explicit good/fast subagent split (conflicts -a 0)
  -g, --gates <all|csv|prose>  gates to ignore (default: related + no new lint/format debt)
  --strict                  run the full gate suite (conflicts -g)
  --shallow | --deep        research depth
  -s, --skills <min|max|reasonable>  docs/skills reading mode (default: none)
  -w, --worktree[=name]     open a new worktree first; bare form derives a slug
  --base <ref>, --tickets <csv>   worktree creation extras (imply -w)
  --follow/--careful/--docs <t>   appended directive lines (repeatable)`;

function agentLines(flags: ParsedTask): string[] {
  const lines: string[] = [];
  if (flags.agents === 0) {
    lines.push("- Subagents: do not use any subagents.");
  } else if (flags.agents === -1) {
    lines.push(
      "- Subagents: use as many as possible until the rate limit or an error stops you;" +
        " split them good (complex) vs fast (mechanical).",
    );
  } else if (flags.agents !== undefined) {
    lines.push(
      `- Subagents: prefer up to ${flags.agents}; split them good (complex) vs` +
        " fast (mechanical) by subtask complexity.",
    );
  }
  if (flags.good !== undefined || flags.fast !== undefined) {
    lines.push(
      `- Subagent split: ${flags.good ?? 0} good (complex), ${flags.fast ?? 0} fast (mechanical).`,
    );
  }
  return lines;
}

function gateLine(flags: ParsedTask): string {
  if (flags.strict) {
    return "- Gates: run the full gate suite on finalization, including unrelated gates.";
  }
  const gates = flags.gates;
  if (gates === undefined) {
    return (
      "- Gates: on finalization run the gates related to the areas this task touches;" +
      " leave no new lint/format warnings or other tech debt behind."
    );
  }
  if (gates === "all") {
    return "- Gates: ignore all gates - urgent merge, minimal testing (finalize --force).";
  }
  if (gates === "none") return "- Gates: do not skip any gates on finalization.";
  if (isGateCsv(gates)) {
    return `- Gates: skip these gates on finalization (finalize --skip-gates ${gates}).`;
  }
  return `- Gates: ${gates}`;
}

function skillsLine(mode: ParsedTask["skills"]): string {
  if (mode === "min") {
    return "- Skills/docs: avoid advertised/suggested skills; consult project docs only when strictly needed.";
  }
  if (mode === "max") {
    return "- Skills/docs: read the relevant project docs and advertised skills before implementing.";
  }
  if (mode === "reasonable") {
    return "- Skills/docs: read only project docs directly relevant to this task; skip tangential skills.";
  }
  return (
    "- Skills/docs: do not read additional skills, project docs, or harness docs" +
    " beyond what this task strictly requires."
  );
}

function depthLine(depth: ParsedTask["depth"]): string | undefined {
  if (depth === "shallow") return "- Research: jump straight in - minimal repository research.";
  if (depth === "deep") {
    return "- Research: study repository state first (docs, recent history, related modules) before editing.";
  }
  return undefined;
}

function worktreeLines(flags: ParsedTask): string[] {
  if (flags.worktree === undefined && flags.base === undefined && flags.tickets.length === 0) {
    return [];
  }
  const name =
    typeof flags.worktree === "string"
      ? flags.worktree
      : taskSlug(flags.directive) || "task-worktree";
  const base = flags.base !== undefined ? ` ${flags.base}` : "";
  const lines = [
    `- Worktree: open a new worktree first (e.g. \`giwt new ${name}${base}\` or /wt).`,
  ];
  if (flags.tickets.length > 0) {
    lines.push(`  Attach tickets: ${flags.tickets.join(", ")} (giwt new --tickets).`);
  }
  return lines;
}

/** Build the turn prompt: generic guidance, user directive last. */
export function buildTaskPrompt(flags: ParsedTask, directive: string): string {
  const text = directive.trim();
  const lines = ["# Task", "", text, "", "## Implementation"];
  lines.push(...worktreeLines(flags));
  const depth = depthLine(flags.depth);
  if (depth !== undefined) lines.push(depth);
  lines.push(skillsLine(flags.skills));
  lines.push(...agentLines(flags));
  lines.push(gateLine(flags));
  for (const f of flags.follow) lines.push(`- Follow patterns: ${f}`);
  for (const c of flags.careful) lines.push(`- Be careful about: ${c}`);
  for (const d of flags.docs) lines.push(`- Check repo docs: ${d}`);
  lines.push("", "## Finalization");
  if (flags.jobs === 0) {
    lines.push("- Do not finalize changes; leave them committed on the worktree branch.");
  } else if (flags.jobs === undefined) {
    lines.push(
      "- When done: prefer `giwt finalize <branch>` from the repo root (gates per the guidance above).",
    );
  } else {
    lines.push(
      `- When done: prefer \`giwt finalize <branch> --jobs ${flags.jobs}\` from the repo root.`,
    );
  }
  lines.push("", "## Directive (user - authoritative)", text);
  return lines.join("\n");
}

/** Register `/task` on the plugin factory's `pi`. */
export function registerTask(pi: ExtensionAPI): void {
  pi.registerCommand("task", {
    description:
      "Dispatch an implementation task: flags shape guidance (worktree, agents, gates, research), task text is authoritative",
    handler: async (args, ctx) => {
      const argv = args.trim().split(/\s+/).filter(Boolean);
      let flags: ParsedTask;
      try {
        flags = parseTaskArgs(argv);
      } catch (e) {
        if (e instanceof TaskArgError) {
          ctx.ui.notify(`/task: ${e.message}\n${TASK_USAGE}`, "error");
          return;
        }
        throw e;
      }
      if (flags.directive.trim().length === 0) {
        ctx.ui.notify(
          `/task: missing task text (positional or -m/--message)\n${TASK_USAGE}`,
          "error",
        );
        return;
      }
      await pi.sendUserMessage(buildTaskPrompt(flags, flags.directive));
    },
  });
}
