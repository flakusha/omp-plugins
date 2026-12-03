# Model roster per profile

How providers/models become available in the `glm` and `minimax` omp profiles,
and the config recipes that put them to work. Regenerate facts with
`omp models --json` (add `--profile <name>`); do not trust hardcoded counts —
the shared catalog refreshes in the background.

## Availability mechanics

- omp discovers models from: bundled catalog + `models.yml` + models.dev
  background refresh + discovery providers (see upstream `docs/models.md`).
- A provider is **selectable** when it has credentials in that profile's auth
  storage. No `enabledProviders` is set anywhere in this repo — do not add it:
  an allowlist prunes retry-fallback chains and `web`-role candidates.
- Config assembly: `agent/config.yml` (base) + `profiles/<name>/agent/config.fragment.yml`
  deep-merged by the installer (see PROFILE-LOADER-RESOLUTION.md).

## Provider roster (verified 2026-10-22 against omp 18.12.6 — historical; repo pins 19.3.0, roster not re-verified)

Live profile configs and repo fragments now agree on these stable pins (see
"Live stable pins" below); keep them in sync on future edits or `install --live`
can regress either side.

| profile | provider | notes |
|---|---|---|
| glm | `zai` | GLM-5.x family; live stable pins `glm-5.4:low` default, `glm-5.4:high` plan, `glm-5.3-flash:off` advisor/tiny/commit/judge, `glm-5.3-flash:low` smol, `glm-5.3:high` slow |
| glm | `opencode-go` | full gateway roster; free ids: `deepseek-flash`, `longcat-2.5-preview-free`, `ox-alpha-free`, `space-bunny-free` |
| glm | `opencode-zen` | **blocked** — provider refuses coding-agent harness traffic, omp can no longer use it; prune with `disabledProviders` |
| minimax | `minimax-code` | live stable pins `MiniMax-M3:low` default/smol/plan, `MiniMax-M3.1-Flash:medium` slow, `MiniMax-M2.7-highspeed` tiny/advisor/commit/judge, M2.x variants incl. `lightning`/`highspeed` (`M2.5-lightning` memory fallback). Provider-reported prices are UNRELIABLE — do not trust catalog cost for this provider |
| minimax | `opencode-go` | credential-tier subset of the glm roster |
| minimax | `atlas` | large discovery noise; candidate for `disabledProviders` |
| both | `opencode-zen` | **blocked** — see glm row; do not assign roles to `opencode-zen/*` selectors |

## Recipes

- **Role assignment** (profile fragment `modelRoles:`): `default`, `smol`,
  `tiny`, `slow`, `advisor`, `task` — selector form `provider/model:effort`.
- **Full role table** (`pi-coding-agent/src/config/model-roles.ts:56-90`,
  role list last re-verified 2026-11-19 against 19.0.0; repo pins 19.3.0 (provider roster above remains historical):
  chat-section roles `default`, `smol`, `slow`, `vision`, `plan`,
  `commit`, `tiny`, `memory`, `task`, `advisor`, `widget`; kind-section roles
  `image`, `web`, `speech`, `dictation`, `judge`. The record is open — custom
  keys (e.g. `fast_worker: "@task"`) resolve as aliases.
  Pinned here (current repo fragments = live values):
  glm — `plan` glm-5.4:high, `commit` glm-5.3-flash:off,
  `memory` "local/lfm2-1.2b,glm-5.3-flash:off", `judge` glm-5.3-flash:off,
  `vision` glm-4.6v-flash (free, image-capable); minimax — `plan`
  MiniMax-M3:low, `commit` M2.7-highspeed:off, `memory`
  "local/lfm2-1.2b,M2.5-lightning:off", `judge` M2.7-highspeed:low.
  Unpinned on purpose: `task` (role-derived patterns feed the load-spread
  classifier; pinning would freeze every spawn), `web` (no roster model
  declares `webSearch`), `image`/`speech`/`dictation` (no roster models of
  those kinds).
- **Per-subagent override**: `task.agentModelOverrides` record in
  `config.yml`/fragment — keyed by agent name, beats agent frontmatter `model`
  (precedence: request > settings override > agent frontmatter > session model).
- **Picker ordering**: `modelProviderOrder` (roster order), `cycleOrder`
  (Alt+P cycle).
- **Pruning noise / blocked providers**: `disabledProviders: [opencode-zen, atlas]`
  — blocklist, not allowlist. `opencode-zen` blocks harness traffic, so omp
  cannot use it; never assign `opencode-zen/*` selectors to roles or overrides.
- **Dispatch-time model swap**: `before_subagent_spawn` extension hook returns
  `{ model, note }`; last defined handler wins. This plugin ships the
  `load-spread` extension on that hook (see below).
- **Custom task agents**: markdown files with YAML frontmatter discovered
  from (highest wins) `<project>/.omp/agents/`, `~/.omp/agents/`, then each
  plugin package's `agents/` dir (this repo ships `agents/census.md` in the
  `oh-my-pi-integration` package — a read-only `@smol` data-collection agent).
  Frontmatter fields (18.4.8, `discovery/helpers.ts:290-305`): `name` (not
  `main`/`sub`), `description`, `tools` (yield auto-added pre-18.10; omp ≥18.10 removes `yield` from task
  spawns unless frontmatter sets `structured: true` — `census.md` sets it), `spawns`
  (`"*"` or list), `model` (list, `"@role"` selectors ok — beats session
  model, loses to `task.agentModelOverrides`), `thinkingLevel`, `blocking`,
  `prewalk` (bool/pattern), `advisor` (bool/pattern — subagents run
  UNADVISED by default; core forces `advisor.enabled: false` for spawns,
  `task/executor.ts:1094-1096`), `autoloadSkills`, `readSummarize`,
  `output`.
- **Vibe worker tiers**: `vibe good` runs the bundled `task` agent (inherits
  the strong session model); `vibe fast` runs the bundled `sonic` agent.
  Pin tiers per profile via `task.agentModelOverrides` — this repo pins `sonic` to the mechanical tier
  (`zai/glm-5.3-flash:off` on glm; `minimax-code/MiniMax-M2.7-highspeed:low`
  on minimax — good enough for small tasks; minimax-code prices unreliable);
  `good` stays on the inherit-strong default.

## Load-spread classifier (plugin)

`extensions/plugin/load-spread.ts` classifies every role-derived `task` spawn
HEAVY/LIGHT with one 0-shot request on the profile's `@smol` model and reroutes
LIGHT spawns to `PI_LOAD_SPREAD_LIGHT` (default `@smol`). Fail-open; opt out
with `PI_LOAD_SPREAD_DISABLE=1`. 18.4.6's `BeforeSubagentSpawnEvent` carries no
assignment text, so the handler stashes `task`-tool input at `tool_call` time
and consumes it FIFO at spawn time (per agent name) — no core patch needed.

## Live stable pins (deliberate deltas)

Live pins (now identical to the repo fragments; rows below show the pre-sync delta):

| role | old repo pin (pre-sync) | live stable pin (now in fragment) |
|---|---|---|
| glm default | `zai/glm-5.3` | `zai/glm-5.4:low` |
| glm advisor | `zai/glm-5.3:off` | `zai/glm-5.3-flash:off` |
| glm plan | `zai/glm-5.3:high` | `zai/glm-5.4:high` |
| minimax default | `MiniMax-M3.1-Flash` | `MiniMax-M3:low` |
| minimax smol | `MiniMax-M3.1-Flash:off` | `MiniMax-M3:low` |
| minimax slow | `MiniMax-M3.1-Flash:high` | `MiniMax-M3.1-Flash:medium` |
| minimax plan | `MiniMax-M3.1-Flash:high` | `MiniMax-M3:low` |

Deliberate stability/effort choices, not drift (user-reported: the newer/flash
variants were less stable in live use). LSP is likewise disabled in live
profiles via `lsp.enabled: false` — low gain for the RAM it costs — and that
key is now pinned in the shared base config.
`profiles/*/agent/config.fragment.yml` is now synced to these live pins.
Future model edits must update the fragments and the live profile configs
together — the pins survive only while the assembled config keeps them.

## Verification

```sh
omp --profile glm models --json      # census per profile
```
