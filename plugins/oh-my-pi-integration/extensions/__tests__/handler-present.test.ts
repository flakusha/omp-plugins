/**
 * Tests for the ask-dialog timeout guard in `runAsk`: when the host ignores
 * the `timeout` option and the dialog promise never settles, the handler must
 * emit a warning notify and return instead of hanging.
 * @see extensions/commands/find-work/handler-present.ts
 */

// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 omp-plugins Contributors

import { describe, expect, jest, mock, test } from "bun:test";
import { runAsk } from "../commands/find-work/handler-present";
import { ASK_DIALOG_TIMEOUT_MS } from "../commands/find-work/keywords";

describe("runAsk ask-dialog timeout guard", () => {
  test("never-settling dialog: warning notify, clean return, no hang", async () => {
    // Fake timers so the 180s guard window elapses instantly.
    jest.useFakeTimers();
    const notified: Array<[string, string | undefined]> = [];
    const sendUserMessage = mock(() => Promise.resolve());
    const ctx = {
      cwd: process.cwd(),
      ui: {
        notify: (message: string, level?: string) => notified.push([message, level]),
        askDialog: () => new Promise<never>(() => {}),
      },
    };
    const pi = { sendUserMessage };

    try {
      const pending = runAsk(pi as never, ctx as never, process.cwd(), { worktrees: [] }, [], {
        mode: "ask",
      } as never);
      jest.advanceTimersByTime(ASK_DIALOG_TIMEOUT_MS);
      await pending;
    } finally {
      jest.useRealTimers();
    }

    expect(notified).toContainEqual(["find-work: ask dialog timed out", "warning"]);
    expect(sendUserMessage).not.toHaveBeenCalled();
  });
});
