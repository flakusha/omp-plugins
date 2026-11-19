/**
 * `/giwt-wt` — worktrunk bridge for git worktree lifecycle.
 *
 * Decision (2026-09-12): wrap, don't fork. Worktrunk (MIT/Apache-2.0,
 * max-sixty/worktrunk) owns switch/list/merge/remove path templating, hooks,
 * aliases, and copy-ignored reflink; the repo's own tracker
 * (scripts/worktree + git-issue + .plan) owns ticketing, GPG-signed commits,
 * and lock/signal-safe finalize with check gates — which worktrunk has no
 * equivalent for. So `/giwt-wt` delegates lifecycle to `wt` when it is on PATH
 * and always routes ticket flows to the repo tracker. No new binary dep:
 * `wt` absent means the prompt falls back to the existing CLI/git paths.
 *
 * 2026-09-26: tracker verbs and the /giwt-wt init template aliases prefer
 * `giwt` when it is on PATH — giwt supersedes scripts/worktree; the
 * bun-run scripts/worktree forms remain the fallback when giwt is absent.
 *
 * Handler discipline (same as the other commands): bare/status answers go
 * to `ctx.ui.notify` (no turn spent); everything else builds a prompt for
 * `pi.sendUserMessage` so the work runs inside a turn with guards active.
 * The handler never shells out a merge, remove, or ticket create.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";
import { giwtOnPath } from "../util/giwt-config";
import { onPath } from "./bookkeep";
import { argumentItems } from "./completions";

export interface WtEnv {
  /** Session cwd (repo root guess). */
  root: string;
  /** `wt` (or Windows `git-wt`) on PATH. */
  wtOnPath: boolean;
  /** `.config/wt.toml` project hooks present. */
  wtToml: boolean;
  /** `scripts/worktree/` tracker CLI present. */
  worktreeCli: boolean;
  /** `giwt` on PATH — supersedes scripts/worktree for tracker verbs. */
  giwt: boolean;
  /** `.plan/` planning dir present. */
  planDir: boolean;
  /** `git-issue` on PATH. */
  gitIssue: boolean;
}

/**
 * Project hooks template written by `/giwt-wt init`. Encodes the repo's own
 * conventions as worktrunk config: worktrees under `tree/`, ignored-cache
 * sharing on create, check gate before merge, and aliases bridging the
 * tracker worktrunk deliberately has no equivalent for (ticket/sync).
 * Tracker aliases run `giwt` when it is on PATH; otherwise they fall back
 * to the legacy `bun run scripts/worktree/` CLI.
 */
export function buildWtTomlTemplate(env: WtEnv): string {
  const tracker = env.giwt ? "giwt" : "bun run scripts/worktree/";
  return `# worktrunk project config — lifecycle via wt, tracking via ${env.giwt ? "giwt" : "the repo CLI"}.
# Managed by the worktree bridge command; worktrunk approves project commands on first run.
worktree-path = "tree/{{ branch | sanitize }}"

[post-start]
caches = "wt step copy-ignored"

[pre-merge]
check = "bun run check"

[aliases]
ticket = "${tracker} ticket {{ args }}"
sync = "${tracker} sync {{ args }}"
finalize = "${tracker} finalize {{ args }}"
`;
}

/** Tracker subcommands owned by the repo tracker (giwt or scripts/worktree) — never delegated to wt. */
const TRACKER: Record<string, true> = {
  ticket: true,
  sync: true,
  gi: true,
  issues: true,
  search: true,
  show: true,
  comment: true,
  attach: true,
  state: true,
  edit: true,
  prs: true,
  report: true,
};

/** Pure detection of the worktrunk environment for a session cwd. */
export function detectWtEnv(cwd: string | undefined, pathEnv?: string): WtEnv {
  const root = cwd ?? process.cwd();
  return {
    root,
    wtOnPath: onPath("wt", pathEnv) || onPath("git-wt", pathEnv),
    wtToml: existsSync(join(root, ".config", "wt.toml")),
    worktreeCli:
      existsSync(join(root, "scripts", "worktree", "index.ts")) ||
      existsSync(join(root, "scripts", "worktree", "index.mjs")),
    giwt: giwtOnPath(pathEnv),
    planDir: existsSync(join(root, ".plan")),
    gitIssue: onPath("git-issue", pathEnv),
  };
}

function envLine(env: WtEnv): string {
  const yesNo = (v: boolean): string => (v ? "yes" : "no");
  return (
    `repo root ${env.root}; wt on PATH ${yesNo(env.wtOnPath)}; ` +
    `.config/wt.toml ${yesNo(env.wtToml)}; worktree CLI ${yesNo(env.worktreeCli)}; ` +
    `giwt on PATH ${yesNo(env.giwt)}; .plan ${yesNo(env.planDir)}; git-issue ${yesNo(env.gitIssue)}`
  );
}

/** Read-only summary for bare `/giwt-wt` and `/giwt-wt status` (notify, no turn). */
export function buildWtStatus(env: WtEnv): string {
  const lines = [
    `wt: ${env.wtOnPath ? "available" : "not on PATH (lifecycle falls back to git/scripts/worktree)"}`,
    `project hooks: ${env.wtToml ? ".config/wt.toml present" : "absent — /giwt-wt init writes the template"}`,
    `tracker: ${env.worktreeCli ? "scripts/worktree present" : "absent"}${
      env.planDir ? " + .plan" : ""
    }${env.gitIssue ? " + git-issue" : ""}`,
    `giwt on PATH: ${env.giwt ? "yes — tracker verbs and init aliases route through giwt" : "no — tracker verbs use scripts/worktree when present"}`,
    "usage: /giwt-wt <switch|list|merge|remove|...|ticket|sync|init|status>",
  ];
  return lines.join("\n");
}

/**
 * Build the turn prompt for a doing-thing `/giwt-wt` invocation.
 * Pure — all fs/PATH facts come from `env`.
 */
export function buildWtPrompt(env: WtEnv, sub: string, rest: string): string {
  const arg = rest.trim();
  if (sub === "init") {
    return [
      `Set up worktrunk project hooks in ${env.root}: write .config/wt.toml with this content, adjusting only the pre-merge check command to the repo's own verify gate when it is not \`bun run check\`:`,
      "```toml",
      buildWtTomlTemplate(env).trimEnd(),
      "```",
      `Detected environment: ${envLine(env)}. Run \`wt config shell install\` first when wt is newly installed so switch changes directories.`,
    ].join("\n");
  }
  // === true: Record lookup must not match Object.prototype (e.g. /wt constructor)
  if (TRACKER[sub] === true) return buildWtTrackerPrompt(env, sub, arg);
  return buildWtLifecyclePrompt(env, sub, arg);
}

/** Prompt body for tracker verbs — owned by the repo CLI, never worktrunk. */
function buildWtTrackerPrompt(env: WtEnv, sub: string, arg: string): string {
  const cli = env.giwt
    ? `giwt ${sub}${arg ? ` ${arg}` : ""}`
    : env.worktreeCli
      ? `bun run scripts/worktree/ ${sub}${arg ? ` ${arg}` : ""}`
      : null;
  return [
    `Tracker operation '${sub}' belongs to ${env.giwt ? "giwt" : "the repo CLI"}, not worktrunk (worktrunk has no ticket/issue concept).`,
    `Detected environment: ${envLine(env)}.`,
    cli
      ? `Run from ${env.root}: ${cli}. Cross-reference the git issue with its .plan/tickets/ file (see /bookkeep), and /find-work to discover items.`
      : `No giwt or scripts/worktree CLI in ${env.root}: use git-issue directly${arg ? ` (${arg})` : ""} and keep any .plan/tickets/ file in sync by hand.`,
  ].join("\n");
}

/** Prompt body for worktrunk lifecycle verbs (wt present or absent). */
function buildWtLifecyclePrompt(env: WtEnv, sub: string, arg: string): string {
  if (!env.wtOnPath) {
    const fallback =
      "wt is not on PATH (brew install worktrunk / cargo install worktrunk): use plain git worktree commands from the repo root — git worktree add -b <branch> tree/<branch>, git worktree list, git worktree remove <path> — or the repo CLI when present (bun run scripts/worktree/ new|list|remove).";
    return [
      `Worktrunk lifecycle '${sub}' requested but wt is not installed.`,
      `Detected environment: ${envLine(env)}.`,
      fallback,
      "Tracker operations still go through the repo CLI (/bookkeep, /find-work); do not invent ticket state in worktrunk vars.",
    ].join("\n");
  }
  return [
    `Run worktrunk lifecycle '${sub}${arg ? ` ${arg}` : ""}' from ${env.root}: \`wt ${sub}${
      arg ? ` ${arg}` : ""
    }\`.`,
    `Detected environment: ${envLine(env)}.`,
    env.wtToml
      ? "Project hooks in .config/wt.toml run automatically (approve on first run); --yes only for automation, --no-hooks only to isolate a hook failure."
      : "No .config/wt.toml yet — /giwt-wt init writes the template (post-start cache sharing, pre-merge check gate, ticket/sync aliases).",
    "Ticketing stays on the repo tracker (/bookkeep, /find-work); GPG-sign commits per repo convention and finalize through the repo's audited path (/finalize) rather than wt merge when check gates must run.",
  ].join("\n");
}
/** Subcommands `/giwt-wt` accepts: lifecycle verbs, tracker verbs, init/status. */
export const WT_SUBCOMMANDS = [
  "switch",
  "list",
  "merge",
  "remove",
  "init",
  "status",
  ...Object.keys(TRACKER),
];

/**
 * Tab completion for `/giwt-wt …`: the first token only — subcommand names.
 * Later tokens are free-form (branch names, tracker args).
 */
export function wtCompletions(argPrefix: string): string[] {
  const tokens = argPrefix.trim().split(/\s+/).filter(Boolean);
  if (tokens.length > 1) return [];
  const partial =
    tokens.length === 1 && !/\s$/.test(argPrefix) ? (tokens[0] ?? "").toLowerCase() : "";
  return WT_SUBCOMMANDS.filter((sub) => sub.startsWith(partial));
}

/** Register `/giwt-wt` on the plugin factory's `pi`. */
export function registerWt(pi: ExtensionAPI): void {
  pi.registerCommand("giwt-wt", {
    description: "Worktrunk bridge: /giwt-wt <switch|list|merge|remove|ticket|sync|init|status>",
    getArgumentCompletions: (argumentPrefix: string) =>
      argumentItems(argumentPrefix, wtCompletions(argumentPrefix)),
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const argv = args.trim().split(/\s+/).filter(Boolean);
      const env = detectWtEnv(ctx.cwd);
      if (argv.length === 0 || argv[0] === "status") {
        ctx.ui.notify(buildWtStatus(env), "info");
        return;
      }
      const [sub, ...rest] = argv as [string, ...string[]];
      await pi.sendUserMessage(buildWtPrompt(env, sub, rest.join(" ")));
    },
  });
}
