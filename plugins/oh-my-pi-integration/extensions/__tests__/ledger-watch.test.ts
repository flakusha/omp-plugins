import { afterEach, describe, expect, test } from "bun:test";
import type { FSWatcher } from "node:fs";
import { mkdirSync, mkdtempSync, rmSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_LEDGER_ENTRIES } from "../receipt/giwt-bridge";
import {
  __setWatchFnForTests,
  activeLedgerWatcher,
  createLedgerWatcher,
  installDefaultLedgerWatcher,
  type LedgerWatcher,
  stopDefaultLedgerWatcher,
} from "../receipt/ledger-watch";
import { carryReceipt } from "../receipt/receipt";
import { resolveGiwtConfig } from "../util/giwt-config";

const DEBOUNCE_MS = 40;
const POLL_MS = 25;

let watcher: LedgerWatcher | undefined;
let tmpDir: string | undefined;

afterEach(() => {
  watcher?.stop();
  watcher = undefined;
  stopDefaultLedgerWatcher();
  __setWatchFnForTests(watch);
  if (tmpDir !== undefined) {
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
    tmpDir = undefined;
  }
});

/** Fresh tmp dir with a tree/ layout holding the ledger file. */
function makeTree(): { dir: string; ledgerPath: string } {
  const dir = mkdtempSync(join(tmpdir(), "omp-ledger-watch-"));
  tmpDir = dir;
  const tree = join(dir, "tree");
  mkdirSync(tree, { recursive: true });
  const ledgerPath = join(tree, ".ledger.jsonl");
  writeFileSync(ledgerPath, "");
  return { dir, ledgerPath };
}

/** Deterministic wait: poll `probe` until truthy, capped at `timeoutMs`. */
async function until(probe: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!probe()) {
    if (Date.now() > deadline) throw new Error("until() timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

function v1Line(n: number): string {
  return (
    JSON.stringify({
      v: 1,
      ts: `2026-10-03T10:${String(n).padStart(2, "0")}:00Z`,
      pid: 42,
      cmd: "run",
      branch: "main",
      msg: `m${n}`,
    }) + "\n"
  );
}

describe("createLedgerWatcher", () => {
  test("coalesces rapid writes into one onChange batch", async () => {
    const { ledgerPath } = makeTree();
    watcher = createLedgerWatcher([ledgerPath], { debounceMs: DEBOUNCE_MS, pollMs: POLL_MS });
    watcher.start();

    const batches: string[][] = [];
    watcher.onChange((batch, repo) => {
      batches.push(batch.map((r) => r.msg));
      expect(repo).toBe(join(tmpDir!, "tree"));
    });

    for (let i = 0; i < 5; i++) writeFileSync(ledgerPath, v1Line(i), { flag: "a" });
    await until(() => batches.length > 0);
    await new Promise((r) => setTimeout(r, DEBOUNCE_MS * 3));

    expect(batches).toHaveLength(1);
    expect(batches[0]).toEqual(["m0", "m1", "m2", "m3", "m4"]);
    // v1 records normalized to the v2 view on read
    expect(watcher.snapshot()[0]).toMatchObject({
      v: 2,
      state: "observed",
      agent: "pid:42",
      seq: 0,
      msg: "m4",
    });
  });

  test("rewrite (shorter file) resets offset and re-delivers", async () => {
    const { ledgerPath } = makeTree();
    writeFileSync(ledgerPath, v1Line(0) + v1Line(1) + v1Line(2), { flag: "a" });
    watcher = createLedgerWatcher([ledgerPath], { debounceMs: DEBOUNCE_MS, pollMs: POLL_MS });
    watcher.start();
    expect(watcher.snapshot()).toHaveLength(3);

    const batches: string[][] = [];
    watcher.onChange((batch) => batches.push(batch.map((r) => r.msg)));

    // Prune to a single record — size < offset forces a full re-read.
    writeFileSync(ledgerPath, v1Line(9));
    await until(() => batches.length > 0);

    expect(batches[0]).toEqual(["m9"]);
    expect(watcher.snapshot().map((r) => r.msg)).toEqual(["m9"]);
  });

  test("falls back to polling when fs.watch fails and still delivers", async () => {
    const { ledgerPath } = makeTree();
    // Force one arm failure via the test-only watch seam (spyOn on node:fs
    // module namespace is unreliable under bun's ESM interop).
    let calls = 0;
    const realWatch = watch;
    __setWatchFnForTests(((...args: Parameters<typeof watch>) => {
      calls += 1;
      if (calls === 1) throw new Error("ENOSPC: no watch descriptors");
      return realWatch(...args);
    }) as typeof watch);

    watcher = createLedgerWatcher([ledgerPath], { debounceMs: DEBOUNCE_MS, pollMs: POLL_MS });
    watcher.start();
    expect(calls).toBe(1); // arm failed once

    const batches: string[][] = [];
    watcher.onChange((batch) => batches.push(batch.map((r) => r.msg)));

    writeFileSync(ledgerPath, v1Line(0), { flag: "a" });
    await until(() => batches.length > 0);
    expect(batches[0]).toEqual(["m0"]);
  });

  test("snapshot stays bounded at MAX_LEDGER_ENTRIES", async () => {
    const { ledgerPath } = makeTree();
    watcher = createLedgerWatcher([ledgerPath], { debounceMs: DEBOUNCE_MS, pollMs: POLL_MS });
    watcher.start();

    // One burst of 40 appends: the cache must not retain more than the cap.
    const lines = Array.from({ length: 40 }, (_, i) => v1Line(i)).join("");
    writeFileSync(ledgerPath, lines, { flag: "a" });
    await until(() => watcher!.snapshot().length === MAX_LEDGER_ENTRIES);

    const snap = watcher.snapshot();
    expect(snap).toHaveLength(MAX_LEDGER_ENTRIES);
    // Newest-first: of m0..m39 only the newest 30 survive (m10..m39).
    expect(snap[0].msg).toBe("m39");
    expect(snap[MAX_LEDGER_ENTRIES - 1].msg).toBe("m10");
  });

  test("stop() halts delivery and clears timers", async () => {
    const { ledgerPath } = makeTree();
    watcher = createLedgerWatcher([ledgerPath], { debounceMs: DEBOUNCE_MS, pollMs: POLL_MS });
    watcher.start();

    let deliveries = 0;
    watcher.onChange(() => (deliveries += 1));

    watcher.stop();
    watcher.stop(); // idempotent
    writeFileSync(ledgerPath, v1Line(0), { flag: "a" });
    await new Promise((r) => setTimeout(r, DEBOUNCE_MS * 4));
    expect(deliveries).toBe(0);

    // start() after stop() works again
    watcher.start();
    writeFileSync(ledgerPath, v1Line(1), { flag: "a" });
    await until(() => deliveries > 0);
    expect(deliveries).toBe(1);
  });
});

describe("record normalization", () => {
  test("parses v2 records with error payload and skips unrecognizable lines", async () => {
    const { ledgerPath } = makeTree();
    watcher = createLedgerWatcher([ledgerPath], { debounceMs: DEBOUNCE_MS, pollMs: POLL_MS });
    watcher.start();

    const lines = [
      JSON.stringify({
        v: 2,
        ts: "2026-10-03T11:00:00Z",
        pid: 7,
        cmd: "run",
        branch: "dev",
        msg: "v2ok",
        agent: "tester",
        state: "finished",
        seq: 3,
        error: { message: "boom", code: "E42", gates: ["gate-a", 5, "gate-b"] },
      }),
      JSON.stringify({ v: 2, ts: "x", msg: "no-agent" }), // invalid v2 → skipped
      JSON.stringify({ v: 3, ts: "x", msg: "future" }), // unknown version → skipped
      JSON.stringify({ v: 1, ts: "x", msg: "no-pid" }), // v1 without pid → skipped
      "not-json-at-all",
    ];
    writeFileSync(ledgerPath, lines.join("\n") + "\n");

    const batches: string[][] = [];
    watcher.onChange((batch) => batches.push(batch.map((r) => r.msg)));
    await until(() => batches.length > 0);

    expect(batches[0]).toEqual(["v2ok"]);
    const rec = watcher.snapshot()[0];
    expect(rec).toMatchObject({ agent: "tester", state: "finished", seq: 3 });
    expect(rec.error).toEqual({ message: "boom", code: "E42", gates: ["gate-a", "gate-b"] });
  });

  test("recovers when the ledger file is deleted and recreated", async () => {
    const { ledgerPath } = makeTree();
    watcher = createLedgerWatcher([ledgerPath], { debounceMs: DEBOUNCE_MS, pollMs: POLL_MS });
    watcher.start();

    writeFileSync(ledgerPath, v1Line(0), { flag: "a" });
    await until(() => watcher!.snapshot().length > 0);

    // Delete: the unlink event reads a missing file (stat/read both throw).
    rmSync(ledgerPath);
    await new Promise((r) => setTimeout(r, DEBOUNCE_MS * 2));

    const batches: string[][] = [];
    watcher.onChange((batch) => batches.push(batch.map((r) => r.msg)));
    writeFileSync(ledgerPath, v1Line(7));
    await until(() => batches.length > 0);

    expect(batches[0]).toEqual(["m7"]);
    expect(watcher.snapshot().map((r) => r.msg)).toEqual(["m7"]);
  });

  test("watcher error event falls back to polling and re-arms fs.watch", async () => {
    const { ledgerPath } = makeTree();
    let armCalls = 0;
    let failOnce: ((err: Error) => void) | undefined;
    const realWatch = watch;
    __setWatchFnForTests(((...args: Parameters<typeof watch>) => {
      armCalls += 1;
      if (armCalls === 1) {
        // Fake handle: capture the "error" listener, dispatch nothing yet.
        const fake = {
          on: (event: string, cb: (err: Error) => void) => {
            if (event === "error") failOnce = cb;
          },
          close: () => {},
        };
        return fake as unknown as FSWatcher;
      }
      return realWatch(...args);
    }) as typeof watch);

    watcher = createLedgerWatcher([ledgerPath], { debounceMs: DEBOUNCE_MS, pollMs: POLL_MS });
    watcher.start();
    expect(armCalls).toBe(1);
    expect(failOnce).toBeDefined();

    // Runtime watcher failure (e.g. ENOSPC) → poll fallback.
    failOnce!(new Error("ENOSPC"));

    const batches: string[][] = [];
    watcher.onChange((batch) => batches.push(batch.map((r) => r.msg)));
    writeFileSync(ledgerPath, v1Line(0), { flag: "a" });
    await until(() => batches.length > 0);
    expect(batches[0]).toEqual(["m0"]);

    // Successful poll re-arms the real fs.watch.
    await until(() => armCalls >= 2);
  });
});

describe("readGiwtFooter watcher integration", () => {
  /** makeTree + a `.tmp/giwt` marker so resolveGiwtConfig reports available. */
  function makeGiwtTree(): string {
    const { dir } = makeTree();
    mkdirSync(join(dir, ".tmp", "giwt"), { recursive: true });
    return dir;
  }

  test("carryReceipt serves the watcher snapshot (GL ids, observed state)", async () => {
    const dir = makeGiwtTree();
    const ledgerPath = join(dir, "tree", ".ledger.jsonl");
    writeFileSync(ledgerPath, v1Line(1) + v1Line(2));
    installDefaultLedgerWatcher(dir);
    try {
      const out = await carryReceipt(dir, {});
      expect(out).toBeDefined();
      const content = out!.message.content;
      expect(content).toContain("[giwt ledger]");
      expect(content).toContain("GL-01 [10-03 10:02] [main] run: m2");
      expect(content).toContain("GL-02");
    } finally {
      stopDefaultLedgerWatcher();
    }
  });

  test("carryReceipt falls back to readGiwtLedger without an active watcher", async () => {
    const dir = makeGiwtTree();
    writeFileSync(join(dir, "tree", ".ledger.jsonl"), v1Line(5));
    stopDefaultLedgerWatcher(); // ensure the fallback arm
    const out = await carryReceipt(dir, {});
    expect(out).toBeDefined();
    expect(out!.message.content).toContain("[giwt ledger]");
    expect(out!.message.content).toContain("run: m5");
  });

  test("watcher and read paths render an identical footer for the same ledger", async () => {
    const dir = makeGiwtTree();
    const ledgerPath = join(dir, "tree", ".ledger.jsonl");
    // 50 records: the read path caps at 30 and renders `…(18 more)`; the
    // watcher path must pin to exactly the same lines.
    writeFileSync(ledgerPath, Array.from({ length: 50 }, (_, i) => v1Line(i)).join(""));

    const giwtSection = (content: string) => content.slice(content.indexOf("[giwt ledger]"));

    stopDefaultLedgerWatcher(); // read path: one-shot file read
    const viaRead = await carryReceipt(dir, {});
    expect(viaRead).toBeDefined();
    expect(giwtSection(viaRead!.message.content)).toContain("…(18 more)");

    installDefaultLedgerWatcher(dir); // watcher path: cached snapshot
    try {
      const viaWatcher = await carryReceipt(dir, {});
      expect(viaWatcher).toBeDefined();
      expect(giwtSection(viaWatcher!.message.content)).toBe(giwtSection(viaRead!.message.content));
    } finally {
      stopDefaultLedgerWatcher();
    }
  });

  test("carryReceipt ignores a watcher whose path differs from the session ledger", async () => {
    // Watcher installed for repo A…
    const a = makeGiwtTree();
    writeFileSync(join(a, "tree", ".ledger.jsonl"), v1Line(1));
    installDefaultLedgerWatcher(a);
    try {
      // …while the session cwd is repo B with its own ledger: the stale
      // watcher's snapshot must not be served; B reads its own file.
      const b = makeGiwtTree();
      writeFileSync(join(b, "tree", ".ledger.jsonl"), v1Line(9));
      const out = await carryReceipt(b, {});
      expect(out).toBeDefined();
      expect(out!.message.content).toContain("run: m9");
      expect(out!.message.content).not.toContain("run: m1");
    } finally {
      stopDefaultLedgerWatcher();
    }
  });
});

describe("default watcher install", () => {
  test("installDefaultLedgerWatcher resolves via resolveGiwtLedgerPath or returns undefined", () => {
    // Hermetic: a tmp dir WITHOUT tree/ never resolves — no install.
    stopDefaultLedgerWatcher();
    const bare = mkdtempSync(join(tmpdir(), "omp-ledger-watch-"));
    try {
      expect(installDefaultLedgerWatcher(bare)).toBeUndefined();
      expect(activeLedgerWatcher()).toBeUndefined();
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }

    // A tree layout with a ledger resolves and installs a singleton.
    const { dir } = makeTree();
    const w = installDefaultLedgerWatcher(dir);
    try {
      expect(w).toBeDefined();
      expect(activeLedgerWatcher()).toBe(w);
      expect(installDefaultLedgerWatcher(dir)).toBe(w); // singleton
    } finally {
      stopDefaultLedgerWatcher();
      w?.stop();
    }
    expect(activeLedgerWatcher()).toBeUndefined();
  });

  test("watcher path equals resolveGiwtConfig ledgerPath under paths.tree override", () => {
    stopDefaultLedgerWatcher();
    const dir = mkdtempSync(join(tmpdir(), "omp-ledger-watch-"));
    try {
      mkdirSync(join(dir, "custom-tree"), { recursive: true });
      mkdirSync(join(dir, ".tmp", "giwt"), { recursive: true });
      writeFileSync(join(dir, "giwt.toml"), '[paths]\ntree = "custom-tree"\n');
      writeFileSync(join(dir, "custom-tree", ".ledger.jsonl"), "");
      const w = installDefaultLedgerWatcher(dir);
      try {
        expect(w).toBeDefined();
        expect(w!.paths[0]).toBe(resolveGiwtConfig(dir).ledgerPath);
        expect(w!.paths[0]).toBe(join(dir, "custom-tree", ".ledger.jsonl"));
        expect(activeLedgerWatcher()).toBe(w);
      } finally {
        stopDefaultLedgerWatcher();
        w?.stop();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
