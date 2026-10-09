/**
 * `/find-work` roster sources backed by repo state: the receipt ledger
 * (giwt job entries) and `.plan/*.md` tickets/epics/backlog files.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ReceiptDoc, ReceiptEntry } from "../../receipt/receipt";
import { DEFAULT_STATE, parseReceipt } from "../../receipt/receipt";
import { KEY_RE, normalizeKey, unquote } from "../../receipt/receipt-parse";
import { resolveGiwtConfig, resolvePlanDir } from "../../util/giwt-config";
import { readPlanLabels } from "../../util/plan-frontmatter";
import { classifyKind, classifyPriority, domainOf, kindFromReceiptId } from "./classify";
import {
  ARTIFACT_STALE_DAYS,
  DEFAULT_PRIORITY,
  HEADING_RE,
  PLAN_EPIC_HEADER_RE,
  STATUS_DONE_RE,
  STATUS_LINE_RE,
  UPSTREAM_HEADER_RE,
  VERIFIED_AT_RE,
} from "./keywords";
import { buildTierPriorityMap } from "./priority-tiers";
import type { TicketKind, WorkTicket } from "./types";

/**
 * Value of the entry's first `key =` line inside the ledger, unquoted.
 * With `entry`, the scan is scoped to that entry's block — required when two
 * entries share a firstKey (duplicate `[[issue]]` labels) so each keeps its
 * own value as the title instead of the first block's.
 */
function receiptEntryTitle(doc: ReceiptDoc, firstKey: string, entry?: ReceiptEntry): string {
  const normalizedFirstKey = normalizeKey(firstKey);
  const from = entry?.start ?? 0;
  const to = entry?.end ?? doc.lines.length - 1;
  for (let i = from; i <= to; i++) {
    const m = KEY_RE.exec(doc.lines[i] ?? "");
    if (m?.[1] && normalizeKey(m[1]) === normalizedFirstKey) {
      const raw = m[2] ?? "";
      const unquoted = unquote(raw).trim();
      if (unquoted) return unquoted;
    }
  }
  return firstKey;
}

/**
 * Unique roster id for an issue entry: `issue-<firstKey>`, then `-2`, `-3`, …
 * on collision — issue firstKeys are short labels (`tooling`), not unique ids.
 * `used` holds every job id plus already-assigned issue ids.
 */
function issueEntryId(firstKey: string, used: Set<string>): string {
  const base = `issue-${firstKey}`;
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  used.add(id);
  return id;
}

/**
 * Open (non-finished) ledger jobs become receipt tickets; open `[[issue]]`
 * entries surface as bug tickets (issue rows record observed defects, and the
 * roster's downstream kind filters already understand `bug`). Issue ids are
 * derived (`issue-<firstKey>`, `-2`… on collision) because issue firstKeys
 * are labels, not ids — `used` is seeded with every job id first so a derived
 * id never shadows a job's raw id, regardless of document order.
 */
export function receiptTickets(root: string): WorkTicket[] {
  const path = resolveGiwtConfig(root).receiptPath;
  if (!existsSync(path)) return [];
  const doc = parseReceipt(readFileSync(path, "utf8"));
  const used = new Set(
    doc.entries.flatMap((e) => (e.table === "job" && e.firstKey ? [e.firstKey] : [])),
  );
  const tickets: WorkTicket[] = [];
  for (const entry of doc.entries) {
    if (!entry.firstKey) continue;
    const state = (entry.state ?? DEFAULT_STATE).trim();
    if (entry.table === "job") {
      if (state.toLowerCase() === "finished") continue;
      const title = receiptEntryTitle(doc, entry.firstKey);
      tickets.push({
        id: entry.firstKey,
        title,
        source: "receipt",
        kind: kindFromReceiptId(entry.firstKey),
        priority: DEFAULT_PRIORITY,
        domain: "receipt",
      });
    } else {
      // Terminal issues (done/postponed/finished/… via the shared
      // STATUS_DONE_RE vocabulary) are not work; open ones are.
      if (STATUS_DONE_RE.test(state)) continue;
      tickets.push({
        id: issueEntryId(entry.firstKey, used),
        title: receiptEntryTitle(doc, entry.firstKey, entry),
        source: "receipt",
        kind: "bug",
        priority: DEFAULT_PRIORITY,
        domain: "receipt",
      });
    }
  }
  return tickets;
}

const PLAN_DIRS: Array<{ dir: "tickets" | "epics" | "backlog"; kind: TicketKind }> = [
  { dir: "tickets", kind: "task" },
  { dir: "epics", kind: "epic" },
  { dir: "backlog", kind: "task" },
];

/**
 * Effective timestamp (ms) of a `.plan` artifact: a `verified-at: <ISO>`
 * line within the first 20 lines when parseable, else file mtime.
 * Failure-tolerant: an invalid ISO marker falls back to mtime.
 */
function planEffectiveMs(lines: string[], mtimeMs: number): number {
  const verifiedLine = lines.slice(0, 20).find((line) => VERIFIED_AT_RE.test(line));
  const verifiedMs = Date.parse(VERIFIED_AT_RE.exec(verifiedLine ?? "")?.[1] ?? "");
  return Number.isNaN(verifiedMs) ? mtimeMs : verifiedMs;
}

/** Parse one `.plan/*.md` file into a ticket, or null when done/stale/unreadable. */
function planFileTicket(
  abs: string,
  file: string,
  dir: string,
  kind: TicketKind,
  tierPriority: Record<string, string>,
): WorkTicket | null {
  const path = join(abs, file);
  let text: string;
  let mtimeMs: number;
  try {
    const st = statSync(path);
    if (!st.isFile()) return null;
    mtimeMs = st.mtimeMs;
    text = readFileSync(path, "utf8").slice(0, 4096);
  } catch {
    return null;
  }
  const lines = text.split("\n");
  const heading = lines.find((line) => HEADING_RE.test(line));
  const id = file.replace(/\.md$/, "");
  const title = heading ? (HEADING_RE.exec(heading)?.[1] ?? "").trim() : id;
  const labels = readPlanLabels(text);
  // Epic binding per the .plan format spec: `**Epic:** <name>` inside the
  // header region (first 30 lines — the same bound as giwt's parseTicketFile;
  // body prose must never pollute the field).
  const epicLine = lines.slice(0, 30).find((line) => PLAN_EPIC_HEADER_RE.test(line));
  const epic = epicLine ? (PLAN_EPIC_HEADER_RE.exec(epicLine)?.[1] ?? "").trim() : "";
  // External-dependency ref per the ticket template (`giwt ticket --upstream`):
  // `**Upstream:** <ref>` inside the same 30-line header region; body prose
  // must never pollute the field. Absent/blank = locally actionable.
  const upstreamLine = lines.slice(0, 30).find((line) => UPSTREAM_HEADER_RE.test(line));
  const upstream = upstreamLine ? (UPSTREAM_HEADER_RE.exec(upstreamLine)?.[1] ?? "").trim() : "";
  // Reconciled tickets may carry multiple status lines (legacy + follow-up
  // marker); ANY done-looking line closes the ticket (BUG-find-work-closed-
  // epic-reconciliation-stubs-leak-into-roster).
  const statusValues = lines
    .filter((line) => STATUS_LINE_RE.test(line))
    .map((line) => STATUS_LINE_RE.exec(line)?.[1] ?? "");
  if (statusValues.some((v) => STATUS_DONE_RE.test(v))) return null; // labels never bypass done-detection
  // Stale analysis artifacts stop surfacing as work (dd159ba AC5): older
  // than ARTIFACT_STALE_DAYS they describe a repo state that likely no
  // longer exists. `verified-at:` overrides mtime where present; the
  // sha-vs-HEAD check lands with giwt's verified-at convention.
  if (Date.now() - planEffectiveMs(lines, mtimeMs) > ARTIFACT_STALE_DAYS * 86_400_000) {
    return null;
  }
  const fromMeta = classifyKind(labels, title);
  return {
    id,
    title: title || id,
    source: ".plan",
    // Dir default applies only when labels/title yield no stronger kind.
    kind: fromMeta === "task" ? kind : fromMeta,
    // Priority chain: explicit label > backlog tier placement > default.
    priority: classifyPriority(labels, tierPriority[id] ?? DEFAULT_PRIORITY),
    domain: domainOf(labels, dir),
    tags: labels,
    epic: epic || undefined,
    upstream: upstream || undefined,
  };
}

/** `.plan/{tickets,epics,backlog}/*.md` — heading title, done-status skip. */
export function planTickets(root: string): WorkTicket[] {
  const tickets: WorkTicket[] = [];
  // Backlog tier placement (loop-lore's P0–P6+ ladder) is the priority
  // source of record when a ticket carries no explicit label. Built once;
  // a missing/unreadable backlog dir degrades to labels-then-default.
  const tierPriority = buildTierPriorityMap(resolvePlanDir(root, "backlog"));
  for (const { dir, kind } of PLAN_DIRS) {
    const abs = resolvePlanDir(root, dir);
    let files: string[];
    try {
      files = readdirSync(abs);
    } catch {
      continue;
    }
    files.sort(); // deterministic order — readdirSync returns fs-hash order
    for (const file of files) {
      if (!file.endsWith(".md")) continue;
      const ticket = planFileTicket(abs, file, dir, kind, tierPriority);
      if (ticket) tickets.push(ticket);
    }
  }
  return tickets;
}
