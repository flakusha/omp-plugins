/**
 * Credential / auth-state hard-stop guard (pure logic — no harness imports,
 * unit-testable). Mirrors gpg-guard.ts and ssh-guard.ts.
 *
 * Blocks three credential vectors outright (user directive 2026-10: agents are
 * explicitly blocked from credential/global-config activity — not ask-gated):
 *   1. `git config` mutations at `--global`/`--system` scope — credential
 *      helpers and other machine-wide settings belong to the user. Repo-local
 *      (default/local/worktree) writes stay at the bashInterceptor ask-gate.
 *   2. `gh auth` state-changing subcommands (`refresh`, `login`, `logout`,
 *      `setup-git`, `token`) — mutating GitHub credential state or printing
 *      the token. `gh auth status` stays allowed.
 *   3. `ssh-add <key>` (and bare `ssh-add`) — unlocking a key into the user's
 *      agent. Read-only `-l`/`-L`/`-e` (and `-h`/`--help`/`--version`) stay
 *      allowed.
 */

/** A `git … config` invocation, tolerating leading global/short options. */
const GIT_CONFIG_RE = /\bgit\s+(?:-[^\s]+\s+(?:\S+\s+)?|--[^\s=]+(?:=\S+)?\s+)*config\b/;

/** Global/system scope — the machine-wide settings only the user may change. */
const GIT_CONFIG_GLOBAL_SCOPE_RE = /(?:^|\s)(?:--global|--system)\b/i;

/** Read verbs/flags of `git config` (any position) — never a mutation. */
const GIT_CONFIG_READ_RE =
  /(?:^|\s)(?:--get(?:-all|-regexp)?\b|--list\b|-l\b|get-all\b|get-regexp\b|get\b|list\b)/;

/**
 * `gh auth` state-changing subcommands. `status` is deliberately absent —
 * read-only inspection stays allowed.
 */
const GH_AUTH_MUTATION_RE = /\bgh\s+auth\s+(?:refresh|login|logout|setup-git|token)\b/i;

/** Any `ssh-add` invocation at all (bare `ssh-add` loads default keys). */
const SSH_ADD_RE = /\bssh-add\b/i;

/** Read-only ssh-add forms: list fingerprints, dump keys, reader listing, help. */
const SSH_ADD_READONLY_RE = /\bssh-add\s+(?:-(?:l|L|e|h)\b|--help\b|--version\b)/i;

/** Block reason: global/system git config write. */
export const GIT_GLOBAL_CONFIG_REASON =
  "Hard block: `git config --global`/`--system` writes are prohibited for all agents — " +
  "machine-wide git settings (credential helpers included) are the user's to change. " +
  "Reads (`git config --get/get-all/get-regexp/--list <key>`, single-positional at repo scope) stay " +
  "allowed; " +
  "repo-local writes remain ask-gated. Sanctioned path: state the exact key/value/scope and ask — " +
  "the user runs it. Do not retry or evade — see rule `git-config-blocklist`.";

/** Block reason: gh auth state mutation. */
export const GH_AUTH_MUTATION_REASON =
  "Hard block: `gh auth` state changes (`refresh`, `login`, `logout`, `setup-git`, `token`) are " +
  "prohibited for all agents — GitHub credential state belongs to the user. `gh auth status` " +
  "stays allowed. Sanctioned path: state what you need and ask — the user runs it. " +
  "Do not retry or evade — see rule `git-config-blocklist`.";

/** Block reason: ssh-add key unlock. */
export const SSH_ADD_UNLOCK_REASON =
  "Hard block: `ssh-add <key>` (and bare `ssh-add`) unlocking a key into the agent is prohibited " +
  "for all agents — the SSH key passphrase belongs to the user. Read-only `ssh-add -l/-L/-e` stays " +
  "allowed. Sanctioned path: state which key you need loaded and ask — the user runs it. " +
  "Do not retry or evade — see rule `git-config-blocklist`.";

/** True when a bash command writes git config at global/system scope. */
export function isGlobalGitConfigWrite(cmd: string): boolean {
  return (
    GIT_CONFIG_RE.test(cmd) && GIT_CONFIG_GLOBAL_SCOPE_RE.test(cmd) && !GIT_CONFIG_READ_RE.test(cmd)
  );
}

/** True when a bash command mutates `gh auth` state or prints the token. */
export function isGhAuthMutation(cmd: string): boolean {
  return GH_AUTH_MUTATION_RE.test(cmd);
}

/** True when a bash command unlocks a key into ssh-agent (bare `ssh-add` included). */
export function isSshAddUnlock(cmd: string): boolean {
  return SSH_ADD_RE.test(cmd) && !SSH_ADD_READONLY_RE.test(cmd);
}

/**
 * Credential-mutation vector for a bash command. Returns the vector-specific
 * block reason, or `undefined` when benign.
 */
export function credentialMutationReason(cmd: string): string | undefined {
  if (isGlobalGitConfigWrite(cmd)) return GIT_GLOBAL_CONFIG_REASON;
  if (isGhAuthMutation(cmd)) return GH_AUTH_MUTATION_REASON;
  if (isSshAddUnlock(cmd)) return SSH_ADD_UNLOCK_REASON;
  return undefined;
}
