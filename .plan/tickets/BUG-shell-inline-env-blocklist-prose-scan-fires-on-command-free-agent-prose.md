<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 giwt Contributors -->

# BUG: shell-inline-env-blocklist prose scan fires on command-free agent prose

**Status:** Done
**Priority:** high
**Effort:** Small
**Tags:** rules, output-scan, scope-boundary

---

**Summary:**

The `shell-inline-env-blocklist` rule had `scope: ["text", "thinking"]`, so the OMP harness TTSR rule engine evaluated its `condition` regexes against agent prose and thinking streams — not just tool-call inputs. On 2026-10-22 this fired a rule_violation interrupt on a pure STATUS REPORT that contained no shell command at all, because the report's prose happened to contain text matching the condition (e.g. `PATH=` shapes / "env ... override" phrasing). The fix narrows `scope` to command surfaces: `["tool:bash", "tool:mcp__lean_ctx_ctx_shell", "tool:mcp__lean_ctx_ctx_execute"]`.

---

**Root cause:**

`scope: ["text", "thinking"]` makes the harness check the rule's `condition` regexes against free agent output text and thinking, with no shell-command or code-fence awareness. A rule whose conditions are command-shaped (`^\s*(GIT_EDITOR|...|PATH)\s*=` / `env[^\n]{0,40}override`) has no business on prose streams — any status report, plan, or explanation that names one of the guarded variables near an `=` sign matches.

---

**Evidence:**

Harness scope consumption (`node_modules/@oh-my-pi/pi-coding-agent/src/export/ttsr.ts`):

- `:621-629` — `#buildScope`: token `text` → `allowText = true`, `thinking` → `allowThinking = true`; any other token routes through `#parseToolScopeToken`.
- `:573-595` — `#parseToolScopeToken`: `tool:<name>` parses (`[a-z0-9_-]+` — `mcp__lean_ctx_ctx_shell` is a legal name), optional `(path-glob)` only for file tools.
- `:708-733` — `#matchesScope`: `source === "text"` admitted only when `allowText`; `source === "thinking"` only when `allowThinking`; tool-source matches require `toolScope.toolName === context.toolName` (both lowercased). With the new scope, condition evaluation is confined to the bash tool call and the two lean-ctx MCP shell tool calls.
- MCP tool naming (`node_modules/@oh-my-pi/pi-coding-agent/src/mcp/tool-bridge.ts:464-493`): minted name is `mcp__<sanitized-server>_<tool>` (server `lean-ctx` sanitizes to `lean_ctx`, hyphens → `_`), so the live tool names are `mcp__lean_ctx_ctx_shell` / `mcp__lean_ctx_ctx_execute` — exactly the scope tokens used.

Rule frontmatter:

```yaml
# before
scope: ["text", "thinking"]
# after
scope: ["tool:bash", "tool:mcp__lean_ctx_ctx_shell", "tool:mcp__lean_ctx_ctx_execute"]
```

---

**Remedy applied:**

- Narrowed `scope` as above in `plugins/oh-my-pi-integration/rules/shell-inline-env-blocklist.md` (frontmatter only).
- Added a one-line SCOPE note to the rule body documenting that the condition is evaluated on command text only and that naming a blocked `KEY=value` form in a report is not a violation (mirrors the sibling ticket's "document the safe output shape" remedy).
- BLOCKED/SANCTIONED/NEVER EVADE content unchanged — the policy itself is untouched; the MCP reach coverage of the old `text` scope (which duplicated what `harness-evasion-guard.ts:1449-1475` `mcpIdentityReason` already enforces on `tool_call`) is preserved by the two explicit MCP scope tokens.

---

**Residual risk:**

- `git-config-blocklist.md` still carries `scope: ["text", "thinking"]` — the identical defect, tracked by `.plan/tickets/BUG-git-config-blocklist-output-scan-fires-on-agent-prose-inside-code-fences.md` (untouched here by design).
- 63 rules in `plugins/oh-my-pi-integration/rules/` declare `scope: ["text", "thinking"]` (count before this fix, including this rule and git-config-blocklist). Most are prose-guidance rules where text/thinking scope is intentional; only command-shaped-condition rules like the blocklists share this false-positive class. No bulk change was made.

---

**Ticket index note:**

`.plan/tickets/index.json` was NOT hand-edited: its entries carry `hash`/`git_issue` fields produced by the giwt ticket tooling, and the sibling ticket (`BUG-git-config-blocklist-...`) is likewise absent from the index — new ticket files there are indexed by the tooling, not by hand.

---

**Files referenced:**

- `plugins/oh-my-pi-integration/rules/shell-inline-env-blocklist.md` — scope narrowed + SCOPE note added
- `node_modules/@oh-my-pi/pi-coding-agent/src/export/ttsr.ts:573-595,621-651,708-733` — scope parsing and per-stream gating
- `node_modules/@oh-my-pi/pi-coding-agent/src/mcp/tool-bridge.ts:464-493` — MCP tool-name minting (`mcp__lean_ctx_*`)
- `plugins/oh-my-pi-integration/hooks/pre/harness-evasion-guard.ts:1449-1475` — existing tool_call MCP enforcement the scope tokens now mirror
