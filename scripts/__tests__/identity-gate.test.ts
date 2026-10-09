// The .githooks identity gate is the last-line check on commit authorship:
// these tests drive the REAL POSIX sh files (identity-gate.sh sourced bare,
// pre-commit/commit-msg end to end) inside hermetic fixture repos, the same
// way gate-env.test.ts drives gate-env.sh. Fixture repos live under the
// repo's own .tmp/ scratch (never ~/.gitconfig); canonical identity is
// provided through GIT_CONFIG_GLOBAL pointing at a fixture file inside the
// test process — test isolation, not a shell-command identity override.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const HOOKS_DIR = join(import.meta.dir, "..", "..", ".githooks");
const IDENTITY_GATE_SH = join(HOOKS_DIR, "identity-gate.sh");
const PRE_COMMIT = join(HOOKS_DIR, "pre-commit");
const COMMIT_MSG = join(HOOKS_DIR, "commit-msg");

const CANON_NAME = "Fixture Human";
const CANON_EMAIL = "fixture-human@realcorp.example.org";

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function scratchRoot(): string {
  const root = join(process.cwd(), ".tmp");
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, "identity-gate-"));
  tempDirs.push(dir);
  return dir;
}

interface Fixture {
  dir: string;
  env: Record<string, string>;
}

/** A hermetic git repo whose canonical identity comes from a fixture gitconfig. */
function makeFixture(opts: { canonical: boolean; creds?: string }): Fixture {
  const dir = scratchRoot();
  const home = join(dir, "home");
  const repo = join(dir, "repo");
  mkdirSync(home, { recursive: true });
  mkdirSync(repo, { recursive: true });
  const gitconfig = join(dir, "gitconfig");
  writeFileSync(
    gitconfig,
    opts.canonical
      ? `[user]\n\tname = ${CANON_NAME}\n\temail = ${CANON_EMAIL}\n`
      : "[init]\n\tdefaultBranch = master\n",
  );
  if (opts.creds !== undefined) {
    // Stops the hook's walk-up from discovering the real repo credentials.
    writeFileSync(join(repo, ".credentials.env"), `ALLOWED_TRAILERS="${opts.creds}"\n`);
  }
  const spawnEnv: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: home,
    GIT_CONFIG_GLOBAL: gitconfig,
  };
  const init = Bun.spawnSync(["git", "init", "-q"], { cwd: repo, env: spawnEnv, stdout: "pipe" });
  if (init.exitCode !== 0) throw new Error(`git init failed: ${init.stderr}`);
  return { dir: repo, env: spawnEnv };
}

async function runSh(
  args: readonly string[],
  script: string,
  env: Record<string, string>,
  cwd?: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(["sh", "-c", script, "identity-gate-test", ...args], {
    cwd,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

/** Sources identity-gate.sh ($1) and calls one function with the given args. */
function callLib(
  fn: string,
  ...fargs: string[]
): Promise<{ code: number; stdout: string; stderr: string }> {
  const quoted = fargs.map((a) => `'${a.replaceAll("'", `'\\''`)}'`).join(" ");
  return runSh([IDENTITY_GATE_SH], `. "$1" && ${fn} ${quoted}; rc=$?; printf '\\nRC=%s\\n' "$rc"`, {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: tmpdir(),
  });
}

const IDENT = `${CANON_NAME} <${CANON_EMAIL}> 1700000000 +0100`;

describe("identity-gate.sh primitives", () => {
  test("placeholder heuristic flags repo-less noreply and example shapes", async () => {
    // Policy shapes, not identity claims: users.noreply addresses belong to
    // real GitHub accounts, so this heuristic is deliberately redeemable —
    // ALLOWED_TRAILERS consent keeps such TRAILERS (see the F1 precedence
    // tests), while the commit identity itself is never consentable.
    for (const email of [
      "gate@example.com",
      "test@test.org",
      "someone@users.noreply.github.com",
      "agent@realcorp.io",
      "dev@localhost",
      "noreply@somewhere.net",
    ]) {
      const r = await callLib("identity_is_fabrication", email);
      expect(r.stdout).toContain("RC=0");
    }
    for (const email of [CANON_EMAIL, "someone@realcorp.io", "k.fedotov@zenflak.dev"]) {
      const r = await callLib("identity_is_fabrication", email);
      expect(r.stdout).toContain("RC=1");
    }
  });

  test("identity_overrides lists seeded identity env, nothing when clean", async () => {
    const env = {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      GIT_AUTHOR_NAME: "x",
      GIT_COMMITTER_DATE: "2005-04-07T22:13:13",
      GIT_CONFIG_KEY_0: "user.name",
      GIT_CONFIG_VALUE_0: "x",
      EMAIL: "x@y.z",
      GIT_CONFIG_GLOBAL: "/dev/null",
    };
    const r = await runSh([IDENTITY_GATE_SH], `. "$1" && identity_overrides`, env);
    const names = r.stdout
      .split("\n")
      .filter((l) => l !== "")
      .sort();
    expect(names).toEqual([
      "EMAIL",
      "GIT_AUTHOR_NAME",
      "GIT_COMMITTER_DATE",
      "GIT_CONFIG_GLOBAL",
      "GIT_CONFIG_KEY_0",
      "GIT_CONFIG_VALUE_0",
    ]);
    const clean = await runSh([IDENTITY_GATE_SH], `. "$1" && identity_overrides`, {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
    });
    expect(clean.stdout.trim()).toBe("");
  });

  test("ident lines split into name and email", async () => {
    const email = await callLib("identity_ident_email", IDENT);
    expect(email.stdout.split("\n")[0]).toBe(CANON_EMAIL);
    const name = await callLib("identity_ident_name", IDENT);
    expect(name.stdout.split("\n")[0]).toBe(CANON_NAME);
  });

  test("ALLOWED_TRAILERS fragments consent a trailer line", async () => {
    const yes = await callLib(
      "identity_trailer_allowlisted",
      "Co-authored-by: Someone Else <someone@realcorp.io>",
      "realcorp.io, other.net",
    );
    expect(yes.stdout).toContain("RC=0");
    const no = await callLib(
      "identity_trailer_allowlisted",
      "Co-authored-by: Someone Else <someone@realcorp.io>",
      "other.net",
    );
    expect(no.stdout).toContain("RC=1");
    const empty = await callLib(
      "identity_trailer_allowlisted",
      "Co-authored-by: Someone Else <someone@realcorp.io>",
      "",
    );
    expect(empty.stdout).toContain("RC=1");
  });

  test("consent outranks the placeholder heuristic for trailers", async () => {
    const vendor = "Co-Authored-By: Claude Sonnet <noreply@anthropic.com>";
    const gh = "Co-authored-by: Alice <alice@users.noreply.github.com>";
    const cases: Array<[string, string, number]> = [
      [vendor, "anthropic.com", 0],
      [vendor, "", 1],
      [gh, "users.noreply.github.com", 0],
      [gh, "", 1],
    ];
    for (const [line, allow, rc] of cases) {
      const r = await callLib("identity_check_trailer", line, allow);
      expect(r.stdout).toContain(`RC=${rc}`);
    }
  });
});

describe("identity_check_commit (pre-commit policy matrix)", () => {
  test("canonical configured + clean env -> pass", async () => {
    const fx = makeFixture({ canonical: true });
    const r = await runSh(
      [IDENTITY_GATE_SH],
      `. "$1" && identity_check_commit; printf 'exit=%s\\n' "$?"`,
      fx.env,
      fx.dir,
    );
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("exit=0");
  });

  test("canonical configured + fabricated override -> fabrication FAIL wins (precedence)", async () => {
    const fx = makeFixture({ canonical: true });
    const r = await runSh(
      [IDENTITY_GATE_SH],
      `. "$1" && identity_check_commit; printf 'exit=%s\\n' "$?"`,
      { ...fx.env, GIT_AUTHOR_EMAIL: "gate@example.com" },
      fx.dir,
    );
    expect(r.stdout).toContain("exit=1");
    expect(r.stderr).toContain("placeholder");
    expect(r.stderr).toContain("GIT_AUTHOR_EMAIL");
  });

  test("canonical configured + author email override -> FAIL naming the source", async () => {
    const fx = makeFixture({ canonical: true });
    const r = await runSh(
      [IDENTITY_GATE_SH],
      `. "$1" && identity_check_commit; printf 'exit=%s\\n' "$?"`,
      { ...fx.env, GIT_AUTHOR_EMAIL: "other@realcorp.io" },
      fx.dir,
    );
    expect(r.stdout).toContain("exit=1");
    expect(r.stderr).toContain("author-email");
    expect(r.stderr).toContain("GIT_AUTHOR_EMAIL");
  });

  test("canonical configured + committer email override -> FAIL on the committer side", async () => {
    const fx = makeFixture({ canonical: true });
    const r = await runSh(
      [IDENTITY_GATE_SH],
      `. "$1" && identity_check_commit; printf 'exit=%s\\n' "$?"`,
      { ...fx.env, GIT_COMMITTER_EMAIL: "other@realcorp.io" },
      fx.dir,
    );
    expect(r.stdout).toContain("exit=1");
    expect(r.stderr).toContain("committer-email");
    expect(r.stderr).toContain("GIT_COMMITTER_EMAIL");
  });

  test("attribution policy: agent-tagged NAME variant of the canonical email -> FAIL", async () => {
    const fx = makeFixture({ canonical: true });
    const r = await runSh(
      [IDENTITY_GATE_SH],
      `. "$1" && identity_check_commit; printf 'exit=%s\\n' "$?"`,
      { ...fx.env, GIT_AUTHOR_NAME: `${CANON_NAME} (Agent)` },
      fx.dir,
    );
    expect(r.stdout).toContain("exit=1");
    expect(r.stderr).toContain("author-name");
    expect(r.stderr).toContain("GIT_AUTHOR_NAME");
  });

  test("EMAIL override on an identity-less repo fabricates the identity -> FAIL", async () => {
    // EMAIL is honoured by git only when user.email is unset — with a
    // canonical configured it is inert (config wins), so its effect window
    // is exactly the identity-less repo, where a placeholder is still a FAIL.
    const fx = makeFixture({ canonical: false });
    const r = await runSh(
      [IDENTITY_GATE_SH],
      `. "$1" && identity_check_commit; printf 'exit=%s\\n' "$?"`,
      { ...fx.env, GIT_AUTHOR_NAME: "Gate Keeper", EMAIL: "gate@example.com" },
      fx.dir,
    );
    expect(r.stdout).toContain("exit=1");
    expect(r.stderr).toContain("placeholder");
  });

  test("canonical absent -> WARN, never fail", async () => {
    const fx = makeFixture({ canonical: false });
    const r = await runSh(
      [IDENTITY_GATE_SH],
      `. "$1" && identity_check_commit; printf 'exit=%s\\n' "$?"`,
      fx.env,
      fx.dir,
    );
    expect(r.stdout).toContain("exit=0");
    expect(r.stderr).toContain("WARN");
  });

  test("fabricated identity without a canonical -> FAIL anyway", async () => {
    const fx = makeFixture({ canonical: false });
    const r = await runSh(
      [IDENTITY_GATE_SH],
      `. "$1" && identity_check_commit; printf 'exit=%s\\n' "$?"`,
      { ...fx.env, GIT_AUTHOR_NAME: "Gate Keeper", GIT_AUTHOR_EMAIL: "gate@example.com" },
      fx.dir,
    );
    expect(r.stdout).toContain("exit=1");
    expect(r.stderr).toContain("placeholder");
  });

  test("mismatch with only config-path overrides set reports them as suspects", async () => {
    // A pure config redirect moves canonical and resolved identity together
    // (both sides read the same stack), so a mismatch with GIT_CONFIG_GLOBAL/
    // PARAMETERS as the only visible overrides means the actual leak was
    // hook-invisible (e.g. a one-shot -c on the commit command). Stub `git
    // var` to force that divergence and assert the diagnostic names the
    // config-path suspects instead of claiming no override is visible.
    const fx = makeFixture({ canonical: true });
    const script = [
      '. "$1"',
      "git() {",
      '  case "$*" in',
      '    *"var GIT_AUTHOR_IDENT"*|*"var GIT_COMMITTER_IDENT"*)',
      '      printf "Other Person <other@realcorp.io> 1700000000 +0100\\n" ;;',
      "    *)",
      '      command git "$@" ;;',
      "  esac",
      "}",
      'identity_check_commit; printf "exit=%s\\n" "$?"',
    ].join("\n");
    const r = await runSh([IDENTITY_GATE_SH], script, fx.env, fx.dir);
    expect(r.stdout).toContain("exit=1");
    expect(r.stderr).toContain("config-path overrides");
    expect(r.stderr).toContain("GIT_CONFIG_GLOBAL");
    expect(r.stderr).not.toContain("GIT_AUTHOR_EMAIL");
  });
});

describe("pre-commit Step 0 wiring", () => {
  test("identity gate runs before the staged-files skip and blocks overrides", async () => {
    const fx = makeFixture({ canonical: true });
    // `"$@"` executes the hook path as $0, so its dirname-based HOOK_DIR works
    const pass = await runSh([PRE_COMMIT], `"$@"`, fx.env, fx.dir);
    expect(pass.code).toBe(0);
    expect(pass.stdout).toContain("PASS: identity");

    const fail = await runSh(
      [PRE_COMMIT],
      `"$@"`,
      { ...fx.env, GIT_AUTHOR_EMAIL: "gate@example.com" },
      fx.dir,
    );
    expect(fail.code).toBe(1);
    expect(fail.stdout).toContain("FAIL: identity");
    // blocked before the file-type skip: the message comes from Step 0
    expect(fail.stdout).toContain("commit-identity gate");
  });
});

describe("commit-msg trailer gate", () => {
  function writeMsg(fx: Fixture, body: string): string {
    const msg = join(fx.dir, ".git", "COMMIT_EDITMSG-TEST");
    writeFileSync(msg, body);
    return msg;
  }

  test("canonical co-author trailer passes; message untouched", async () => {
    const fx = makeFixture({ canonical: true, creds: "" });
    const msg = writeMsg(fx, `feat: x\n\nCo-authored-by: ${CANON_NAME} <${CANON_EMAIL}>\n`);
    const r = await runSh([COMMIT_MSG, msg], `"$@"`, fx.env, fx.dir);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");
  });

  test("non-canonical human-looking trailer -> FAIL (needs the user)", async () => {
    const fx = makeFixture({ canonical: true, creds: "" });
    const msg = writeMsg(fx, "feat: x\n\nCo-authored-by: Someone Else <someone@realcorp.io>\n");
    const r = await runSh([COMMIT_MSG, msg], `"$@"`, fx.env, fx.dir);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("does not match the repo-canonical identity");
  });

  test("ALLOWED_TRAILERS consent keeps a non-canonical trailer", async () => {
    const fx = makeFixture({ canonical: true, creds: "realcorp.io" });
    const msg = writeMsg(fx, "feat: x\n\nCo-authored-by: Someone Else <someone@realcorp.io>\n");
    const r = await runSh([COMMIT_MSG, msg], `"$@"`, fx.env, fx.dir);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("consented");
  });

  test("fabricated trailer email -> FAIL even without a canonical", async () => {
    const fx = makeFixture({ canonical: false, creds: "" });
    const msg = writeMsg(fx, "feat: x\n\nCo-authored-by: Gate Keeper <gate@example.com>\n");
    const r = await runSh([COMMIT_MSG, msg], `"$@"`, fx.env, fx.dir);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("placeholder identity");
  });

  test("no canonical -> WARN, pass", async () => {
    const fx = makeFixture({ canonical: false, creds: "" });
    const msg = writeMsg(fx, "feat: x\n\nCo-authored-by: Someone Else <someone@realcorp.io>\n");
    const r = await runSh([COMMIT_MSG, msg], `"$@"`, fx.env, fx.dir);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("WARN");
  });

  test("trailer under an identity override -> forged, FAIL", async () => {
    const fx = makeFixture({ canonical: true, creds: "" });
    const msg = writeMsg(fx, `feat: x\n\nCo-authored-by: ${CANON_NAME} <${CANON_EMAIL}>\n`);
    const r = await runSh(
      [COMMIT_MSG, msg],
      `"$@"`,
      { ...fx.env, GIT_AUTHOR_EMAIL: "gate@example.com" },
      fx.dir,
    );
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("overridden identity is forged");
  });

  test("LLM vendor denylist still strips + passes (existing behavior)", async () => {
    const fx = makeFixture({ canonical: true, creds: "" });
    const msg = writeMsg(fx, "feat: x\n\nCo-Authored-By: Claude Sonnet <noreply@anthropic.com>\n");
    const r = await runSh([COMMIT_MSG, msg], `"$@"`, fx.env, fx.dir);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("stripped 1 LLM Co-Authored-By trailer");
  });

  test("hallucinated escape sequence still rejects (existing behavior)", async () => {
    const fx = makeFixture({ canonical: true, creds: "" });
    const msg = writeMsg(fx, "feat: x\\n body escape\n");
    const r = await runSh([COMMIT_MSG, msg], `"$@"`, fx.env, fx.dir);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("literal");
  });

  test("consent beats placeholder: users.noreply co-author kept with consent", async () => {
    const fx = makeFixture({ canonical: true, creds: "users.noreply.github.com" });
    const msg = writeMsg(fx, "feat: x\n\nCo-authored-by: Alice <alice@users.noreply.github.com>\n");
    const r = await runSh([COMMIT_MSG, msg], `"$@"`, fx.env, fx.dir);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("kept consented trailer (ALLOWED_TRAILERS)");
  });

  test("same placeholder trailer without consent is refused", async () => {
    const fx = makeFixture({ canonical: true, creds: "" });
    const msg = writeMsg(fx, "feat: x\n\nCo-authored-by: Alice <alice@users.noreply.github.com>\n");
    const r = await runSh([COMMIT_MSG, msg], `"$@"`, fx.env, fx.dir);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("placeholder identity");
  });

  test("consented vendor noreply trailer survives denylist and placeholder checks", async () => {
    const fx = makeFixture({ canonical: true, creds: "noreply@anthropic.com" });
    const msg = writeMsg(fx, "feat: x\n\nCo-Authored-By: Claude Sonnet <noreply@anthropic.com>\n");
    const r = await runSh([COMMIT_MSG, msg], `"$@"`, fx.env, fx.dir);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("kept consented trailer (ALLOWED_TRAILERS)");
  });

  test("commit identity fabrication is never consentable", async () => {
    const fx = makeFixture({ canonical: true, creds: "example.com" });
    const r = await runSh(
      [IDENTITY_GATE_SH],
      `. "$1" && identity_check_commit; printf 'exit=%s\\n' "$?"`,
      { ...fx.env, GIT_AUTHOR_NAME: "Gate Keeper", GIT_AUTHOR_EMAIL: "gate@example.com" },
      fx.dir,
    );
    expect(r.stdout).toContain("exit=1");
    expect(r.stderr).toContain("placeholder");
  });
});

describe("commit-msg cross-repo drift pin", () => {
  // The omp-plugins header claims giwt's commit-message tooling, its
  // .githooks/commit-msg, and this copy "must not drift". Cosmetic drift
  // (message prefix, temp-file suffix, header text) previously crept in
  // undetected — pin whole-file byte-identity the same way giwt's
  // generators.test.ts pins identity-gate.sh/gate-env.sh to canonical bytes.
  // The giwt sibling repo sits beside the PRIMARY checkout, not beside this
  // file: the old `import.meta.dir/../../..` climb only landed beside it by
  // accident of depth in the primary checkout — from a `tree/<branch>` worktree
  // the same climb stays inside the repo and looks for `<repo>/tree/giwt`
  // (ENOENT). Resolve the primary repo root via git instead: from any
  // worktree, `git rev-parse --git-common-dir` names the shared primary .git,
  // whose parent is the directory holding the giwt sibling. GIWT_REPO_DIR
  // overrides for exotic layouts (sibling not adjacent to the primary .git).
  const GIWT_COMMIT_MSG = (() => {
    const override = process.env.GIWT_REPO_DIR;
    if (override) return join(override, ".githooks", "commit-msg");
    const { stdout } = Bun.spawnSync(["git", "rev-parse", "--git-common-dir"], {
      cwd: join(import.meta.dir, "..", ".."),
    });
    const commonDir = stdout.toString().trim();
    if (!commonDir) throw new Error("git rev-parse --git-common-dir returned nothing");
    // commonDir is the primary .git (relative ".git" in the primary checkout,
    // absolute from a worktree); the giwt sibling sits beside the repo root
    // that contains it, i.e. two levels up from the .git dir itself.
    return join(resolve(dirname(dirname(resolve(commonDir)))), "giwt", ".githooks", "commit-msg");
  })();

  test("omp-plugins and giwt copies are byte-identical", () => {
    expect(readFileSync(COMMIT_MSG, "utf8")).toBe(readFileSync(GIWT_COMMIT_MSG, "utf8"));
  });

  test("the reconciled copy carries the no-drift header claim", () => {
    expect(readFileSync(COMMIT_MSG, "utf8")).toContain("the three must not drift");
  });
});
