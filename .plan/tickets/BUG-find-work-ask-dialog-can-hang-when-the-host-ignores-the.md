<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- SPDX-FileCopyrightText: 2026 omp-plugins Contributors -->

# BUG: find-work ask dialog can hang when the host ignores the timeout option

**Status:** Done
**Priority:** medium
**Effort:** Small
**Tags:** find-work, ux

**Summary:**

`runAsk` (`extensions/commands/find-work/handler-present.ts:51-53`) passes `timeout: ASK_DIALOG_TIMEOUT_MS` (180s) to `ctx.ui.askDialog` but awaits the raw promise — if the host silently ignores the option, the handler blocks forever with no notify and no fallback.

**Context:**

```ts
// handler-present.ts:51-53
const result = await ctx.ui.askDialog(buildAskQuestions(labeled, page), {
  timeout: ASK_DIALOG_TIMEOUT_MS,
});
// undefined → "cancelled" notify exists (:54-57), but a never-settling promise never reaches it
```

**Acceptance Criteria:**

- [ ] The dialog wait is bounded independently of host behavior (`Promise.race` + timeout)
- [ ] On timeout the user gets a warning notify and the handler returns (no hang)
- [ ] Test pins the timeout path with a never-settling dialog stub


git issue: 034ccd0
