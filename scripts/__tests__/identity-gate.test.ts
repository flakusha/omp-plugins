// The .githooks identity gate is the last-line check on commit authorship:
// these tests drive the REAL POSIX sh files (identity-gate.sh sourced bare,
// pre-commit/commit-msg end to end) inside hermetic fixture repos, the same
// way gate-env.test.ts drives gate-env.sh. Fixture repos live under the
// repo's own .tmp/ scratch (never ~/.gitconfig); canonical identity is
// provided through GIT_CONFIG_GLOBAL pointing at a fixture file inside the
// test process — test isolation, not a shell-command identity override.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
  test("fabrication patterns catch agent placeholders only", async () => {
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
});
