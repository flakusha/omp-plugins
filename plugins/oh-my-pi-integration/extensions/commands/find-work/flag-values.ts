/**
 * `/find-work` flag value application: the per-value-grammar appliers the
 * parser dispatches to (int / text / enum), split out of parse-args.ts to
 * stay under the file-size gate. Each helper classifies through the shared
 * flag spec table (`findWorkFlagSpecFor`) and returns the consumed token
 * count plus an optional usage error — slash-command args come from a
 * human, so a bad value must say what the flag expected.
 */

import { type FindWorkFlagSpec, findWorkFlagSpecFor, parseEnumFlagValue } from "./flags";
import type { FindWorkArgs } from "./types";

function isFlagToken(token: string): boolean {
  return findWorkFlagSpecFor(token) !== null;
}

/** `--max` / `--page`: positive-integer value flags; `error` set on a
 *  missing or invalid value. */
export function applyCountFlag(
  token: string,
  raw: string,
  slot: "max" | "page",
  args: FindWorkArgs,
): { consumed: number; error?: string } {
  const n = /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : 0;
  if (n <= 0) {
    return {
      consumed: raw === "" || raw.startsWith("-") ? 1 : 2,
      error: `'${token}' requires a positive integer — e.g. ${
        slot === "max" ? "--max 100" : "--page 20"
      }`,
    };
  }
  args[slot] = n;
  return { consumed: 2 };
}

/** `-s` / `-m`/`-d`/`--directive`: text-value flags. Consumes tokens until
 * the next flag token, so multi-word values need no quoting; flag values
 * are raw text (keywords inside a value are never applied). */
export function applyTextFlag(
  argv: string[],
  index: number,
  token: string,
  slot: "search" | "directive",
  args: FindWorkArgs,
): { consumed: number; error?: string } {
  const value: string[] = [];
  let next = index + 1;
  while (next < argv.length && !isFlagToken(argv[next] ?? "")) {
    value.push(argv[next] ?? "");
    next++;
  }
  if (value.length === 0) {
    return {
      consumed: 1,
      error: `'${token}' requires a value — e.g. ${
        slot === "search" ? "-s perf audit" : "-m fix the parser, tests first"
      }`,
    };
  }
  args[slot] = value.join(" ");
  return { consumed: next - index };
}

/** `--source` / `--priority`: enum-value flags validated against the spec
 * vocabulary (case-insensitive; canonical spelling kept). Unlike the
 * overwrite slots these ACCUMULATE: repeats collect values, deduped. */
export function applyEnumFlag(
  spec: FindWorkFlagSpec,
  raw: string,
  args: FindWorkArgs,
): { consumed: number; error?: string } {
  const value =
    raw === "" || raw.startsWith("-") ? null : parseEnumFlagValue(raw, spec.vocab ?? []);
  if (value === null) {
    return {
      consumed: raw === "" || raw.startsWith("-") ? 1 : 2,
      error: `'${spec.tokens[0]}' requires ${
        spec.slot === "source"
          ? `a roster source key — e.g. --source .plan (valid: ${spec.vocab?.join(", ")})`
          : "a P0-P6 priority — e.g. --priority P1"
      }`,
    };
  }
  // slot is "source" | "priority"; the args fields carry the plural names.
  const field = spec.slot === "source" ? "sources" : "priorities";
  const list = args[field] ?? [];
  if (!list.includes(value)) list.push(value);
  args[field] = list;
  return { consumed: 2 };
}
