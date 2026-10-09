/**
 * `/find-work` handler: parse, fetch, then hand off to the present pipeline.
 * `registerFindWork` wiring (completion + TUI hints) lives here; the
 * completion vocabulary and combination-state model live in
 * `./completions` + `./flags`; the ask-dialog flow, filter/cap/relax
 * helpers, and per-mode renderer live in `./handler-present`.
 */

import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { argumentItems } from "../completions";
import { findWorkCompletionHints, findWorkCompletions } from "./completions";
import { fetchTickets } from "./fetch";
import { type AskCapableContext, presentFindWork } from "./handler-present";
import { parseFindWorkArgs } from "./parse-args";
import { detectWorkSources, findWorkUsage, hasFetchableSource } from "./sources";

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

/** Parse, detect sources, fetch best-effort, then present. */
async function runFindWork(
  pi: ExtensionAPI,
  ctx: AskCapableContext,
  argv: string[],
): Promise<void> {
  const { args: parsed, error } = parseFindWorkArgs(argv);
  if (error) {
    ctx.ui.notify(error, "error");
    return;
  }
  const root = ctx.cwd;
  const sources = detectWorkSources(root);
  if (argv.length === 0 && !hasFetchableSource(sources)) {
    ctx.ui.notify(findWorkUsage(sources), "info");
    return;
  }
  // Search mode never runs the full repo check — the tool cluster is the
  // slow lane (shared wall budget), so `-s` implies fast; `--fast` forces it.
  const fast = parsed.fast || parsed.search !== undefined;
  if (
    fast &&
    (sources.lint || sources.typecheck || sources.tests || sources.knip || sources.jscpd)
  ) {
    ctx.ui.notify(
      "fast mode: skipping live tool findings (lint/typecheck/tests/knip/jscpd)",
      "info",
    );
  }
  const { tickets, warnings } = await fetchTickets(pi, root, sources, { fast });
  for (const warning of warnings) ctx.ui.notify(warning, "warning");
  await presentFindWork(pi, ctx, root, parsed, tickets);
}

/** Register `/find-work` on the plugin factory's `pi`. */
export function registerFindWork(pi: ExtensionAPI): void {
  pi.registerCommand("find-work", {
    description:
      "Find actionable tickets across trackers: " +
      "/find-work [list|table|ask|orchestrate] [order|letters|priorities|types] [batches] [bugs|features|epics|tasks] " +
      "[-s <search>] [-m|-d <directive>] [--fast] [--max N] [--page N] [--source KEY] [--priority P0-P6] [--json] [directive...]",
    getArgumentCompletions: (argumentPrefix: string) =>
      argumentItems(argumentPrefix, findWorkCompletions(argumentPrefix), findWorkCompletionHints()),
    handler: async (args, ctx) => {
      await runFindWork(pi, ctx as AskCapableContext, args.trim().split(/\s+/).filter(Boolean));
    },
  });
}
