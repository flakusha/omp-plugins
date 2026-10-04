/**
 * `/task` — build and dispatch an implementation task prompt. Flags shape
 * generic implementation/finalization recommendations (worktree, research
 * depth, skills/docs reading, subagent budget, gates posture); the user's
 * task text lands verbatim as the final authoritative section.
 *
 * Pre-select/info, `/find-work` style: with no task text the command shows
 * an askDialog over the open work roster (`.plan` tickets + receipt jobs,
 * fs-only reads) and a detected-environment line rides in the prompt;
 * without a dialog-capable UI it falls back to the usage error. Same
 * kill-switch as the rest of the plugin (`PI_INTEGRATION_DISABLE=1`).
 */

import type {
  ExtensionAPI,
  ExtensionAskDialogQuestion,
  ExtensionAskDialogResult,
  ExtensionCommandContext,
} from "@oh-my-pi/pi-coding-agent";
import { argumentItems } from "./completions";
import { detectFinalizeEnv } from "./finalize";
import { ASK_DIALOG_TIMEOUT_MS } from "./find-work/keywords";
import { planTickets, receiptTickets } from "./find-work/roster-receipt-plan";
import type { WorkTicket } from "./find-work/types";
import { taskCompletionHints, taskCompletions } from "./task/completions";
import { type ParsedTask, parseTaskArgs, TaskArgError } from "./task/parse";
import {
  buildSelectionDirective,
  buildTaskAskQuestions,
  buildTaskPrompt,
  TASK_USAGE,
  taskEnvLine,
  taskLabelIndex,
} from "./task/prompt";

export { taskCompletionHints } from "./task/completions";
export type { ParsedTask, SkillsMode, TaskDepth } from "./task/parse";
export { isGateCsv, parseTaskArgs, TaskArgError, taskSlug } from "./task/parse";
export {
  buildSelectionDirective,
  buildTaskAskQuestions,
  buildTaskPrompt,
  TASK_USAGE,
  taskEnvLine,
} from "./task/prompt";

/** Ask-dialog-capable command context (optional on older omp builds). */
export interface AskCapableContext extends ExtensionCommandContext {
  ui: ExtensionCommandContext["ui"] & {
    askDialog?: (
      questions: ExtensionAskDialogQuestion[],
      dialogOptions?: { timeout?: number },
    ) => Promise<ExtensionAskDialogResult | undefined>;
  };
}

/** Timeout for the giwt roster subprocess call (mirrors bookkeep/ticket). */
const GIWT_EXEC_TIMEOUT_MS = 30_000;

/**
 * Roster via `giwt task --roster` (JSON array `[{id, title, source}]` to stdout).
 * Fail-open: returns null on any failure (exec throw, non-zero exit, empty
 * stdout, JSON parse error) and the caller falls back to local fs readers.
 */
/** Non-zero exit or blank stdout yields null so the caller falls back to local readers. */
function rosterStdout(res: { exitCode?: unknown; stdout?: unknown }): string | null {
  const exitCode = "exitCode" in res && typeof res.exitCode === "number" ? res.exitCode : 0;
  if (exitCode !== 0) return null;
  const stdout = typeof res.stdout === "string" ? res.stdout.trim() : "";
  if (!stdout) return null;
  return stdout;
}

/** One roster entry becomes a ticket; malformed entries yield null and are skipped. */
function rosterTicket(entry: unknown): WorkTicket | null {
  if (!entry || typeof entry !== "object") return null;
  if (!("id" in entry) || !("title" in entry)) return null;
  const { id, title } = entry;
  if (typeof id !== "string" || typeof title !== "string") return null;
  const rawSource = "source" in entry ? entry.source : undefined;
  const source = typeof rawSource === "string" && rawSource ? rawSource : "plan";
  return { id, title, source, kind: "task", priority: "P3", domain: source };
}

/** Parse roster stdout into tickets; null on JSON-shape failure, skipping malformed entries. */
function parseRosterPayload(stdout: string): WorkTicket[] | null {
  let entries: unknown;
  try {
    entries = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(entries)) return null;
  const tickets: WorkTicket[] = [];
  for (const entry of entries) {
    const ticket = rosterTicket(entry);
    if (ticket !== null) tickets.push(ticket);
  }
  return tickets;
}

export async function giwtRosterOptions(
  pi: ExtensionAPI,
  _cwd: string | undefined,
): Promise<WorkTicket[] | null> {
  let stdout: string | null;
  try {
    const res = await pi.exec("giwt", ["task", "--roster"], { timeout: GIWT_EXEC_TIMEOUT_MS });
    stdout = rosterStdout(res);
  } catch {
    return null; // giwt unavailable or errored
  }
  if (stdout === null) return null;
  return parseRosterPayload(stdout);
}

/** Open-work roster for the pre-select dialog: giwt first, fs fallback.
 * Deduped by tracker id — a receipt job and its `.plan` ticket file are
 * the same work item and must not appear as two dialog options. */
export async function taskWorkOptions(
  pi: ExtensionAPI | undefined,
  root: string,
  cap = 12,
): Promise<WorkTicket[]> {
  if (pi) {
    try {
      const giwt = await giwtRosterOptions(pi, root);
      if (giwt) return giwt.slice(0, cap);
    } catch {
      // fall through to local readers
    }
  }
  let tickets: WorkTicket[] = [];
  try {
    tickets = [...planTickets(root), ...receiptTickets(root)];
  } catch {
    tickets = [];
  }
  const seen = new Set<string>();
  const deduped: WorkTicket[] = [];
  for (const ticket of tickets) {
    if (seen.has(ticket.id)) continue;
    seen.add(ticket.id);
    deduped.push(ticket);
  }
  return deduped.slice(0, cap);
}

/** Detected-environment line for the prompt; best-effort, never throws. */
export function taskEnvironmentLine(cwd: string | undefined): string | undefined {
  try {
    return taskEnvLine(detectFinalizeEnv(cwd));
  } catch {
    return undefined;
  }
}

/** Dialog pre-select: returns the directive body, or null to abort. */
async function presentPreSelect(
  ctx: AskCapableContext,
  options: WorkTicket[],
): Promise<string | null> {
  const askDialog = ctx.ui.askDialog;
  if (askDialog === undefined) return null;
  const result = await askDialog(buildTaskAskQuestions(options), {
    timeout: ASK_DIALOG_TIMEOUT_MS,
  });
  if (result === undefined) {
    ctx.ui.notify("task: cancelled", "info");
    return null;
  }
  if (result.kind === "chat") {
    // The dialog's free-form escape routes to /find-work's roster flow,
    // not to a task dispatch.
    ctx.ui.notify("task: chat selection is not a task — use /find-work or give task text", "info");
    return null;
  }
  const index = taskLabelIndex(options);
  const selected = result.results
    .flatMap((r) => r.selectedOptions)
    .flatMap((label) => {
      const ticket = index.get(label);
      return ticket ? [ticket] : [];
    });
  if (selected.length === 0) {
    ctx.ui.notify("task: no work items selected", "info");
    return null;
  }
  return buildSelectionDirective(selected);
}

/** Register `/task` on the plugin factory's `pi`. */
export function registerTask(pi: ExtensionAPI): void {
  pi.registerCommand("task", {
    description:
      "Dispatch an implementation task: pre-selects work items find-work style, flags shape guidance, task text is authoritative",
    getArgumentCompletions: (argumentPrefix: string) =>
      argumentItems(argumentPrefix, taskCompletions(argumentPrefix), taskCompletionHints()),
    handler: async (args, ctx) => {
      const commandCtx = ctx as AskCapableContext;
      const argv = args.trim().split(/\s+/).filter(Boolean);
      let flags: ParsedTask;
      try {
        flags = parseTaskArgs(argv);
      } catch (e) {
        if (e instanceof TaskArgError) {
          commandCtx.ui.notify(`/task: ${e.message}\n${TASK_USAGE}`, "error");
          return;
        }
        throw e;
      }
      const envLine = taskEnvironmentLine(commandCtx.cwd);
      let directive = flags.directive;
      if (directive.trim().length === 0) {
        const options = await taskWorkOptions(pi, commandCtx.cwd);
        const dialogable = options.length > 0 && commandCtx.ui.askDialog !== undefined;
        if (!dialogable) {
          commandCtx.ui.notify(
            `/task: missing task text (positional or -m/--message)\n${TASK_USAGE}`,
            "error",
          );
          return;
        }
        const selected = await presentPreSelect(commandCtx, options);
        if (selected === null) return; // the dialog flow already reported why
        directive = selected;
      }
      await pi.sendUserMessage(buildTaskPrompt(flags, directive, envLine));
    },
  });
}
