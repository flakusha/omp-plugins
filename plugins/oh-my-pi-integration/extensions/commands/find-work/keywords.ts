/**
 * `/find-work` keyword tables, named regexes (named-tested-regexes rule:
 * anchored, tested), and tunable constants.
 */

import type { LabelScheme, TicketKind } from "./types";

// ---------------------------------------------------------------------------
// Named keyword tables + regexes (named-tested-regexes rule: anchored, tested)
// ---------------------------------------------------------------------------

export const MODE_KEYWORDS = ["list", "table", "ask", "orchestrate"] as const;
export const SCHEME_KEYWORDS: Record<string, LabelScheme> = {
  order: "order",
  letters: "letters",
  alpha: "letters",
  priorities: "priorities",
  priority: "priorities",
  prio: "priorities",
  types: "types",
  type: "types",
};
export const GROUP_KEYWORDS = ["batches", "batch", "grouped", "group"] as const;
export const KIND_KEYWORDS: Record<string, TicketKind> = {
  bugs: "bug",
  bug: "bug",
  features: "feature",
  feature: "feature",
  feat: "feature",
  epics: "epic",
  epic: "epic",
  tasks: "task",
  task: "task",
};
export const LIST_SUGAR_RE = /^list-(.+)$/;

/**
 * Canonical `list-<suffix>` sugar set: single source of truth for the parser,
 * tab completion, and the unknown-sugar error message. The parser used to
 * recurse via `applyKeyword` and accepted many extra shapes (`list-bug`,
 * `list-task`, `list-priority`, …) silently — tab completion and the error
 * message only advertised these nine. Narrow to that contract: parser,
 * completion, and error text stay in sync.
 */
export const LIST_SUGAR_SUFFIXES = [
  "order",
  "letters",
  "priorities",
  "types",
  "batches",
  "bugs",
  "features",
  "epics",
  "tasks",
] as const;

export type ListSugarSuffix = (typeof LIST_SUGAR_SUFFIXES)[number];

/** True iff `word` is an exact `list-<canonical suffix>` match. */
export function isCanonicalListSugar(word: string): word is `list-${ListSugarSuffix}` {
  return LIST_SUGAR_SUFFIXES.some((s) => word === `list-${s}`);
}
/** gh / git-issue labels that decide kind or priority — never become domains. */
export const LABEL_KINDS: Record<string, TicketKind> = {
  bug: "bug",
  enhancement: "feature",
  feature: "feature",
  feat: "feature",
  epic: "epic",
};
export const LABEL_PRIORITY_RE = /^p([0-6])$/i;
export const LABEL_PRIORITY_PREFIX_RE = /^priority[:\s-]*p([0-6])$/i;
/** Severity-word ladder applied when no explicit P-label exists. */
export const SEVERITY_PRIORITIES: Record<string, string> = {
  critical: "P0",
  blocker: "P0",
  high: "P1",
  urgent: "P1",
  medium: "P2",
  normal: "P2",
  low: "P3",
  minor: "P3",
  trivial: "P3",
};
export const TITLE_KIND_PREFIX_RE = /^(fix|bug|feat|feature|epic|task)\s*[:-]\s*/i;
export const RECEIPT_ID_PREFIX_RE = /^([BFEI])(-\d+)?$/i;
/** `1. something` / `1 something` / `#12 something` list lines. */
export const NUMBERED_LINE_RE = /^\s*(?:#?(\d+)[.)]?\s+)(\S.*)$/;
export const HEADING_RE = /^#\s+(.+)$/;
export const STATUS_LINE_RE =
  /^\s*(?:[-*>]\s*)?(?:\*\*)?\s*status\s*(?:\*\*)?\s*[:=]\s*(?:\*\*)?\s*(.+?)\s*(?:\*\*)?\s*$/i;
/** Shared done-vocabulary: union of all terminal-status words recognized by both
 *  /bookkeep (DONE_LEAD_RE) and /find-work (STATUS_DONE_RE). Single source of truth —
 *  each site applies its own anchoring/line-selection behavior around this vocabulary. */
export const DONE_VOCABULARY =
  "done|fixed|complete[ds]?|closed|shipped|applied|finished|resolved|postponed|won'?t\\s*(?:fix|do)|not-a-bug|duplicate(?:-of)?[\\w.-]*|deferred|cancelled|abandoned";

export const STATUS_DONE_RE = new RegExp(
  "^\\s*(?:[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]+\\s*|\\[[^\\]]*\\]\\s*|~~?\\s*)*(" +
    DONE_VOCABULARY +
    ")\\b",
  "iu",
);
export const KEY_VALUE_RE = /^\s*([A-Za-z][\w-]*)\s*=\s*(.+)$/;
/**
 * `verified-at: <ISO-8601>` line — explicit freshness marker on evidence
 * artifacts (`.plan/*.md` files, giwt run `meta.json`). Accepts markdown
 * (`verified-at: <ISO>`) and JSON (`"verified-at": "<ISO>",`) key forms;
 * captures the ISO value. An unparseable value is the caller's concern:
 * consumers fall back to file mtime.
 */
export const VERIFIED_AT_RE = /^\s*"?verified-at"?\s*[:=]\s*"?([^\s"',}]+)"?\s*,?\s*[}\]]?\s*$/i;
/** `**Epic:** <binding>` header — the .plan format's ticket→epic link. */
export const PLAN_EPIC_HEADER_RE = /^\s*(?:[-*>\s]*)?\*\*Epic:\*\*\s*(.+?)\s*$/i;
/** `**Upstream:** <ref>` header — external-dependency ref (free text, e.g. `owner/repo#123`). Same 30-line header-region bound as the Epic binding. */
export const UPSTREAM_HEADER_RE = /^\s*(?:[-*>\s]*)?\*\*Upstream:\*\*\s*(.+?)\s*$/i;
/** `-s` / `--search` — fuzzy search request (tags, candidates, connections). */
export const SEARCH_FLAG_RE = /^--?s(?:earch)?$/;
/** `-m` / `-d` / `--directive` — user directive with approach recommendation. */
export const DIRECTIVE_FLAG_RE = /^--?(?:m|d|directive)$/;
/** `--fast` — skip the live tool cluster (full repo check) during search. */
export const FAST_FLAG_RE = /^--?fast$/;
/** `--max N` — cap the ticket pool fed to any mode (default MAX_TICKETS). */
export const MAX_FLAG_RE = /^--?max$/;
/** `--page N` — tickets per ask-dialog page (default DEFAULT_PAGE). */
export const PAGE_FLAG_RE = /^--?page$/;

/** `--source KEY` — keep tickets from these roster sources (repeatable). */
export const SOURCE_FLAG_RE = /^--?source$/;

/** `--priority Pn` — keep tickets at these P0–P6 tiers (repeatable). */
export const PRIORITY_FLAG_RE = /^--?priority$/;

/** `--json` — emit the roster as machine-readable JSON. */
export const JSON_FLAG_RE = /^--?json$/;
/** Ask-dialog page size default: one page per tag/topic label. */
export const DEFAULT_PAGE = 40;

export const DEFAULT_PRIORITY = "P3";
export const MAX_TICKETS = 40;
/**
 * Evidence-artifact staleness threshold (days): `.plan/*.md` analysis files
 * and giwt run records older than this stop surfacing as work — their
 * findings have typically been fixed or bit-rotted past relevance. Tunable;
 * effective age prefers a `verified-at:` line over file mtime.
 */
export const ARTIFACT_STALE_DAYS = 30;
/** Max `-s` search hits appended after the main roster (fuzzy flood cap). */
export const SEARCH_MAX_TICKETS = 10;
export const MAX_TITLE = 80;
export const TABLE_TITLE = 60;
export const SOURCE_EXEC_TIMEOUT_MS = 15_000;
export const ASK_DIALOG_TIMEOUT_MS = 180_000;
/**
 * Wall-clock budget shared by the whole tool cluster (doctor + direct
 * fallback). giwt doctor runs its checks sequentially inside spawnSync with
 * no internal timeouts, so on large repos it cannot finish in any sane
 * budget — measured on loop-lore: full roster 435ms vs doctor >360s. When
 * the budget is consumed the cluster degrades to a warning (with the direct
 * command named) instead of blocking the roster for minutes.
 */
export const TOOL_CLUSTER_BUDGET_MS = 120_000;

// ---------------------------------------------------------------------------
// Tool-cluster tunables
// ---------------------------------------------------------------------------

/** Per-run timeouts (ms) for repo-health tools. */
export const LINT_TIMEOUT_MS = 45_000;
export const TYPECHECK_TIMEOUT_MS = 60_000;
export const TESTS_TIMEOUT_MS = 120_000;
export const KNIP_TIMEOUT_MS = 60_000;
export const JSCPD_TIMEOUT_MS = 90_000;

/** Max tickets surfaced per tool-cluster source. */
export const TOOL_MAX_TICKETS = 15;
