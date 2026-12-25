// Native tool reroute (pre-hook): gate eval; escalate write/glob/edit to lean-ctx ctx_*.
//
// 2026-09-16: reinstated, trimmed from the hook removed in e63c9ed. The new
// rtk and lean-ctx releases integrate natively for bash (rtk installs its own
// `~/.omp/agent/extensions/rtk.ts`) and for wrapped agents (`lean-ctx wrap`),
// but lean-ctx has no omp wrap target — for omp the MCP server
// (`~/.omp/agent/mcp.json`) plus this hook is the whole integration. Scope is
// exactly the tools whose native versions underperform:
//
//   eval  -> blocked outright — eval.py/eval.js are disabled in config.yml;
//                       computation goes through re-executable `.tmp/` scripts
//                       executed via bash (`python .tmp/x.py`, `bun .tmp/x.ts`).
//   edit  -> ctx_patch — anchored, hash-validated patching: one
//                       ctx_read(mode="anchored") + one ctx_patch instead of
//                       repeated fuzzy `edit` retries that fail on drift.
//   write -> ctx_patch (op: create) for in-root non-scratch creation. Native
//                       `write` remains allowed inside any `.tmp/` scratch dir
//                       (any depth); outside the project root and for `ssh://`
//                       targets native writes are blocked outright — out-of-root
//                       writes belong to trusted bash/installer flows, not
//                       ad-hoc tool calls.
//   glob  -> ctx_glob  — respects .gitignore, compact results.
//
// `read`/`grep` deliberately stay native in THIS hook: selector reads
// (`file.ts:50-200`, `:raw`, `:img?q=`) have no ctx_* equivalent. Guidance
// (config.yml bashInterceptor, TOOL_FIX, rule) now routes plain project reads
// to ctx_read and any-path/line-window reads to `rtk read`; blocking native
// `read` outright was the riskiest part of the old hook — not restored.
//
// Fail-open by exemption, mirroring ctx_* capabilities (source-code tools
// jailed to the project root): internal URI schemes (memory://, skill://,
// agent://, history://, artifact://, local://, mcp://, issue://, pr://,
// omp://, xd://), binary/document/archive/sqlite paths, and paths outside
// the project root pass through to the native tools — the sanctioned
// fallback, never a dead end. One exception: `write` to `ssh://` targets
// is blocked (remote writes sit outside the in-repo write policy).

import { statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { HookAPI } from "@oh-my-pi/pi-coding-agent/extensibility/hooks";
import { GIT_META_WRITE_REASON, isGitMetaConfigPath } from "./harness-evasion-guard";

const URI_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
const INTERNAL_SCHEME_RE =
  /^(memory|skill|rule|agent|history|artifact|local|mcp|issue|pr|omp|ssh|xd):/i;
const EXEMPT_EXT_RE =
  /\.(png|jpe?g|gif|svg|webp|bmp|ico|pdf|docx?|xlsx?|pptx?|ipynb|zip|tar(\.gz)?|tgz|jar|war|ear|apk|db3?|sqlite3?)(:[^/]*)?$/i;
// Text-editable formats that must not bypass the edit reroute via the shared exemption list.
const EDIT_BLOCKED_EXT_RE = /\.(svg|ipynb|db3?)(:[^/]*)?$/i;

// Harness /worktree and /wt change the session cwd, but the lean-ctx MCP server
// keeps the cwd it had at startup. Make every ctx_* path absolute against the
// live cwd so reads/writes follow the worktree instead of the original root.
const LEAN_CTX_TOOL_RE = /^mcp__lean[_-]ctx_/;
const LEAN_CTX_DEVICE_RE = /^xd:\/\/mcp__lean[_-]ctx_/;
const PATH_KEYS = new Set(["path", "paths", "file", "file_path", "cwd"]);

function absolutizePaths(value: unknown, cwd: string): unknown {
  if (typeof value === "string") {
    return !value || isAbsolute(value) || URI_RE.test(value) ? value : resolve(cwd, value);
  }
  if (Array.isArray(value)) return value.map((item) => absolutizePaths(item, cwd));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = { ...value };
    for (const [key, item] of Object.entries(out)) {
      if (PATH_KEYS.has(key) || key === "ops" || key === "arguments") {
        out[key] = absolutizePaths(item, cwd);
      }
    }
    return out;
  }
  return value;
}

export function leanCtxPathRevision(
  toolName: string,
  input: Record<string, unknown>,
  cwd: string = process.cwd(),
): { input: Record<string, unknown> } | undefined {
  if (LEAN_CTX_TOOL_RE.test(toolName)) {
    const revised = absolutizePaths(input, cwd) as Record<string, unknown>;
    return JSON.stringify(revised) === JSON.stringify(input) ? undefined : { input: revised };
  }
  // Nested xd:// dispatches bypass the loop's tool-call path; their JSON payload
  // carries the same relative paths and needs the same treatment.
  if (
    toolName === "write" &&
    typeof input.path === "string" &&
    LEAN_CTX_DEVICE_RE.test(input.path) &&
    typeof input.content === "string"
  ) {
    try {
      const revised = absolutizePaths(JSON.parse(input.content), cwd);
      const content = JSON.stringify(revised);
      return content === input.content ? undefined : { input: { ...input, content } };
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function isExempt(path: string): boolean {
  if (!path) return true;
  if (URI_RE.test(path) || INTERNAL_SCHEME_RE.test(path)) return true;
  if (EXEMPT_EXT_RE.test(path)) return true;
  return false;
}

// Hooks receive the live ctx.cwd; direct callers default to process.cwd().
function isOutsideRoot(path: string, cwd: string): boolean {
  const rel = relative(cwd, resolve(cwd, path));
  return rel !== "" && (rel.startsWith("..") || isAbsolute(rel));
}

// Worktree-region guard: a relative ctx_* path resolves against the session cwd
// even when the agent's bash has `cd`'d into a linked worktree, so patches can
// silently land in the main checkout (loop-lore leak class, 8 incidents).
// OMP_SESSION_WORKTREE (set by the worktree-spawn path) declares the session
// root; without it the live cwd stays the root and every linked worktree of the
// repo joins the allowed region. Fail-open throughout: unprovable = pass.
const WORKTREE_REGION_TTL_MS = 60_000;
const regionCache = new Map<string, { paths: Set<string>; failed: boolean; at: number }>();

// Session intended root: the assigned worktree when declared, else the live cwd.
export function sessionRoot(ctx: { cwd?: string }): string {
  const wt = process.env.OMP_SESSION_WORKTREE;
  return wt && isAbsolute(wt) ? wt : (ctx.cwd ?? process.cwd());
}

function isLinkedWorktree(root: string): boolean {
  try {
    return statSync(join(root, ".git")).isFile();
  } catch {
    return false;
  }
}

function gitWorktreePaths(root: string): Set<string> | undefined {
  try {
    const proc = Bun.spawnSync(["git", "-C", root, "worktree", "list", "--porcelain"]);
    if (proc.exitCode !== 0) return undefined;
    const paths = new Set<string>();
    for (const line of new TextDecoder().decode(proc.stdout).split("\n")) {
      if (line.startsWith("worktree ")) paths.add(line.slice("worktree ".length).trim());
    }
    return paths;
  } catch {
    return undefined;
  }
}

// Main checkout: root + every linked worktree. Linked-worktree session: the
// worktree alone. failed=true means the region is unprovable — guard passes.
function writeRegion(root: string): { paths: Set<string>; failed: boolean } {
  const cached = regionCache.get(root);
  if (cached && Date.now() - cached.at < WORKTREE_REGION_TTL_MS) return cached;
  let region: { paths: Set<string>; failed: boolean; at: number };
  if (isLinkedWorktree(root)) {
    region = { paths: new Set([resolve(root)]), failed: false, at: Date.now() };
  } else {
    const listed = gitWorktreePaths(root);
    const paths = new Set([resolve(root)]);
    if (listed) for (const path of listed) paths.add(resolve(path));
    region = { paths, failed: listed === undefined, at: Date.now() };
  }
  regionCache.set(root, region);
  return region;
}

interface PathRef {
  abs: string;
  relative: boolean;
}

// Same key contract as absolutizePaths so guard and revision always agree.
function collectPaths(value: unknown, root: string, out: PathRef[]): void {
  if (typeof value === "string") {
    if (
      !value ||
      URI_RE.test(value) ||
      INTERNAL_SCHEME_RE.test(value) ||
      EXEMPT_EXT_RE.test(value)
    ) {
      return;
    }
    out.push({ abs: resolve(root, value), relative: !isAbsolute(value) });
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectPaths(item, root, out);
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (PATH_KEYS.has(key) || key === "ops" || key === "arguments") collectPaths(item, root, out);
    }
  }
}

const WRITE_TOOL_RE = /ctx_(patch|write)/;
const READ_TOOL_RE = /ctx_(read|glob)/;
const CALL_DISPATCH_RE = /ctx_call/;

export const WRITE_OUTSIDE_SESSION_REASON =
  "ctx_* writes must target the session root or a linked worktree of its repo.\n" +
  "fix: use the absolute path under the session root; if OMP_SESSION_WORKTREE is set, " +
  "write inside that worktree only.";
export const RELATIVE_IN_WORKTREE_REPO_REASON =
  "This repo has linked worktrees; relative ctx_* paths resolve against the session root " +
  "(the main checkout) and can land in the wrong tree.\n" +
  "fix: pass the absolute path, e.g. `<repo-root>/tree/<name>/<file>`.";

interface GuardTarget {
  payload: Record<string, unknown>;
  writeIntent: boolean;
}

// Write ops: ctx_patch / ctx_write (direct, dispatched via ctx_call, or nested in an
// xd:// payload). Read ops: ctx_read / ctx_glob — only the relative-path refusal.
function classifyCallTarget(input: Record<string, unknown>): GuardTarget | undefined {
  const dispatched = input.name;
  if (typeof dispatched !== "string") return undefined;
  if (!WRITE_TOOL_RE.test(dispatched) && !READ_TOOL_RE.test(dispatched)) return undefined;
  return { payload: input, writeIntent: WRITE_TOOL_RE.test(dispatched) };
}

function classifyDeviceTarget(
  toolName: string,
  input: Record<string, unknown>,
): GuardTarget | undefined {
  if (toolName !== "write") return undefined;
  const devicePath =
    typeof input.path === "string" && LEAN_CTX_DEVICE_RE.test(input.path) ? input.path : "";
  if (devicePath === "" || typeof input.content !== "string") return undefined;
  const device = devicePath.slice("xd://".length);
  if (!WRITE_TOOL_RE.test(device) && !READ_TOOL_RE.test(device)) return undefined;
  try {
    const payload = JSON.parse(input.content) as Record<string, unknown>;
    return { payload, writeIntent: WRITE_TOOL_RE.test(device) };
  } catch {
    return undefined;
  }
}

function classifyGuardTarget(
  toolName: string,
  input: Record<string, unknown>,
): GuardTarget | undefined {
  if (LEAN_CTX_TOOL_RE.test(toolName) && WRITE_TOOL_RE.test(toolName)) {
    return { payload: input, writeIntent: true };
  }
  if (LEAN_CTX_TOOL_RE.test(toolName) && READ_TOOL_RE.test(toolName)) {
    return { payload: input, writeIntent: false };
  }
  if (LEAN_CTX_TOOL_RE.test(toolName) && CALL_DISPATCH_RE.test(toolName)) {
    return classifyCallTarget(input);
  }
  return classifyDeviceTarget(toolName, input);
}

function inRegion(paths: Set<string>, abs: string): boolean {
  for (const base of paths) {
    if (abs === base || abs.startsWith(`${base}/`)) return true;
  }
  return false;
}

function guardPaths(
  payload: Record<string, unknown>,
  root: string,
  region: { paths: Set<string>; failed: boolean },
  writeIntent: boolean,
): { block: true; reason: string } | undefined {
  const refs: PathRef[] = [];
  collectPaths(payload, root, refs);
  if (refs.length === 0) return undefined;
  const multiRoot = !isLinkedWorktree(root) && region.paths.size > 1;
  for (const ref of refs) {
    if (ref.relative && multiRoot) return { block: true, reason: RELATIVE_IN_WORKTREE_REPO_REASON };
    if (writeIntent && !inRegion(region.paths, ref.abs)) {
      return { block: true, reason: WRITE_OUTSIDE_SESSION_REASON };
    }
  }
  return undefined;
}

// Only refuses provable violations; every unexpected shape or error passes through.
export function leanCtxGuard(
  toolName: string,
  input: Record<string, unknown>,
  root: string,
): { block: true; reason: string } | undefined {
  try {
    const target = classifyGuardTarget(toolName, input);
    if (!target) return undefined;
    const region = writeRegion(root);
    if (region.failed) return undefined;
    return guardPaths(target.payload, root, region, target.writeIntent);
  } catch {
    return undefined;
  }
}

export const GLOB_REASON =
  "Use `mcp__lean_ctx_ctx_glob` instead of `glob` — respects .gitignore and matches faster.\n" +
  'fix: call `mcp__lean_ctx_ctx_glob` with {"pattern": "<glob>", "paths": ["<dir>"]}; ' +
  "if that tool is not mounted, `write` the same JSON to `xd://mcp__lean_ctx_ctx_glob`; agents with neither (tool-restricted subagents) fall back to native `read` on the directory.";
export const EDIT_REASON =
  "Use `mcp__lean_ctx_ctx_patch` instead of `edit` — anchored, hash-validated patches " +
  '(run `ctx_read` with mode="anchored" first). `ctx_patch` ops: set_line, replace_lines, ' +
  "insert_after, delete, replace_unique, replace_symbol, replace_all, create.\n" +
  'fix: one `mcp__lean_ctx_ctx_read` {"path": "<file>", "mode": "anchored"}, then one ' +
  '`mcp__lean_ctx_ctx_patch` {"path": "<file>", "op": "replace_unique", "old_text": …, "new_text": …}; ' +
  "if `ctx_patch` is not mounted, call `mcp__lean_ctx_ctx_call` " +
  '{"name":"ctx_patch","arguments":{...}} (or `write` that JSON to `xd://mcp__lean_ctx_ctx_call`). ' +
  "re-anchor on drift instead of retrying. If neither `ctx_patch` nor `ctx_call` is mounted and `xd://` writes are rejected, this agent cannot edit in-root files — stop and report to the parent instead of retrying bash workarounds.";
export const WRITE_REASON =
  "Use `mcp__lean_ctx_ctx_patch` (op: `create`) instead of `write` — anchored, hash-validated creation. " +
  "Throwaway files belong in an in-root `.tmp/` scratch dir, where native `write` is allowed.\n" +
  'fix: `mcp__lean_ctx_ctx_patch` {"path": "<file>", "op": "create", "new_text": …}; ' +
  "if `ctx_patch` is not mounted, call `mcp__lean_ctx_ctx_call` " +
  '{"name":"ctx_patch","arguments":{...}} (or `write` that JSON to `xd://mcp__lean_ctx_ctx_call`). ' +
  "scratch: native `write` into `./.tmp/<name>`. If neither `ctx_patch` nor `ctx_call` is mounted and `xd://` writes are rejected, this agent cannot create in-root files — stop and report to the parent instead of retrying bash workarounds.";
export const WRITE_OUTSIDE_REASON =
  "Native `write` is allowed only for in-root `.tmp/` scratch files. For files outside the project root " +
  "use the native `bash` tool or the project installer.\n" +
  "fix: scratch → in-root `./.tmp/<name>` via native `write`; out-of-root target → a repo script/installer step.";
export const SSH_WRITE_REASON =
  "`write` does not reach `ssh://` targets — remote writes are outside the in-repo write policy. " +
  "Remote changes need explicit user authorization (ask) or the project installer.";
export const SSH_EDIT_REASON =
  "`edit` does not reach `ssh://` targets — remote edits are outside the in-repo edit policy. " +
  "Remote changes need explicit user authorization (ask) or the project installer.";
export const EVAL_REASON =
  "The `eval` tool is disabled on this profile (config.yml `eval.py`/`eval.js` = false). For computation, " +
  "write a re-executable script under `.tmp/` with `write` (allowed there) and run it via bash: " +
  "`python .tmp/x.py` or `bun .tmp/x.ts`.";

export function globBlockReason(
  path: string,
  cwd: string = process.cwd(),
): { block: true; reason: string } | undefined {
  if (path && (isExempt(path) || isOutsideRoot(path, cwd))) return undefined;
  return { block: true, reason: GLOB_REASON };
}

export function editBlockReason(
  path: string,
  cwd: string = process.cwd(),
): { block: true; reason: string } | undefined {
  if (path && isGitMetaConfigPath(resolve(cwd, path))) {
    return { block: true, reason: GIT_META_WRITE_REASON };
  }
  // ssh is an internal scheme for reads, but edits must not bypass the write policy.
  if (path && /^ssh:/i.test(path)) return { block: true, reason: SSH_EDIT_REASON };
  // .tmp scratch files are owned by the native write/edit pair (see TMP_WRITE_BLOCK_REASON).
  if (path && isUnderTmpDir(path, cwd)) return undefined;
  if (path && EDIT_BLOCKED_EXT_RE.test(path)) return { block: true, reason: EDIT_REASON };
  if (path && (isExempt(path) || isOutsideRoot(path, cwd))) return undefined;
  return { block: true, reason: EDIT_REASON };
}

function isUnderTmpDir(path: string, cwd: string): boolean {
  const rel = relative(cwd, resolve(cwd, path));
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return false;
  return rel.split(/[\\/]/).includes(".tmp");
}

export function writeBlockReason(
  path: string,
  cwd: string = process.cwd(),
): { block: true; reason: string } | undefined {
  if (!path) return undefined;
  if (/^ssh:/i.test(path)) return { block: true, reason: SSH_WRITE_REASON };
  if (isGitMetaConfigPath(resolve(cwd, path)))
    return { block: true, reason: GIT_META_WRITE_REASON };
  if (isExempt(path)) return undefined;
  if (isUnderTmpDir(path, cwd)) return undefined;
  return {
    block: true,
    reason: isOutsideRoot(path, cwd) ? WRITE_OUTSIDE_REASON : WRITE_REASON,
  };
}

type ToolCallHookResult =
  { block: true; reason: string } | { input: Record<string, unknown> } | undefined;

function toolCallResult(
  toolName: string,
  input: Record<string, unknown>,
  root: string,
): ToolCallHookResult {
  const blocked = leanCtxGuard(toolName, input, root);
  if (blocked) return blocked;
  if (toolName === "glob") return globBlockReason(input.path ? String(input.path) : "", root);
  if (toolName === "edit") return editBlockReason(String(input.path ?? ""), root);
  if (toolName === "write") {
    const blocked = writeBlockReason(String(input.path ?? ""), root);
    if (blocked) return blocked;
  }
  if (toolName === "eval") return { block: true, reason: EVAL_REASON };
  return leanCtxPathRevision(toolName, input, root);
}

export default function (pi: HookAPI): void {
  pi.on("tool_call", (event, ctx) => {
    return toolCallResult(event.toolName, event.input as Record<string, unknown>, sessionRoot(ctx));
  });
}
