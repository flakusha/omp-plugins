/**
 * `/find-work` — discover actionable work items across repo tooling and
 * external trackers, presented as a flat list, a table, or an interactive
 * ask dialog grouped by domain.
 *
 * Grammar:
 *   /find-work [mode] [scheme] [grouping] [kind-filters] [directive...]
 *   mode:    list (default) | table | ask          (mode keyword only counts
 *            as the first token — later occurrences become directive text)
 *   scheme:  order (1,2,3, default) | letters (A,B,C) |
 *            priorities (P0..P6) | types (B1,F1,E1,T1)
 *   grouping: batches (section per domain; ask mode always groups by domain)
 *   filters: bugs | features | epics | tasks
 *   flags:   -s/--search <terms...> (implies --fast) | -m/-d/--directive
 *            <text...> | --fast | --max N | --page N | --source KEY
 *            (repeatable) | --priority P0-P6 (repeatable) | --json
 *   directive: remaining free text — list/table: substring filter over
 *            id+title; ask: directive carried into the follow-up turn.
 *            Flags stay parser-accepted mid-directive; --json suppresses
 *            the ask dialog and emits the roster as JSON instead.
 *
 * Hyphenated sugar is accepted anywhere in the option region:
 * `list-order`, `list-letters`, `list-priorities`, `list-types`,
 * `list-batches`, `list-bugs`, `list-features`, `list-epics`, `list-tasks`
 * (each also implies mode=list when no explicit mode was given).
 * `.plan/` tickets and epics read labels from YAML frontmatter `labels:`,
 * a `**Labels:**` header, or a `**Tags:**` header (alias) — same kind /
 * priority / domain classification as gh labels (see util/plan-frontmatter).
 *
 * Handler discipline (same as the other commands): read-only answers go to
 * `ctx.ui.notify` (no agent turn spent); doing-things go through
 * `pi.sendUserMessage`. Local subprocesses go through `pi.exec`, best-effort
 * with a user-visible warning per failed source — commands never break the
 * loop. jira/glab/worktree-tracker CLIs are detected but NOT exec'd from the
 * handler (output shape varies across CLI versions); they are surfaced in the
 * agent-fallback prompt instead, where the turn can probe each safely.
 *
 * Implementation lives in ./find-work/* — this entry is the public
 * re-export surface (tests and the extension registry import from here)
 * plus nothing else; `registerFindWork` wires the command.
 */

// Pure classification.
export { classifyKind, classifyPriority, domainOf, kindFromReceiptId } from "./find-work/classify";
// Tab completions + command registration.
export { FIND_WORK_SUGAR, findWorkCompletionHints } from "./find-work/completions";
export type { DoctorCheck } from "./find-work/doctor";
// giwt doctor bridge + tool-cluster orchestration.
export { mapDoctorReport, parseDoctorReport } from "./find-work/doctor";
// Fetch orchestration across all sources.
export { fetchTickets } from "./find-work/fetch";
export { registerFindWork } from "./find-work/handler";
// Keyword tables, named regexes, tunables.
// Search/flag vocabulary.
export {
  DIRECTIVE_FLAG_RE,
  FAST_FLAG_RE,
  GROUP_KEYWORDS,
  KIND_KEYWORDS,
  MAX_TICKETS,
  MODE_KEYWORDS,
  SCHEME_KEYWORDS,
  SEARCH_FLAG_RE,
  STATUS_DONE_RE,
} from "./find-work/keywords";
// Knip + jscpd cluster.
export { parseJscpdReport, parseKnipIssues } from "./find-work/knip-jscpd";
// Lint cluster (eslint / biome / oxlint).
export { parseBiomeOutput, parseEslintJson, parseOxlintJson } from "./find-work/lint";
// Merge-queue scan (pure parsers + live git fetch).
export {
  parseBranchLines,
  parseMergeBase,
  parseRevCounts,
  parseStatusShort,
  parseWorktreePorcelain,
} from "./find-work/merge-parse";
export { fetchMergeTickets } from "./find-work/merge-queue";
// Argument parsing.
export { parseFindWorkArgs } from "./find-work/parse-args";
// Patch-review roster source (dirty tree → perf/bughunt review item).
export {
  buildPatchTicket,
  fetchPatchReviewTickets,
  parsePatchCounts,
  parseShortstat,
} from "./find-work/patch-review";
// Backlog tier placement → priority map (loop-lore P0–P6+ ladder).
export { buildTierPriorityMap } from "./find-work/priority-tiers";
// Directive filtering + turn prompts.
export {
  buildChatPrompt,
  buildFindWorkAgentPrompt,
  buildOrchestratePrompt,
  buildSelectedPrompt,
  filterTickets,
} from "./find-work/prompts";
// Labeling, grouping, rendering.
export {
  buildAskQuestions,
  buildLabelIndex,
  groupBatches,
  labelTickets,
  letterLabel,
  renderList,
  renderTable,
} from "./find-work/render";
// Roster ticket sources (receipt / .plan / gh / git-issue / giwt).
export {
  giwtLedgerTickets,
  giwtRunTickets,
  parseGhIssues,
  parseGitIssueList,
  planTickets,
  receiptTickets,
} from "./find-work/roster";
// `-s` tiered search extension (direct / fuzzy / connections).
export { searchTickets } from "./find-work/search";
// Source detection + usage summaries.
export {
  detectLintTool,
  detectWorkSources,
  findWorkUsage,
  hasGitRepo,
  hasJscpd,
  hasKnip,
  hasTestScript,
  hasTodoSource,
} from "./find-work/sources";
// TODO/FIXME comment scan.
export { todoCommentText, todoTickets } from "./find-work/todo-scan";
export { fetchToolTickets } from "./find-work/tool-cluster";
// Typecheck + tests cluster.
export { parseTestOutput, parseTscOutput } from "./find-work/typecheck-tests";
// Core types (tickets, args, sources, fetch results).
export type { FindWorkArgs, LabeledTicket, WorkSources, WorkTicket } from "./find-work/types";
