<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: git-config-blocklist output scan fires on agent prose — agent cannot tell user what command to run

**Status:** open
**Priority:** high
**Effort:** Medium
**Tags:** rules, output-scan, scope-boundary

---

**Summary:**

The `git-config-blocklist` rule has `scope: ["text", "thinking"]`, so the OMP harness rule engine evaluates its `condition` regexes against agent prose output — not just tool calls. Because the output scan does not strip markdown code fences or inline code spans before matching, an agent that helpfully prints a blocked command form (e.g. `git config --unset core.bare`) inside a fenced code block is interrupted with `Output interrupted: violated user-defined rule`. The rule's own sanctioned path ("ask — state the exact key/value/scope and stop") is unreachable in its natural form; the agent is forced to emit a data table with no command syntax at all.

The `harness-evasion-guard.ts` pre-hook is **not involved** in this defect. It only hooks `tool_call` events (`bash` and MCP `ctx_shell`/`ctx_execute`) and correctly leaves command text in prose untouched. The defect is in the OMP harness rule engine that enforces `scope: ["text", "thinking"]` rules against agent output.

---

**Context:**

A repo's `.git/config` had been corrupted with `core.bare=true` (and a stale `core.excludesFile` pointing at a deleted worktree). `core.bare=true` causes `git status` to fail at the repo root for every worktree — this is an urgent handoff, not a cosmetic issue.

The agent correctly refused to fix it (tool execution is blocked), and instead told the user the exact commands to run, including a fenced code block containing the config-unset and tag-delete commands.

The harness emitted `Output interrupted: violated user-defined rule` — the output scan fired on the message text because the condition regex matched `git config` inside the fenced block.

The rule's own sanctioned path reads:

> Persistent change: needs the user (ask). **State the exact key/value/scope and stop; the user runs it or authorizes explicitly.**

"State the exact key/value/scope" is the rule's own prescription for the human-handoff shape. But when the natural expression of that prescription is a command in a code block, the output scan blocks it. The agent was forced to emit only `(key, scope, current value, required value)` rows — usable, but not what the rule's own text recommends, and not what a human would naturally expect.

---

**Evidence:**

**Rule definition** (`plugins/oh-my-pi-integration/rules/git-config-blocklist.md`):
```yaml
name: git-config-blocklist
condition: ["git\\s+config\\s|git config (set|unset|edit|mutation|write|block)|persistent config (write|change|mutation)", "commit identity|GIT_AUTHOR_|GIT_COMMITTER_|reset-author|--author=|co-authored-by"]
scope: ["text", "thinking"]
```

`scope: ["text", "thinking"]` means the OMP harness evaluates the `condition` regexes against agent prose, not against tool-call inputs. The rule file itself acknowledges that evasion/chain forms are handled by `harness-evasion-guard` (`hooks/pre/harness-evasion-guard.ts`), which is a separate `tool_call` hook — confirming that the two enforcement mechanisms are distinct and serve different scopes.

**Hook registration** (`plugins/oh-my-pi-integration/hooks/pre/harness-evasion-guard.ts:1477-1488`):
```typescript
export default function (pi: HookAPI): void {
  pi.on("tool_call", (event) => {
    if (event.toolName === "bash") {
      const command = String(event.input?.command ?? "");
      const reason = evasionReason(command);
      if (!reason) return;
      return { block: true, reason };
    }
    const mcp = mcpIdentityReason(event.toolName, event.input ?? {});
    if (mcp) return { block: true, reason: mcp };
    return undefined;
  });
}
```

`harness-evasion-guard` subscribes only to `tool_call` events. It has no access to agent prose output and cannot be the source of the `Output interrupted` behavior. The output scan lives in the OMP harness rule engine.

**No code-fence stripping in the output scan**: The OMP harness rule engine (which enforces `scope: ["text", "thinking"]`) is not part of the `omp-plugins` repository. Within this repo, there is no code that strips markdown fences, inline code spans, or quoted regions from prose before pattern matching — for `scope: ["text"]` rules or any other scope. The condition regex matches any occurrence of `git config` in the raw message text, including inside backtick-enclosed code spans and fenced code blocks.

**The rule's sanction path contradicts itself** (`git-config-blocklist.md`):

    SANCTIONED:
    - Persistent change: needs the user (ask). State the exact key/value/scope and stop; the user runs it or authorizes explicitly.

The "state the exact key/value/scope" clause is the rule's own sanctioned handoff shape. When the natural way to state "the exact key and scope" is `git config --unset core.bare --local`, the output scan blocks it.

---

**Root cause:**

The OMP harness rule engine applies `scope: ["text"]` rules (including `git-config-blocklist`) as raw-text regex scans against agent output, with no stripping of markdown formatting. This conflates two distinct concerns:

1. **Tool-call enforcement** (tool execution is blocked) — correctly handled by `harness-evasion-guard` on `tool_call`.
2. **Prose enforcement** (the agent's message is scanned) — the rule engine fires on any text matching the condition, including text inside code fences.

The `git-config-blocklist` rule was written assuming the output scan would only fire on actual tool-call attempts. It did not anticipate that a helpful agent printing a command in a code block would be indistinguishable from an agent attempting to execute that command.

---

**Acceptance Criteria:**

- [ ] The OMP harness output scan does not match command syntax inside fenced code blocks or inline code spans in agent prose when enforcing `git-config-blocklist`, OR the rule is updated to explicitly require the handoff output to be structured data (key/scope/value table) with no command syntax, and that shape is documented in the rule body.
- [ ] A regression test exists proving an agent may print a blocked command form inside a fenced code block in prose while tool execution of the same form is still blocked by `harness-evasion-guard` on `tool_call`. (Note: this test would be in the OMP harness itself, not in `omp-plugins`; a behavioral comment in the `git-config-blocklist.md` rule file is the in-repo artifact.)
- [ ] The `git-config-blocklist` rule file documents the handoff output shape explicitly, so agents do not attempt to print command syntax and trigger the output scan.

**What is NOT in scope:** Weakening or removing the `git-config-blocklist` rule or the `harness-evasion-guard` tool-call enforcement. The persistence-attack rationale is sound. The fix is about scoping the output scan, not about permitting the write.

---

**Where a regression test would live:**

If the OMP harness has a test suite for rule-engine output-scan behavior, that suite would add a case for `git-config-blocklist` + fenced command block. The `omp-plugins` repo has no output-scan test infrastructure; its `harness-evasion-guard.test.ts` (1194 lines, `plugins/oh-my-pi-integration/hooks/pre/__tests__/harness-evasion-guard.test.ts`) only covers `tool_call` event handlers. The in-repo documentation note would go in `plugins/oh-my-pi-integration/rules/git-config-blocklist.md`.

---

**Files referenced:**

- `plugins/oh-my-pi-integration/rules/git-config-blocklist.md` — rule definition with `scope: ["text", "thinking"]`
- `plugins/oh-my-pi-integration/hooks/pre/harness-evasion-guard.ts:1477-1488` — `tool_call` hook registration (output scan is not here)
- `plugins/oh-my-pi-integration/hooks/pre/__tests__/harness-evasion-guard.test.ts` — 1194-line test suite covering `tool_call` only

---

**REMEDIED in-repo (2026-10-22, rule-scope-sweep phase 2):**

- **AC-1: RESOLVED at rule level.** `git-config-blocklist` scope narrowed to `["tool:bash", "tool:mcp__lean_ctx_ctx_shell", "tool:mcp__lean_ctx_ctx_execute"]` — the output scan no longer evaluates this rule against agent prose at all, so the sanctioned handoff ("state the exact key/value/scope…") is printable in prose/code fences. This supersedes the AC-1 option-B documented-shape workaround; the no-command-syntax output shape requirement is dropped.
- **AC-3: RESOLVED.** The rule body now documents the tool-surface-only scope (new SCOPE paragraph) and explicitly permits quoting command syntax in reports.
- **AC-2: stays harness-side** (as this ticket already notes — omp-plugins has no output-scan test infra). Repo-side behavioral proof: `.tmp/rule-scope-sweep-regex-check-3.mjs` — 24 allowed read/status forms unmatched, 39 blocked write/identity/credential forms matched, incl. JSON buffer forms; tool-call blocking itself remains enforced by `harness-evasion-guard`/`credential-guard` on `tool_call`, unchanged per this ticket's non-goals.
- Condition tightened in the same edit: the write-shape alternation mirrors `harness-evasion-guard`'s `GIT_CONFIG_FLAGS`+`GIT_CONFIG_MUTATION` matcher (hooks/pre/harness-evasion-guard.ts:119-122); allowed reads, `git var GIT_AUTHOR_IDENT`, `gh auth status`, and `ssh-add -l` no longer false-fire (old condition: 21/24 false positives on the allowed battery; new: 0).
