import { describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { main as checkCoverageMain, emitCoverageJson, summarizeLcov } from "../check-coverage";
import { main as checkNoConsoleMain } from "../check-no-console";
import { main as checkRegexSafetyMain } from "../check-regex-safety";
import { main as checkRulesSyncMain } from "../check-rules-sync";
import { main as checkShipmentMain } from "../check-shipment";
import * as spawnRuntime from "../spawn-timeout";

// In-process main() invocations: spawned subprocesses never credit the
// suite's lcov, so the only way the gate flows themselves count toward
// coverage is to run them here. check-coverage's own main() spawns the test
// suite — under the coverage gate's nested run (OMP_COVERAGE_CHILD=1) that
// would recurse, so it is skipped there.

describe("checker main() flows (in-process coverage)", () => {
  test("check-shipment passes on the repo", async () => {
    expect(await checkShipmentMain()).toBe(0);
  }, 30000);

  test("check-rules-sync passes on the repo", async () => {
    expect(await checkRulesSyncMain([])).toBe(0);
  }, 30000);

  test("check-no-console passes on the repo", async () => {
    expect(await checkNoConsoleMain()).toBe(0);
  }, 30000);

  test("check-regex-safety passes on the repo", async () => {
    expect(await checkRegexSafetyMain()).toBe(0);
  }, 30000);
});

describe("check-coverage main() usage", () => {
  // No spawn: arg parsing returns before the suite is launched, so this stays
  // unguarded and still runs inside the coverage child's own suite run.
  test("rejects unknown flags with usage", async () => {
    expect(await checkCoverageMain(["--wat"])).toBe(2);
  });

  // Resource contract: owns the process.stderr.write spy; restored in finally.
  test("reports usage on stderr after a valid --min in text mode", async () => {
    const writes: string[] = [];
    const spy = spyOn(process.stderr, "write").mockImplementation((...args: unknown[]) => {
      writes.push(args.map(String).join(" "));
      return true;
    });
    try {
      expect(await checkCoverageMain(["--min=50", "--wat"])).toBe(2);
    } finally {
      spy.mockRestore();
    }
    expect(writes.join("")).toContain("usage: check-coverage [--min=<pct>]");
  });

  // Resource contract: owns the console.log spy via captureJson; restored in its finally.
  test("keeps the parsed minimum in the JSON usage error", async () => {
    const { value, payload } = await captureJson(() =>
      checkCoverageMain(["--min=50", "--wat", "--json"]),
    );
    expect(value).toBe(2);
    expect(payload.ok).toBe(false);
    expect(payload.min).toBe(50);
    expect(payload.error).toBe("usage: check-coverage [--min=<pct>] [--json]");
  });
});

// Every failure leg below stubs spawnWithTimeout through the namespace import,
// so no child suite is spawned: these run inside the coverage child and credit
// lcov. Real fs is used except where lcov text must be forced.
describe("check-coverage main() injected failures (in-process)", () => {
  const timeout: spawnRuntime.SpawnTimedOut = {
    ok: false,
    gate: "gate-under-test",
    timeoutMs: 123,
    elapsedMs: 130,
    pid: 4242,
  };
  const completed: spawnRuntime.SpawnCompleted = { ok: true, code: 0, stdout: "", stderr: "" };

  function captureStderr(run: () => Promise<number>): { value: number; text: string } {
    const writes: string[] = [];
    const spy = spyOn(process.stderr, "write").mockImplementation((...args: unknown[]) => {
      writes.push(args.map(String).join(" "));
      return true;
    });
    return (async () => {
      try {
        return { value: await run(), text: writes.join("") };
      } finally {
        spy.mockRestore();
      }
    })();
  }

  test("spawn timeout reports the gate budget on stderr and exits 1", async () => {
    const spawn = spyOn(spawnRuntime, "spawnWithTimeout").mockResolvedValue(timeout);
    try {
      const { value, text } = await captureStderr(() => checkCoverageMain([]));
      expect(value).toBe(1);
      expect(text).toContain("gate 'gate-under-test' exceeded its 123ms budget");
    } finally {
      spawn.mockRestore();
    }
  });

  test("spawn timeout in --json mode emits one failure object", async () => {
    const spawn = spyOn(spawnRuntime, "spawnWithTimeout").mockResolvedValue(timeout);
    try {
      const { value, payload } = await captureJson(() => checkCoverageMain(["--json"]));
      expect(value).toBe(1);
      expect(payload.ok).toBe(false);
      expect(payload.min).toBe(93);
      expect(String(payload.error)).toContain("exceeded its 123ms budget");
    } finally {
      spawn.mockRestore();
    }
  });

  test("non-zero suite exit reports the code and child output on stderr", async () => {
    const spawn = spyOn(spawnRuntime, "spawnWithTimeout").mockResolvedValue({
      ok: true,
      code: 7,
      stdout: "STDOUT-BODY",
      stderr: "STDERR-BODY",
    });
    try {
      const { value, text } = await captureStderr(() => checkCoverageMain([]));
      expect(value).toBe(1);
      expect(text).toContain("ERROR: test suite failed (exit 7); coverage gate not evaluated");
      expect(text).toContain("STDOUT-BODY");
      expect(text).toContain("STDERR-BODY");
    } finally {
      spawn.mockRestore();
    }
  });

  test("non-zero suite exit in --json mode reports the error object", async () => {
    const spawn = spyOn(spawnRuntime, "spawnWithTimeout").mockResolvedValue({
      ok: true,
      code: 9,
      stdout: "",
      stderr: "",
    });
    try {
      const { value, payload } = await captureJson(() => checkCoverageMain(["--json"]));
      expect(value).toBe(1);
      expect(payload).toEqual({
        ok: false,
        min: 93,
        error: "ERROR: test suite failed (exit 9); coverage gate not evaluated",
      });
    } finally {
      spawn.mockRestore();
    }
  });

  test("missing lcov.info reports its path and exits 1", async () => {
    const spawn = spyOn(spawnRuntime, "spawnWithTimeout").mockResolvedValue(completed);
    try {
      const { value, text } = await captureStderr(() => checkCoverageMain([]));
      expect(value).toBe(1);
      expect(text).toMatch(/ERROR: no lcov\.info produced at .*coverage-check-/);
    } finally {
      spawn.mockRestore();
    }
  });

  test("empty lcov records are rejected before coverage evaluation", async () => {
    const spawn = spyOn(spawnRuntime, "spawnWithTimeout").mockResolvedValue(completed);
    const read = spyOn(fs, "readFileSync").mockImplementation(() => "TN:\nend_of_record\n");
    try {
      const { value, text } = await captureStderr(() => checkCoverageMain([]));
      expect(value).toBe(1);
      expect(text).toContain("ERROR: lcov.info contained no coverage records");
    } finally {
      read.mockRestore();
      spawn.mockRestore();
    }
  });

  test("--json mode evaluates a valid lcov and returns its coverage payload", async () => {
    const spawn = spyOn(spawnRuntime, "spawnWithTimeout").mockResolvedValue(completed);
    const read = spyOn(fs, "readFileSync").mockImplementation(
      () => "SF:src/a.ts\nDA:1,1\nLF:1\nLH:1\nend_of_record\n",
    );
    try {
      const { value, payload } = await captureJson(() => checkCoverageMain(["--json"]));
      expect(value).toBe(0);
      expect(payload.ok).toBe(true);
      expect(payload.min).toBe(93);
      expect(payload.globalPct).toBe(100);
      expect(payload.files).toBe(1);
      expect(payload.worst).toEqual([]);
    } finally {
      read.mockRestore();
      spawn.mockRestore();
    }
  });
});

describe("check-regex-safety main() injected failure", () => {
  const boom = (): never => {
    throw new Error("probe failure");
  };

  test("reports scan failures on stderr and exits 1", async () => {
    const read = spyOn(fs, "readdirSync").mockImplementation(boom);
    const errors: string[] = [];
    const spy = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    });
    try {
      expect(await checkRegexSafetyMain([])).toBe(1);
    } finally {
      spy.mockRestore();
      read.mockRestore();
    }
    expect(errors.join("")).toContain("ERROR: regex safety check failed: probe failure");
  });

  test("reports scan failures as a JSON error object", async () => {
    const read = spyOn(fs, "readdirSync").mockImplementation(boom);
    try {
      const { value, payload } = await captureJson(() => checkRegexSafetyMain(["--json"]));
      expect(value).toBe(1);
      expect(payload).toEqual({
        ok: false,
        checked: 0,
        errors: [],
        warnings: 0,
        error: "ERROR: regex safety check failed: probe failure",
      });
    } finally {
      read.mockRestore();
    }
  });
});

// verify's only test execution is the coverage gate's spawned run, so this
// spawning gate test would never run anywhere if left unguarded. Keeping the
// skip means the one suite execution verify performs is the one that runs it.
const describeGate = describe.skipIf(process.env.OMP_COVERAGE_CHILD === "1");

describeGate("check-coverage main() gate", () => {
  // One full-suite spawn per test: each leg's budget (240s) strictly dominates
  // the spawned gate's own internal cap (DEFAULT_TIMEOUT_MS = 120s), so the
  // outer per-test timeout can never decide the outcome — the assertion is
  // settled by the gate's exit code, deterministically, even under CI-grade
  // CPU contention (the combined legs were observed at ~45s isolated and once
  // tripped the old shared 120s budget under load).
  test("passes under a permissive minimum", async () => {
    expect(await checkCoverageMain(["--min=0"])).toBe(0);
  }, 240_000);

  test("fails under an impossible minimum", async () => {
    expect(await checkCoverageMain(["--min=100"])).toBe(1);
  }, 240_000);
});

async function captureJson<T>(
  run: () => T | Promise<T>,
): Promise<{ value: T; payload: Record<string, unknown> }> {
  const logs: string[] = [];
  const spy = spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  });
  try {
    const value = await run();
    expect(logs).toHaveLength(1);
    return { value, payload: JSON.parse(logs[0]!) };
  } finally {
    spy.mockRestore();
  }
}

describe("checker --json output", () => {
  test("check-rules-sync emits one JSON object with ok on the repo", async () => {
    const { value, payload } = await captureJson(() => checkRulesSyncMain(["--json"]));
    expect(value).toBe(0);
    expect(payload.ok).toBe(true);
    expect(payload.failures).toEqual([]);
  }, 30000);

  test("check-regex-safety emits one JSON object with ok on the repo", async () => {
    const { value, payload } = await captureJson(() => checkRegexSafetyMain(["--json"]));
    expect(value).toBe(0);
    expect(payload.ok).toBe(true);
    expect(payload.errors).toEqual([]);
  }, 30000);

  // Spawn-free: this is the exact payload main() prints in JSON mode; another
  // full-suite spawn would double the coverage gate's runtime.
  test("check-coverage JSON ok tracks the coverage minimum", async () => {
    const summary = summarizeLcov("SF:src/a.ts\nDA:1,1\nLF:1\nLH:1\nend_of_record\n");
    const pass = await captureJson(() => emitCoverageJson(summary, 50));
    expect(pass.payload.ok).toBe(true);
    const fail = await captureJson(() => emitCoverageJson(summary, 101));
    expect(fail.payload.ok).toBe(false);
  });

  test("check-coverage --json keeps exit 2 for usage errors", async () => {
    const { value, payload } = await captureJson(() => checkCoverageMain(["--wat", "--json"]));
    expect(value).toBe(2);
    expect(payload.ok).toBe(false);
  });
});
