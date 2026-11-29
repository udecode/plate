# pstack model configuration

This project's sheet. In this repository it replaces the user's pstack-models.md; ignore that sheet's lines. In a trunk project, a person's own `.claude/pstack-models.local.md` changes these lines for that person, as AGENTS.md says.

sync-pstack renders this file into every pstack project as `.claude/pstack-models.md`, so every teammate's Claude Code session runs the same models. In a trunk project, a teammate whose account lacks one of these models puts the replacement line in that local file. A change for every teammate goes in the shared copy in the ustack checkout, not this file, because the next sync overwrites it. A Codex lead still reads `~/.codex/pstack-models.md`.

Owner choice (2026-11-29): roles follow upstream pstack's defaults (cursor/plugins v0.15.46) with Codex and Gemini 4 Neon seats for multi-family diversity, plus Gemini 4 Hydrogen (`thought_level: low|medium|high|xhigh`) for simpler and mechanical lanes. Antigravity (`gemini-4-neon @high`) is the default lead across all projects; native Antigravity `invoke_subagent` calls always use `Model: "inherit"` (never `pro`, `flash`, or `flash_lite`) and inherit the parent's `high` effort, so do not spawn subagents for `< 5` files (use parallel `git grep` + `read_file` in the lead) and prefer `delegate_task` on `gemini-4-hydrogen` in T3 Code for simpler/mechanical lanes. On Antigravity 1.5.17+, custom agents (`--agent`, `define_subagent`, `TypeName: "comment-sicko"`, `"poteto-agent"`, `"thermo-nuclear-*"`) bill at 4x quota; never invoke them on Antigravity, and route `no-comments` and `thermos` through the default agent (`delegate_task`) or built-in `TypeName: "research"` / `"self"` (1x rate) with the rubric path in the prompt. When leading in Claude Code, roles run on Opus at the session's effort unless a lower-effort lane applies.

Model and effort tiers:
- `gemini-4-hydrogen @low`: mechanical Local CI fixers (`lint-baseline`, `api-reference`, stale snapshots), simple doc/changelog/registry/sync updates, and small read-only lookup delegates.
- `gemini-4-hydrogen @medium`: larger read-only evidence/research delegates (`delegate_task` in T3 Code), `no-comments reviewer` (explicit `/no-comments` only; routine coding checks comments inline during `deslop`), `clip`, routine non-core `test-slow`/`www` fixers, and pure mechanical triage classification/linking. `operator` itself runs on `gemini-4-hydrogen` or `gemini-4-neon @medium`/`@low` (manual rotation), and `video transcripts` runs on `opus @medium` (lead still checks frames, stills, or extracted spans).
- `gemini-4-neon @high`: core coding (`feature`, `refactoring`, `bug-fix`, `perf-issue`, `hillclimb`), plans, verdicts, `plite-test`/`plite-browser` root-cause fixes, `triage` coding/understanding/fix, UI/visual (`opus @high`), `arena cross-judge pool`, and `interrogate reviewers` (Fable and Neon).
- `xhigh`: Sol (`codex:gpt-6.2-sol @xhigh`, always), `arena runners` (Sol and Neon), `strongest judgment` (`agy:gemini-4-neon @xhigh`, only when named or after two `high` attempts fail), and stuck debugging after `high` fails to crack root cause (or deep architectural pivots).

Swarm workers inherit parent at `high`. A panel seats three distinct families: `fable @high`, `codex:gpt-6.2-sol @xhigh`, and `agy:gemini-4-neon @high`. Arena runners seat `fable @high`, `codex:gpt-6.2-sol @xhigh`, and `agy:gemini-4-neon @xhigh` because arenas run only for large or contested designs. Sol always runs at `@xhigh` with no `or opus` fallback: when Codex is unavailable, out of quota, or refuses the prompt, `seats.mjs` skips the Sol seat and the round continues with the answering seats (owner's word, 2026-11-27). `seats.mjs` also skips a Gemini 4 Neon seat that fails, and the round passes when another seat answers. `codex:<model> @<effort>` runs read-only and `agy:<model> @<effort>` writes only its scratch folder via `node .agents/pstack/cross.mjs`. The arena cross-judge pool is Opus at `high` and Gemini 4 Neon at `high`. There is no `architect runners` or `how explorer` line: `architect` is pstack's own sketch, with an arena for a large or contested design. Never dispatch sonnet, haiku, pro, flash or flash_lite.

feature, refactoring: inherit-parent
bug-fix: inherit-parent
perf-issue: inherit-parent
hillclimb: inherit-parent
triage coding, triage fix: inherit-parent @high
judgment and prose: inherit-parent
strongest judgment: agy:gemini-4-neon @xhigh
ui, visual: opus @high
arena runners: fable @high, codex:gpt-6.2-sol @xhigh, agy:gemini-4-neon @xhigh
arena cross-judge pool: opus @high, agy:gemini-4-neon @high
swarm workers: inherit-parent @high
interrogate reviewers: fable @high, codex:gpt-6.2-sol @xhigh, agy:gemini-4-neon @high
no-comments reviewer: agy:gemini-4-hydrogen @medium
operator: agy:gemini-4-hydrogen @medium
mechanical local ci: agy:gemini-4-hydrogen @low
routine local ci: agy:gemini-4-hydrogen @medium
docs, registry, sync: agy:gemini-4-hydrogen @low
small lookup: agy:gemini-4-hydrogen @low
evidence, research: agy:gemini-4-hydrogen @medium
triage classify: agy:gemini-4-hydrogen @medium
video transcripts: opus @medium
clip: agy:gemini-4-hydrogen @medium
default effort: high
session hook: on
