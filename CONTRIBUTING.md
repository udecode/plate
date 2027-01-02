# Contributing to Plate

## Quick Links

- **GitHub:** https://github.com/udecode/plate
- **Docs:** https://platejs.org/docs
- **Discord:** https://discord.gg/mAZRuBzGM3

## Maintainers

- **Ziad Beyens** (Creator)
  - GitHub: [@zbeyens](https://github.com/zbeyens)

- **Felix Feng** (Core maintainer)
  - GitHub: [@felixfeng33](https://github.com/felixfeng33)

## How This Repository Works

- Plate's shipped code (including its MIT core runtime), public docs, and public agent skills (`skills/`) live here under the MIT license.
- Tests, formal checks, benchmarks, plans, and internal team workflows live in a private team repository. A public clone has the full shipped source without private tests.
- You can contribute by filing an issue with a reproduction or by opening a **Draft pull request into `next` as intake**. Because external clones cannot run the private test and formal-check suite, the team uses draft PRs into `next` as executable reproductions or prototype spikes and replays accepted changes through the private harness rather than merging them directly. `main`, which builds v53, still takes standard contributor pull requests, as the README's Versions section says.

## Using Coding Agents

If you use a coding agent (Antigravity, Claude Code, Codex, Cursor, etc.), load the public skills in `skills/` (or install them with `npx skills add udecode/plate`):

- [skills/plate/SKILL.md](skills/plate/SKILL.md): building applications with Plate v2 (`platejs@beta`).
- [skills/plate-contribute/SKILL.md](skills/plate-contribute/SKILL.md): Plate v2 architecture rules, agent-ready bug reports, and opening a draft PR into `next` as harness intake.

Checks that work in a public checkout without the private repository:

```sh
pnpm install
pnpm lint
pnpm check --affected
```

## How to Contribute

1. **Bugs** -> Open a bug report with a real reproduction, or pair it with a Draft PR into `next` that reproduces or prototypes the fix. The team prioritizes bugs with a public repro.
2. **Features** -> Open a [feature request](https://github.com/udecode/plate/issues/new/choose) or a Draft PR spike.
3. **Questions** -> Use the [Docs](https://platejs.org/docs) (or MCP server) or [Discord](https://discord.gg/mAZRuBzGM3).
4. **Security** -> Report vulnerabilities privately through [a security advisory](https://github.com/udecode/plate/security/advisories/new).

## Bug Reports Are Agent Intake

The bug form is written for execution, not storytelling.

Maintainers work bugs through local coding agents in a team checkout with the private test and browser harness. There is no hosted bot that can recover missing context from your machine, private account, or unstated setup.

If a field cannot be answered from evidence, write exactly `NOT_ENOUGH_INFO`.

What we want:

- a one-line summary of what broke
- deterministic reproduction steps
- expected behavior grounded in docs, a known-good version, or prior observed behavior
- actual behavior grounded in logs, screenshots, or direct observation
- acceptance criteria for the fixed state
- last-known-good and first-known-bad versions when this is a regression
- whether the issue is core runtime, Plate plugins or UI, docs/examples, or unclear
- browser/editor proof when the bug is visible in the editor
- exact environment details
- a minimal code or config excerpt (or Draft PR) when the repro is small enough to share
- one issue per submission

Public repros beat screenshots every time.

Issues without enough grounded evidence may be marked `Needs reproduction`, deprioritized, or closed.

## Current Focus

We are currently prioritizing:

- **Stability**: fixing regressions in editor behavior, selection, tables, clipboard, and serialization
- **DX**: clearer APIs, better docs, better examples, fewer sharp edges
- **Performance**: large-document editing, render churn, and expensive normalization paths
- **Docs & examples**: keeping `platejs.org` and registry examples in sync with the actual latest state

Check the [GitHub Issues](https://github.com/udecode/plate/issues) for active bugs. If an open issue matches yours, add your reproduction there instead of opening a new one.

## License

By submitting a pull request, issue reproduction, patch, or other contribution to this repository, you agree that your contribution is licensed under the MIT License in [LICENSE](LICENSE), including when maintainers replay or adapt draft PR spikes into the repository.
