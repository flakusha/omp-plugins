import { describe, expect, test } from "bun:test";
import type { ToolCallEvent } from "@oh-my-pi/pi-coding-agent";
import {
  buildClassificationPrompt,
  type ClassifiableSpawn,
  parseVerdict,
  shouldRouteSpawn,
  stashTaskInput,
  takePendingText,
} from "../plugin/load-spread";

describe("load-spread", () => {
  test("shouldRouteSpawn routes role-derived, pattern-less, and model-less agents", () => {
    const roleDerived: ClassifiableSpawn = {
      agent: "reviewer",
      modelRole: "task",
      patterns: ["zai/glm-5.3"],
      assignment: "fix typo",
    };
    const modelLess: ClassifiableSpawn = {
      agent: "task",
      patterns: ["zai/glm-5.3"],
      assignment: "fix typo",
    };
    const patternless: ClassifiableSpawn = { agent: "task", patterns: [], assignment: "fix typo" };
    const explicit: ClassifiableSpawn = {
      agent: "scout",
      patterns: ["zai/glm-5.3"],
      assignment: "fix typo",
    };
    expect(shouldRouteSpawn(roleDerived)).toBe(true);
    expect(shouldRouteSpawn(modelLess)).toBe(true);
    expect(shouldRouteSpawn(patternless)).toBe(true);
    expect(shouldRouteSpawn(explicit)).toBe(false);
  });

  test("stashTaskInput maps text by tool call and item index, not FIFO", () => {
    const call = (toolCallId: string, input: Record<string, unknown>): ToolCallEvent => ({
      type: "tool_call",
      toolCallId,
      toolName: "task",
      input,
    });
    stashTaskInput(
      call("t1", {
        tasks: [{ task: "first" }, { task: "   " }, { task: "third", solutionSpace: "open" }],
      }),
    );
    stashTaskInput(call("t2", { tasks: [{ task: "other call" }] }));
    stashTaskInput(call("t3", {}));
    stashTaskInput({ type: "tool_call", toolCallId: "t4", toolName: "bash", input: {} });
    // Out-of-order spawns still resolve their own entry.
    expect(takePendingText("t1", 2)).toEqual({ assignment: "third", solutionSpace: "open" });
    expect(takePendingText("t1", 0)).toEqual({ assignment: "first" });
    expect(takePendingText("t1", 1)).toBeUndefined();
    expect(takePendingText("t1", 2)).toBeUndefined();
    expect(takePendingText("t2", 0)).toEqual({ assignment: "other call" });
    expect(takePendingText("missing", 0)).toBeUndefined();
    expect(takePendingText(undefined, 0)).toBeUndefined();
  });

  test("parseVerdict accepts only an affirmative light first token", () => {
    expect(parseVerdict("LIGHT")).toBe("light");
    expect(parseVerdict("  light because single file ")).toBe("light");
    expect(parseVerdict("HEAVY")).toBeUndefined();
    expect(parseVerdict("")).toBeUndefined();
  });

  test("buildClassificationPrompt truncates long assignments and includes the hint", () => {
    const prompt = buildClassificationPrompt({
      assignment: "x".repeat(5000),
      solutionSpace: "one fix: rename",
    });
    expect(prompt).toContain("Open-endedness hint: one fix: rename");
    expect(prompt.length).toBeLessThan(3000);
    expect(prompt.endsWith("…")).toBe(true);
  });
});
