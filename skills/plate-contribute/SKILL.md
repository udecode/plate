---
name: plate-contribute
description: "Contribute to udecode/plate without private repository access: file agent-ready issues or open draft pull requests into next as intake for the team's private test and formal-check harness."
---

# Contributing to Plate

Use this skill when filing a bug report, proposing a feature, or opening a draft pull request in `udecode/plate`.

## How this repository is split

- `udecode/plate` (public, MIT) holds all shipped `platejs`, `@platejs/cli`, and `@platejs/playwright` source code, `apps/www` registry and docs, and public `skills/`.
- Tests, formal verification checks, benchmarks, and internal engineering plans live in a private team repository. Public clones do not contain those files.
- **Best ways to contribute:**
  1. **Bug report or feature issue** with a minimal, deterministic reproduction.
  2. **Draft pull request into `next` as intake:** welcomed as an executable reproduction, focused fix prototype, or API sketch. The team replays and hardens accepted draft PRs through the private test, browser, and formal-check harness rather than merging external `next` PRs directly.
  3. **Pull request into `main` (v53):** normal contributor PRs are still accepted on `main` for v53 fixes.

## Plate v2 design bar (`next`)

Match these principles so your issue or draft PR fits our direction:

- **Redesign from first principles, then keep it simple.** Solve the root cause at the right owner instead of patching symptoms in UI glue.
- **Hard cuts over compatibility shims.** On `next`, prefer one clean public API over aliases, wrappers, or deprecated second names.
- **Respect the unidirectional subpath DAG.** `platejs/core` and `platejs/dom` own unopinionated editor substrate behavior (document model, canonical steps, selection, DOM, input). `platejs/react`, capabilities (`history`, `sync`, `authored`, `workspace`), and feature subpaths build strictly upward without bridges. Fix substrate bugs at the substrate layer instead of in plugin or UI glue.
- **Keep TypeScript inference clean.** Do not add explicit callback parameter annotations, `any`, or `unknown` casts to paper over broken generic inference; fix the owning type.

## Filing an agent-ready issue

Follow `.github/ISSUE_TEMPLATE/bug.yml` or `.github/ISSUE_TEMPLATE/feature_request.yml`:

- State one issue per report with a single-sentence summary of observed facts.
- Include deterministic reproduction steps, exact package versions, browser/OS, expected behavior (grounded in docs or prior working behavior), and actual observed behavior.
- Write `NOT_ENOUGH_INFO` for any field you cannot ground in direct observation; never guess.
- Public reproductions (minimal repo, CodeSandbox, StackBlitz, or a Draft PR) beat screenshots.

## Opening a draft PR into `next` as intake

1. Cut a branch from `origin/next` and keep the diff focused on one issue or prototype.
2. Run the checks available in a public checkout:
   ```sh
   pnpm install
   pnpm lint
   pnpm --filter <package> build
   git fetch origin next
   pnpm check --affected
   ```
   `pnpm check --affected` automatically skips private test and internal checks when the private repository is absent, and still validates public typechecking, manifests, and buildable surfaces.
3. Open the PR as a **Draft** targeting `next`, link the related issue, and fill in `## Why`, `## Scope`, and `## Verification` with the exact commands you ran and what still needs private test or browser verification.
