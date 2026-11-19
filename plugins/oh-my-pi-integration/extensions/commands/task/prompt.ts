/**
 * `/task` prompt building and ask-dialog question construction: the usage
 * text, the guidance-section renderer (flags → generic recommendations,
 * user directive last), and the work-item pre-select dialog fed from the
 * same fs-only roster sources `/find-work` reads.
 */

import type { ExtensionAskDialogQuestion } from "@oh-my-pi/pi-coding-agent";
import type { WorkTicket } from "../find-work/types";
import { isGateCsv, type ParsedTask, taskSlug } from "./parse";

export { taskCompletionHints } from "./completions";
export { isGateCsv, taskSlug } from "./parse";

export const TASK_USAGE = `usage: /task <task text...> [flags]
  -m, -d, --message, --directive <text>   explicit task text (conflicts positional)
  -j, --jobs <n>=0            finalization jobs; 0 = do not finalize
  -a, --agents <n>          subagent budget: 0 none, -1 unbounded, N cap
  --good, --fast <n>        explicit good/fast subagent split (conflicts -a 0)
  -g, --gates <all|none|csv|prose>  gates to ignore (csv = skip list, prose = verbatim directive; default: related + no new lint/format debt)
  --strict                  run the full gate suite (conflicts -g)
  --shallow | --deep        research depth
  -s, --skills <min|max|reasonable>  docs/skills reading mode (default: none)
  -w, --worktree[=name]     open a new worktree first; bare form derives a slug
  --base <ref>, --tickets <csv>   worktree creation extras (imply -w)
  --follow/--careful/--docs <text>   appended directive lines (repeatable)`;

export interface TaskEnvInfo {
  root: string;
  worktreeCli: boolean;
  worktreeDir: string | null;
  inWorktree: boolean;
  giwtAvailable: boolean;
}

/** One "Detected environment:" line, finalize-prompt style. */
export function taskEnvLine(env: TaskEnvInfo): string {
  return (
    `Detected environment: repo root ${env.root}; worktree CLI ${env.worktreeCli ? "present" : "absent"};` +
    ` worktree dir ${env.worktreeDir ?? "none"}; invoked inside worktree ${env.inWorktree ? "yes" : "no"};` +
    ` giwt available ${env.giwtAvailable ? "yes" : "no"}.`
  );
}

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
    `- Worktree: open a new worktree first (e.g. \`giwt new ${name}${base}\` or /giwt-wt).`,
  ];
  if (flags.tickets.length > 0) {
    lines.push(`  Attach tickets: ${flags.tickets.join(", ")} (giwt new --tickets).`);
  }
  return lines;
}

/** Build the turn prompt: generic guidance, user directive last. */
export function buildTaskPrompt(flags: ParsedTask, directive: string, envLine?: string): string {
  const text = directive.trim();
  const lines = ["# Task"];
  if (envLine !== undefined && envLine.length > 0) lines.push("", envLine);
  lines.push("", "## Implementation");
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

/** Ask-dialog option label for one work item (`id — title`). */
export function taskOptionLabel(ticket: WorkTicket): string {
  return `${ticket.id} — ${ticket.title}`;
}

/** Turn selected labels back into their tickets (buildLabelIndex pattern). */
export function taskLabelIndex(options: WorkTicket[]): Map<string, WorkTicket> {
  const index = new Map<string, WorkTicket>();
  for (const ticket of options) index.set(taskOptionLabel(ticket), ticket);
  return index;
}

/** One multi-select question over the capped open-work roster. */
export function buildTaskAskQuestions(options: WorkTicket[]): ExtensionAskDialogQuestion[] {
  return [
    {
      id: "work",
      header: "work",
      question: "Which work items should this task take on?",
      multi: true,
      options: options.map((ticket) => ({
        label: taskOptionLabel(ticket),
        description: `${ticket.kind}, ${ticket.priority} (${ticket.source})`,
      })),
    },
  ];
}

/** Directive body for a dialog selection (mirrors buildSelectedPrompt). */
export function buildSelectionDirective(selected: WorkTicket[]): string {
  return [
    "Take on the selected work items:",
    ...selected.map((t) => `- [${t.kind}] ${t.id} — ${t.title} (${t.source})`),
  ].join("\n");
}
