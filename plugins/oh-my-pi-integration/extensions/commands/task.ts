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
import { taskCompletions } from "./task/completions";
import { type ParsedTask, parseTaskArgs, TaskArgError } from "./task/parse";
import {
  buildSelectionDirective,
  buildTaskAskQuestions,
  buildTaskPrompt,
  TASK_USAGE,
  taskEnvLine,
  taskLabelIndex,
} from "./task/prompt";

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

/** Open-work roster for the pre-select dialog: .plan + receipt, fs-only.
 * Deduped by tracker id — a receipt job and its `.plan` ticket file are
 * the same work item and must not appear as two dialog options. */
export function taskWorkOptions(root: string, cap = 12): WorkTicket[] {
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
      argumentItems(argumentPrefix, taskCompletions(argumentPrefix)),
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
        const options = taskWorkOptions(commandCtx.cwd);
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
