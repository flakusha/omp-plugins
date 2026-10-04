/**
 * `/find-work` backlog-tier priority source: loop-lore's .plan encodes the
 * P0–P6+ ladder by TIER PLACEMENT — which `backlog/priority-*.md` file (and
 * which `## P<n>` section inside it) lists a ticket — rather than per-ticket
 * labels. This module flattens those tier files into
 * Record<ticketId, priority> so planTickets() can rank tickets without
 * requiring label annotations on all 2,888 files.
 *
 * Parse contract (mirrors the real files):
 * - Only `priority-<something>.md` files are read (the `priority.md` index
 *   holds prose/status, not tier tables). Files are visited in sorted order;
 *   FIRST mapping wins, so a ticket promoted into priority-p0-p2.md keeps
 *   its P0 even when priority-p3-p5.md still mentions it in a cross-ref.
 * - Tier context comes from `##`-`####` headings carrying a `P<n>` / `P<n>.m`
 *   token (sub-tiers like P1.5 / P2-A / P0-P2 round down to the integer
 *   part). Prose outside headings never changes the tier.
 * - Ticket refs are backticked-or-bare `<KIND>-<slug>.md` filenames
 *   (TASK-/BUG-/FEAT-/EPIC-/WIRE-/AUX-); the `.md`-less basename is the key,
 *   matching planTickets() ids.
 * - Failure-tolerant by design: unreadable dir/files yield a partial or
 *   empty map — callers fall back to labels, then DEFAULT_PRIORITY.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** `## P2 — ...` / `### P2-Reconcile ...` / `#### P0-P2 visibility ...` — integer part wins. */
export const TIER_HEADING_RE = /^#{2,4}\s.*?\bP(\d)(?:\.\d+)?(?:[-\s+—:)|]|$)/;
/** `TASK-chat-feature-encryption-key-rotation.md` (backticks optional). */
export const TIER_TICKET_REF_RE = /\b((?:TASK|BUG|FEAT|EPIC|WIRE|AUX)-[A-Za-z0-9][\w.-]*?)\.md\b/g;

/**
 * Map each ticket mentioned in `backlog/priority-*.md` tier files to its
 * tier's priority (`P0`..`P6`). Empty record when the dir is missing or
 * nothing parses — never throws.
 */
export function buildTierPriorityMap(backlogDir: string): Record<string, string> {
  const map: Record<string, string> = {};
  let files: string[];
  try {
    files = readdirSync(backlogDir)
      .filter((f) => /^priority-.+\.md$/.test(f))
      .sort();
  } catch {
    return map;
  }
  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(join(backlogDir, file), "utf8");
    } catch {
      continue;
    }
    mapTierFile(map, text);
  }
  return map;
}

/** Fold one tier file's text into `map`; first mention per ticket wins. */
function mapTierFile(map: Record<string, string>, text: string): void {
  let tier: string | null = null;
  for (const line of text.split("\n")) {
    const heading = TIER_HEADING_RE.exec(line);
    if (heading?.[1] !== undefined) tier = heading[1];
    if (tier === null) continue;
    for (const m of line.matchAll(TIER_TICKET_REF_RE)) {
      const id = m[1] ?? "";
      if (map[id] === undefined) map[id] = `P${tier}`;
    }
  }
}
