import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { evasionReason, GIT_META_WRITE_REASON } from "../harness-evasion-guard";
import defaultHook, {
  EDIT_REASON,
  EVAL_REASON,
  editBlockReason,
  GLOB_REASON,
  globBlockReason,
  leanCtxPathRevision,
  RELATIVE_IN_WORKTREE_REPO_REASON,
  SSH_EDIT_REASON,
  SSH_WRITE_REASON,
  sessionRoot,
  WRITE_OUTSIDE_REASON,
  WRITE_OUTSIDE_SESSION_REASON,
  WRITE_REASON,
  writeBlockReason,
} from "../lean-ctx-native-reroute";

// Resource contract: every temp dir is per-test (mkdtempSync) and released in
// afterEach; INSIDE_* fixtures are read-only repo paths — parallel-safe under
// `bun test` file/worker parallelism.

const INSIDE_FILE = resolve(process.cwd(), "package.json");
const INSIDE_ROOT = process.cwd();

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("globBlockReason", () => {
  test("blocks in-root globs toward ctx_glob", () => {
    expect(globBlockReason(INSIDE_FILE)).toEqual({ block: true, reason: GLOB_REASON });
    expect(globBlockReason("src")).toEqual({ block: true, reason: GLOB_REASON });
    // repo-root glob (empty path) is in-root too
    expect(globBlockReason("")).toEqual({ block: true, reason: GLOB_REASON });
  });

  test("exempts outside-root paths and internal URIs (native glob fallback)", () => {
    const dir = mkdtempSync(join(tmpdir(), "lean-ctx-reroute-"));
    tempDirs.push(dir);
    expect(globBlockReason(dir)).toBeUndefined();
    expect(globBlockReason("memory://abc")).toBeUndefined();
  });
});

describe("editBlockReason", () => {
  test("blocks in-root source edits toward ctx_patch", () => {
    expect(editBlockReason(INSIDE_FILE)).toEqual({ block: true, reason: EDIT_REASON });
    expect(editBlockReason(join(INSIDE_ROOT, "a.ts"))).toEqual({
      block: true,
      reason: EDIT_REASON,
    });
    // missing path still nudges toward the anchored flow
    expect(editBlockReason("")).toEqual({ block: true, reason: EDIT_REASON });
  });

  test("keeps exemptions: outside root, internal schemes, non-code files", () => {
    expect(editBlockReason(join(tmpdir(), "outside.txt"))).toBeUndefined();
    expect(editBlockReason("memory://abc")).toBeUndefined();
    expect(editBlockReason(join(INSIDE_ROOT, "logo.png"))).toBeUndefined();
  });

  test("blocks ssh:// edit targets before the internal-scheme exemption", () => {
    expect(editBlockReason("ssh://host/etc/hosts")).toEqual({
      block: true,
      reason: SSH_EDIT_REASON,
    });
    expect(editBlockReason("SSH://host/tmp/x")).toEqual({ block: true, reason: SSH_EDIT_REASON });
  });

  test("blocks text formats removed from the shared edit exemption list", () => {
    for (const name of ["logo.svg", "notebook.ipynb", "data.db"]) {
      expect(editBlockReason(join(INSIDE_ROOT, name))).toEqual({
        block: true,
        reason: EDIT_REASON,
      });
    }
    // other tools keep the binary/document exemption
    expect(writeBlockReason(join(INSIDE_ROOT, "logo.svg"))).toBeUndefined();
    expect(globBlockReason(join(INSIDE_ROOT, "logo.svg"))).toBeUndefined();
  });

  test("allows partial edits of in-root .tmp scratch files", () => {
    expect(editBlockReason(join(INSIDE_ROOT, ".tmp", "x.txt"))).toBeUndefined();
    expect(editBlockReason(join(INSIDE_ROOT, "pkg", ".tmp", "x.txt"))).toBeUndefined();
    expect(editBlockReason(join(INSIDE_ROOT, ".tmp", "x.svg"))).toBeUndefined();
    expect(editBlockReason(join(INSIDE_ROOT, ".tmp", "..", "x.txt"))).toEqual({
      block: true,
      reason: EDIT_REASON,
    });
  });

  test("blocks .git/config outright (repo identity is canonical, not rerouted)", () => {
    expect(editBlockReason(join(INSIDE_ROOT, ".git", "config"))).toEqual({
      block: true,
      reason: GIT_META_WRITE_REASON,
    });
    expect(editBlockReason(join(INSIDE_ROOT, ".git", "config.lock"))).toEqual({
      block: true,
      reason: GIT_META_WRITE_REASON,
    });
    // other .git metadata is not a config target — normal reroute applies
    expect(editBlockReason(join(INSIDE_ROOT, ".git", "HEAD"))).toEqual({
      block: true,
      reason: EDIT_REASON,
    });
  });
});

describe("writeBlockReason", () => {
  test("blocks in-root non-scratch creation toward ctx_patch", () => {
    expect(writeBlockReason(INSIDE_FILE)).toEqual({ block: true, reason: WRITE_REASON });
    expect(writeBlockReason(join(INSIDE_ROOT, "a.ts"))).toEqual({
      block: true,
      reason: WRITE_REASON,
    });
    // traversal out of the scratch dir resolves back to a non-scratch root file
    expect(writeBlockReason(join(INSIDE_ROOT, ".tmp", "..", "escape.txt"))).toEqual({
      block: true,
      reason: WRITE_REASON,
    });
  });

  test("allows in-root .tmp scratch files at any depth", () => {
    expect(writeBlockReason(join(INSIDE_ROOT, ".tmp", "probe.txt"))).toBeUndefined();
    expect(writeBlockReason(join(INSIDE_ROOT, "pkg", ".tmp", "probe.txt"))).toBeUndefined();
    expect(writeBlockReason(join(INSIDE_ROOT, "pkg", "sub", ".tmp", "probe.txt"))).toBeUndefined();
    expect(writeBlockReason(join(INSIDE_ROOT, ".tmp", "nested", "probe.txt"))).toBeUndefined();
  });

  test("blocks writes outside the project root", () => {
    expect(writeBlockReason(join(tmpdir(), "outside.txt"))).toEqual({
      block: true,
      reason: WRITE_OUTSIDE_REASON,
    });
  });

  test("blocks .git/config outright (repo identity is canonical, not rerouted)", () => {
    expect(writeBlockReason(join(INSIDE_ROOT, ".git", "config"))).toEqual({
      block: true,
      reason: GIT_META_WRITE_REASON,
    });
    expect(writeBlockReason(join(INSIDE_ROOT, "sub", ".git", "config"))).toEqual({
      block: true,
      reason: GIT_META_WRITE_REASON,
    });
    // .git/hooks scripts are not config targets — normal reroute applies
    expect(writeBlockReason(join(INSIDE_ROOT, ".git", "hooks", "pre-commit"))).toEqual({
      block: true,
      reason: WRITE_REASON,
    });
  });

  test("keeps exemptions: internal schemes, binary/doc extensions, empty path", () => {
    expect(writeBlockReason(join(INSIDE_ROOT, "logo.png"))).toBeUndefined();
    expect(writeBlockReason("memory://abc")).toBeUndefined();
    expect(writeBlockReason("")).toBeUndefined();
  });

  test("blocks ssh:// targets (remote writes are outside the in-repo policy)", () => {
    expect(writeBlockReason("ssh://host/etc/hosts")).toEqual({
      block: true,
      reason: SSH_WRITE_REASON,
    });
    expect(writeBlockReason("SSH://host/tmp/x")).toEqual({
      block: true,
      reason: SSH_WRITE_REASON,
    });
  });

  test("keeps xd:// dispatch and local:// plan artifacts sanctioned", () => {
    expect(writeBlockReason("xd://security_scan")).toBeUndefined();
    expect(writeBlockReason("local://my-feature-plan.md")).toBeUndefined();
  });
});

describe("default hook wiring", () => {
  test("routes glob/edit/write tool calls through the block-reason helpers", () => {
    const hooks = new FakeHooks();
    (defaultHook as unknown as (pi: FakeHooks) => void)(hooks);
    const handler = hooks.handler;
    if (!handler) throw new Error("hook handler not registered");
    const call = (toolName: string, input: Record<string, unknown>, cwd = INSIDE_ROOT) =>
      handler({ toolName, input }, { cwd });

    expect(call("glob", { path: "src" })).toEqual({ block: true, reason: GLOB_REASON });
    expect(call("glob", {})).toEqual({ block: true, reason: GLOB_REASON });
    expect(call("edit", { path: INSIDE_FILE })).toEqual({ block: true, reason: EDIT_REASON });
    expect(call("edit", {})).toEqual({ block: true, reason: EDIT_REASON });
    expect(call("write", { path: INSIDE_FILE })).toEqual({ block: true, reason: WRITE_REASON });
    expect(call("write", { path: join(INSIDE_ROOT, ".tmp", "x.txt") })).toBeUndefined();
    expect(call("eval", { language: "py" })).toEqual({ block: true, reason: EVAL_REASON });
    expect(call("eval", {})).toEqual({ block: true, reason: EVAL_REASON });
    // xd:// device dispatch and local:// plan artifacts stay sanctioned
    expect(call("write", { path: "xd://security_scan" })).toBeUndefined();
    expect(call("write", { path: "local://plan.md" })).toBeUndefined();

    // read/grep are out of the hook's scope (native stays sanctioned);
    // unrelated tools pass through untouched
    expect(call("read", { path: INSIDE_FILE })).toBeUndefined();
    expect(call("grep", { path: "src" })).toBeUndefined();
    expect(call("bash", { command: "ls" })).toBeUndefined();
    expect(call("read", {})).toBeUndefined();
  });

  test("uses ctx.cwd as the root after a worktree cwd change", () => {
    // Non-repo tmp root: the region guard fails open there, so path revision alone is exercised.
    const dir = mkdtempSync(join(tmpdir(), "lean-ctx-reroute-cwd-"));
    tempDirs.push(dir);
    const hooks = new FakeHooks();
    (defaultHook as unknown as (pi: FakeHooks) => void)(hooks);
    const handler = hooks.handler;
    if (!handler) throw new Error("hook handler not registered");

    // Same absolute path: in-root under the session cwd, outside-root after a /wt move.
    expect(
      handler({ toolName: "edit", input: { path: INSIDE_FILE } }, { cwd: INSIDE_ROOT }),
    ).toEqual({
      block: true,
      reason: EDIT_REASON,
    });
    expect(
      handler({ toolName: "edit", input: { path: INSIDE_FILE } }, { cwd: dir }),
    ).toBeUndefined();
    expect(handler({ toolName: "write", input: { path: INSIDE_FILE } }, { cwd: dir })).toEqual({
      block: true,
      reason: WRITE_OUTSIDE_REASON,
    });
    expect(
      handler({ toolName: "edit", input: { path: join(dir, ".tmp", "x.txt") } }, { cwd: dir }),
    ).toBeUndefined();
    // relative paths and ctx_patch revisions follow ctx.cwd too
    expect(
      handler({ toolName: "mcp__lean_ctx_ctx_read", input: { path: "src/a.ts" } }, { cwd: dir }),
    ).toEqual({ input: { path: join(dir, "src/a.ts") } });
  });
});

describe("leanCtxPathRevision", () => {
  const cwd = "/work/tree";

  test("resolves relative ctx_* paths against the live cwd", () => {
    expect(leanCtxPathRevision("mcp__lean_ctx_ctx_read", { path: "src/a.ts" }, cwd)).toEqual({
      input: { path: "/work/tree/src/a.ts" },
    });
    expect(
      leanCtxPathRevision(
        "mcp__lean_ctx_ctx_search",
        {
          path: "src",
          paths: ["docs", "/absolute"],
          file: "x.ts",
          file_path: "y.ts",
          cwd: ".",
        },
        cwd,
      ),
    ).toEqual({
      input: {
        path: "/work/tree/src",
        paths: ["/work/tree/docs", "/absolute"],
        file: "/work/tree/x.ts",
        file_path: "/work/tree/y.ts",
        cwd: "/work/tree",
      },
    });
  });

  test("leaves absolute paths, URIs and non-leanCtx tools untouched", () => {
    expect(
      leanCtxPathRevision("mcp__lean_ctx_ctx_read", { path: "/abs/a.ts" }, cwd),
    ).toBeUndefined();
    expect(
      leanCtxPathRevision("mcp__lean_ctx_ctx_read", { path: "local://plan.md" }, cwd),
    ).toBeUndefined();
    expect(leanCtxPathRevision("read", { path: "src/a.ts" }, cwd)).toBeUndefined();
    expect(leanCtxPathRevision("mcp__other_ctx", { path: "src/a.ts" }, cwd)).toBeUndefined();
  });

  test("rewrites nested ctx_call args and xd:// dispatch payloads", () => {
    expect(
      leanCtxPathRevision(
        "mcp__lean_ctx_ctx_call",
        { name: "ctx_patch", arguments: { ops: [{ path: "a.ts" }, { path: "/abs/b.ts" }] } },
        cwd,
      ),
    ).toEqual({
      input: {
        name: "ctx_patch",
        arguments: { ops: [{ path: "/work/tree/a.ts" }, { path: "/abs/b.ts" }] },
      },
    });
    const content = JSON.stringify({ path: "src/a.ts", mode: "anchored" });
    expect(
      leanCtxPathRevision("write", { path: "xd://mcp__lean_ctx_ctx_read", content }, cwd),
    ).toEqual({
      input: {
        path: "xd://mcp__lean_ctx_ctx_read",
        content: JSON.stringify({ path: "/work/tree/src/a.ts", mode: "anchored" }),
      },
    });
  });
});

describe("subagent fallback hints", () => {
  test("glob hint names native read fallback for tool-restricted agents", () => {
    expect(GLOB_REASON).toContain("native `read` on the directory");
    expect(GLOB_REASON).toContain("xd://mcp__lean_ctx_ctx_glob");
  });

  test("edit/write hints name ctx_call fallback and restricted-agent escape", () => {
    for (const reason of [EDIT_REASON, WRITE_REASON]) {
      expect(reason).toContain("mcp__lean_ctx_ctx_call");
      expect(reason).toContain("report to the parent");
    }
  });

  test("evasion TOOL_FIX names native/xd fallbacks", () => {
    expect(evasionReason("cd x && cat package.json")).toContain("native `read` for any path");
    expect(evasionReason("cd x && sed -i s/a/b/ f")).toContain("xd://mcp__lean_ctx_ctx_call");
  });
});

describe("worktree region guard", () => {
  const run = (cwd: string, args: string[]) => Bun.spawnSync(args, { cwd });

  function makeRepo(withWorktree: boolean): { repo: string; wt: string } {
    const repo = mkdtempSync(join(tmpdir(), "lean-ctx-guard-repo-"));
    tempDirs.push(repo);
    run(repo, ["git", "init", "-q"]);
    run(repo, ["git", "config", "user.email", "guard@test"]);
    run(repo, ["git", "config", "user.name", "guard"]);
    run(repo, ["git", "commit", "--allow-empty", "-q", "-m", "init"]);
    const wt = join(repo, "linked-wt");
    if (withWorktree) {
      const added = run(repo, ["git", "worktree", "add", "-q", wt, "HEAD"]);
      if (added.exitCode !== 0) throw new Error(`git worktree add failed: ${added.stderr}`);
    }
    return { repo, wt };
  }

  function handlerFor() {
    const hooks = new FakeHooks();
    (defaultHook as unknown as (pi: FakeHooks) => void)(hooks);
    const handler = hooks.handler;
    if (!handler) throw new Error("hook handler not registered");
    return (toolName: string, input: Record<string, unknown>, cwd: string) =>
      handler({ toolName, input }, { cwd });
  }

  test("1: relative ctx_patch create in a worktree-bearing repo is refused", () => {
    const { repo } = makeRepo(true);
    const call = handlerFor();
    expect(
      call("mcp__lean_ctx_ctx_patch", { path: "src/a.ts", op: "create", new_text: "x" }, repo),
    ).toEqual({
      block: true,
      reason: RELATIVE_IN_WORKTREE_REPO_REASON,
    });
  });

  test("2: absolute path inside the linked worktree is allowed and revised", () => {
    const { repo, wt } = makeRepo(true);
    const call = handlerFor();
    const target = join(wt, "src", "a.ts");
    // already absolute: allowed (guard passes) and unchanged by revision
    expect(
      call("mcp__lean_ctx_ctx_patch", { path: target, op: "create", new_text: "x" }, repo),
    ).toBeUndefined();
  });

  test("3: absolute ctx_patch outside root and all worktrees is refused", () => {
    const { repo } = makeRepo(true);
    const outside = mkdtempSync(join(tmpdir(), "lean-ctx-guard-outside-"));
    tempDirs.push(outside);
    const call = handlerFor();
    expect(
      call(
        "mcp__lean_ctx_ctx_patch",
        { path: join(outside, "x.ts"), op: "create", new_text: "x" },
        repo,
      ),
    ).toEqual({ block: true, reason: WRITE_OUTSIDE_SESSION_REASON });
  });

  test("4: repo with no linked worktrees keeps relative in-root ctx_patch allowed", () => {
    const { repo } = makeRepo(false);
    const call = handlerFor();
    expect(
      call("mcp__lean_ctx_ctx_patch", { path: "src/a.ts", op: "create", new_text: "x" }, repo),
    ).toEqual({
      input: { path: join(repo, "src/a.ts"), op: "create", new_text: "x" },
    });
  });

  test("5: OMP_SESSION_WORKTREE resolves relative writes into the worktree and refuses main-checkout writes", () => {
    const { repo, wt } = makeRepo(true);
    const call = handlerFor();
    const prev = process.env.OMP_SESSION_WORKTREE;
    process.env.OMP_SESSION_WORKTREE = wt;
    try {
      expect(
        call("mcp__lean_ctx_ctx_patch", { path: "src/a.ts", op: "create", new_text: "x" }, repo),
      ).toEqual({
        input: { path: join(wt, "src/a.ts"), op: "create", new_text: "x" },
      });
      expect(
        call(
          "mcp__lean_ctx_ctx_patch",
          { path: join(repo, "src/b.ts"), op: "create", new_text: "x" },
          repo,
        ),
      ).toEqual({
        block: true,
        reason: WRITE_OUTSIDE_SESSION_REASON,
      });
    } finally {
      if (prev === undefined) delete process.env.OMP_SESSION_WORKTREE;
      else process.env.OMP_SESSION_WORKTREE = prev;
    }
  });

  test("6: relative ctx_read is refused in a worktree-bearing repo; absolute reads pass", () => {
    const { repo } = makeRepo(true);
    const call = handlerFor();
    expect(call("mcp__lean_ctx_ctx_read", { path: "src/a.ts", mode: "anchored" }, repo)).toEqual({
      block: true,
      reason: RELATIVE_IN_WORKTREE_REPO_REASON,
    });
    expect(
      call("mcp__lean_ctx_ctx_read", { path: join(repo, "src/a.ts"), mode: "anchored" }, repo),
    ).toBeUndefined();
  });

  test("7: guard fails open when the worktree probe throws", () => {
    const { repo } = makeRepo(true);
    const call = handlerFor();
    const prev = Bun.spawnSync;
    Bun.spawnSync = (() => {
      throw new Error("probe failure");
    }) as typeof Bun.spawnSync;
    try {
      expect(
        call("mcp__lean_ctx_ctx_patch", { path: "src/a.ts", op: "create", new_text: "x" }, repo),
      ).toEqual({
        input: { path: join(repo, "src/a.ts"), op: "create", new_text: "x" },
      });
    } finally {
      Bun.spawnSync = prev;
    }
  });

  test("8: nested xd:// ctx_patch dispatch with a relative path gets the same refusal", () => {
    const { repo } = makeRepo(true);
    const call = handlerFor();
    const content = JSON.stringify({ path: "src/a.ts", op: "create", new_text: "x" });
    expect(call("write", { path: "xd://mcp__lean_ctx_ctx_patch", content }, repo)).toEqual({
      block: true,
      reason: RELATIVE_IN_WORKTREE_REPO_REASON,
    });
  });

  test("9: ctx_call dispatching ctx_write outside the region is refused", () => {
    const { repo } = makeRepo(true);
    const outside = mkdtempSync(join(tmpdir(), "lean-ctx-guard-outside2-"));
    tempDirs.push(outside);
    const call = handlerFor();
    expect(
      call(
        "mcp__lean_ctx_ctx_call",
        { name: "ctx_write", arguments: { path: join(outside, "x.ts"), new_text: "x" } },
        repo,
      ),
    ).toEqual({ block: true, reason: WRITE_OUTSIDE_SESSION_REASON });
  });

  test("sessionRoot prefers an absolute OMP_SESSION_WORKTREE and ignores a relative one", () => {
    const prev = process.env.OMP_SESSION_WORKTREE;
    process.env.OMP_SESSION_WORKTREE = "/somewhere/wt";
    try {
      expect(sessionRoot({ cwd: "/elsewhere" })).toBe("/somewhere/wt");
      process.env.OMP_SESSION_WORKTREE = "relative/wt";
      expect(sessionRoot({ cwd: "/elsewhere" })).toBe("/elsewhere");
    } finally {
      if (prev === undefined) delete process.env.OMP_SESSION_WORKTREE;
      else process.env.OMP_SESSION_WORKTREE = prev;
    }
  });
});

class FakeHooks {
  handler:
    | ((
        event: { toolName: string; input: Record<string, unknown> },
        ctx: { cwd: string },
      ) => unknown)
    | undefined;
  on(_event: string, handler: typeof FakeHooks.prototype.handler): void {
    this.handler = handler;
  }
}
