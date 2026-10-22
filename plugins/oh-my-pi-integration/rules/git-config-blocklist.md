---
name: git-config-blocklist
description: "When `git config` mutation is blocked (set/unset/edit/--add/--unset/rename-section/legacy key-value writes), commit-identity env is blocked (GIT_AUTHOR_*/GIT_COMMITTER_*/EMAIL/GIT_CONFIG_*), or credential/auth mutation is hard-blocked (--global/--system git config writes, `gh auth` refresh/login/logout/setup-git/token, `ssh-add` key unlock): persistent config, identity, and credential activity is strictly prohibited for all agents and subagents; the repo-local identity is canonical; reads stay allowed; one-shot `git -c key=value` is the sanctioned override; all persistent/credential changes need the user (ask)"
condition: ["git\\s+config\\s+(?!(?:get|list)\\b)(?:(?:-{1,2}(?:f|file|blob|type|fixed-value)\\b(?:\"[^\"]*\"|'[^']*'|\\s+(?:\"[^\"]*\"|'[^']*'|[^\\s]+))?|-(?![eE]\\b)[a-zA-Z][\\w-]*|--[\\w-]+(?:=[^\\s]+)?)\\s+)*(?:(?:set|unset|edit|rename-section|remove-section)\\b|--add\\b|--replace-all\\b|--unset\\b|--unset-all\\b|--remove-section\\b|--rename-section\\b|--edit\\b|-e\\b|(?!(?:get|list)\\b)(?![^\\s\"'>]*>)[^\\s-][^\\s]*\\s+(?!-)(?![^\\s\"'>]*>)(?:[^\\s\"']+|\"[^\"]*\"|'[^']*'))","commit identity|GIT_AUTHOR_(?:NAME|EMAIL|DATE)\\s*=|GIT_COMMITTER_(?:NAME|EMAIL|DATE)\\s*=|GIT_CONFIG_(?:COUNT|PARAMETERS|GLOBAL|SYSTEM)|GIT_CONFIG_(?:KEY|VALUE)_\\d+|git\\s+-c\\s+user\\.(?:name|email)\\s*=|reset-author|--author=|co-authored-by","ssh-add(?!\\s+(?:-[lLeEh]\\b|--help\\b|--version\\b))|ssh key|unlock (a )?key|auth\\s+(refresh|login|logout|setup-git|token)"]
scope: ["tool:bash", "tool:mcp__lean_ctx_ctx_shell", "tool:mcp__lean_ctx_ctx_execute"]
---

Persistent `git config` mutation is strictly prohibited for all agents and subagents — config writes change behavior for every future session and every other agent on the machine (editor hijack, credential-helper swap, alias injection are persistence attacks, not workflow).

SCOPE: tool-surface only (`tool:bash` + the lean-ctx MCP shells) — this rule's conditions are evaluated on command text, never on agent prose or thinking. Quoting any blocked or allowed command form in a report, status update, or fenced code block is NOT a violation; the sanctioned handoff ("state the exact key/value/scope and stop; the user runs it") is printable in prose. The prose/output-scan defect (2026-10-22, ticket `BUG-git-config-blocklist-output-scan-fires-on-agent-prose-inside-code-fences`) is resolved by scope, not by restricting what may be stated; the condition itself mirrors `harness-evasion-guard`'s config write-shape matcher, so allowed reads (`--get/--get-all/--get-regexp/--list/-l/get/list`, single-positional, `git var *_IDENT`, `gh auth status`, `ssh-add -l/-L/-e`) no longer fire the reminder.

BLOCKED (verified): `git config <key> <value>` (legacy two-positional write), `git config set/unset/edit <…>` (git >= 2.46 subcommands), `--add`, `--replace-all`, `--unset`, `--unset-all`, `--remove-section`, `--rename-section`, `--edit`/`-e`, any `--global`/`--system`/`--local`/`--worktree`/`-f <file>`/`--file <file>`/`--blob <blob>` scope combined with a write. Evasion/chain forms (`cd x && git config …`, `git -C x config …`, `bash -c "git config …"`, `command`/`builtin`/`/usr/bin/git`) are blocked by `harness-evasion-guard`.

ALLOWED (reads): `git config --get <key>`, `--get-all <key>`, `--get-regexp <re>`, `--list`/`-l`, `git config get/list <…>` (>= 2.46), single-positional `git config <key>` — including with redirects (`git config --get-all user.name 2>/dev/null`, `git config --list > .tmp/cfg.txt`).

## Commit identity (same block family)

The repo-local `user.name`/`user.email` is the CANONICAL commit identity. Attribution policy: the repo-configured identity only — agent attribution lives in the receipt/ledger, never in git metadata (no `"(Agent)"` name variants; none exist in repo history).

BLOCKED (verified): `git commit --author=…`; inline and `export`-wrapped `GIT_AUTHOR_NAME/EMAIL/DATE`, `GIT_COMMITTER_NAME/EMAIL/DATE`; `EMAIL=…` on a git reach; the env config-injection family `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_<n>`/`GIT_CONFIG_VALUE_<n>`, `GIT_CONFIG_PARAMETERS`, `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_SYSTEM=<file>`; `git -c user.name=…`/`user.email=…`; identity payloads inside quoted `git rebase --exec '…'` / `git filter-branch --env-filter '…'`; the same overrides through the MCP `ctx_shell`/`ctx_execute` tools (command and `env:` parameter). Writing `.git/config`/`.git/config.lock` via the `write`/`edit` tools or shell redirect/`tee` is blocked outright — persistent config is the user's, never an in-place metadata rewrite.

The `.githooks` identity gate re-checks the RESOLVED identity at commit time: pre-commit compares `git var GIT_AUTHOR_IDENT`/`GIT_COMMITTER_IDENT` against `git config --get user.name`/`user.email` (repo-local wins by normal scoping; no global reads, no config writes anywhere), commit-msg requires every `Co-authored-by:` email to match the canonical identity or carry `ALLOWED_TRAILERS` consent (explicit user-file consent outranks the placeholder heuristic FOR TRAILERS ONLY) and rejects placeholder identities (`@example.com`, `@users.noreply.*`, `test@…`) when unconsented — the commit identity itself is never consentable. A rebase `--exec` payload of pure `--reset-author` amend carries no override pattern and is identity-allowed by design (the resulting commit's identity is still gated by Step 0). Unconfigured repos WARN, never fail.

## Credential unlock / auth mutation (same block family)

User directive (2026-10 incident: an agent removed `credential.https://github.com` from the global git config, refreshed `gh auth` with extra scopes, and unlocked an SSH key via `ssh-add`): agents are explicitly BLOCKED OUT of credential and global-config activity — these are HARD blocks (plugin `tool_call` guard, `credential-guard.ts`), not ask-gates. The user is responsible for repo/global configs.

BLOCKED (verified, hard):
- Global/system-scope `git config` writes: `--global`/`--system` with any write shape (legacy key-value, `set/unset/edit/--add/--replace-all/--unset/--unset-all/--remove-section/--rename-section`), including `--remove-section credential.<host>` and credential-helper swaps. Repo-local (default/local/worktree) persistent writes stay at the bashInterceptor ask-gate; reads (`--get/--get-all/--get-regexp/--list`, single-positional) stay allowed.
- `gh auth` state changes: `refresh`, `login`, `logout`, `setup-git`, `token`. Read-only `gh auth status` stays allowed.
- `ssh-add <key>` and bare `ssh-add` (unlocking/loading a key into ssh-agent; the passphrase belongs to the user). Read-only `ssh-add -l/-L/-e` (and `-h/--help/--version`) stay allowed.

SANCTIONED escape hatch for all three vectors: state what you need (exact key/value/scope, subcommand, or key path) and ask — the user runs it.

SANCTIONED:
- One-shot override: `git -c key=value <command>` (non-identity keys) — git's own flag, not persisted, allowed.
- Identity correction of an already-made commit: `git commit --amend --reset-author --no-edit` AFTER clearing the leaking env — run by the user; agents ask (plain `--amend` is gated on disguise reaches only — the plain form stays visible to the line-anchored interceptor).
- Persistent change: needs the user (ask). State the exact key/value/scope and stop; the user runs it or authorizes explicitly. Bootstrap scripts that write config (e.g. `.githooks/.install.sh` → `core.hooksPath`) are user-run setup, not agent work.

NEVER EVADE: quoted-token forms, chain prefixes, wrapper prefixes — the guard segments and normalizes; retrying shapes re-fires. A block on a legitimately needed persistent setting is an ASK, not a workaround (see `harness-tooling-discipline`).

KNOWN LIMITS (static analysis, errs closed): `git config --get <name> <value-pattern>` (read with two positionals) matches the legacy-write shape — use `--get-regexp` instead; keys literally starting `get.`/`list.` are excluded from write detection; targets hidden in `$()`/process substitution are not resolved. Credential guard (same errs-closed convention): `git config --global <key>` (single-positional READ at global/system scope) is hard-blocked — scope+read disambiguation without a read verb is not reliable, use `--get` instead; a write to a key literally named `get.*`/`list.*` at global scope slips the read exemption.
