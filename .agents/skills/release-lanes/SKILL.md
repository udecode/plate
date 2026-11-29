---
description: Promote Plate beta releases, sync main back to next and verify published npm/GitHub state with release authority.
argument-hint: '[status | verify | sync | promote] [dry-run | execute]'
name: release-lanes
metadata:
  skiller:
    source: .agents/rules/release-lanes.mdc
---

# Release Lanes

Use this when the user asks to maintain Plate `latest` and `beta`, promote beta
to stable, sync `main` into `next`, recover release lane drift, verify npm
dist-tags, or run the release lane after a stable release.

## Core Take

CI owns publishing. This skill owns lane maintenance.

Do not create a routine `main -> next` sync PR. That path creates review churn
for deterministic release metadata conflicts. Sync directly with a merge commit,
repair known release metadata automatically, push `next`, then let `release.yml`
publish beta.

## Lanes

- `main` publishes stable packages with npm tag `latest`.
- `next` publishes prerelease packages with npm tag `beta`. Agents write one changeset per user-visible change on `next`, as the `changeset` skill says. The beta Version Packages PR (`changeset-release/next` -> `next`) and beta publishes pin to `refs/pstack/local-ci-green`, so commits landing on `next` after Local CI passes neither block a beta nor sneak in untested. When `refs/pstack/local-ci-green` has commits ahead of the last published beta with no changeset pending, `release.yml` adds one synthetic entry linking every commit up to that green tip so a manual beta PR stays open. Daily auto-releases run hands-free via `release.yml` (`schedule` and `beta-release.mjs wake` dispatching `mode=auto`) when the latest auto beta release is `> 24h` old (excluding manual betas) and `refs/pstack/local-ci-green` has real unreleased changesets ahead of the last published beta. Manual betas publish either when a maintainer merges the open green-pinned Version Packages PR on GitHub or via `node tooling/scripts/beta-release.mjs trigger --manual` (`release.yml` `mode=manual`), neither of which resets the 24h auto clock. Each beta publishes from its green-pinned PR head commit, pushes its package tags there, closes fixed public issues in that commit's ancestry, and gets a GitHub pre-release page tagged `v<version>`, titled with its version and date, showing raw changelog notes and a `<!-- beta-release:auto -->` or `<!-- beta-release:manual -->` marker. A stable release's page stays marked latest. `SKIP_NEXT_CI` skips only CI on `next`, not releases.
- `.changeset/pre.json` belongs on `next` only.
- `main` must never publish while `.changeset/pre.json` exists.

## Plite Release Claims

Package publication runs `pnpm plite:release:packages` and does not imply broad
Plite behavior readiness. No CI workflow runs the Plite browser lanes, so a
`release-ready` claim needs each lane run locally from a clean checkout at the
exact release commit, the browser matrix (`pnpm check:plite:browser-matrix`)
included, with each lane's log cited. Make that claim only when the user
explicitly asks for it. Do not infer broad readiness from source tests,
historical artifacts, or package proof.

## Modes

These are skill arguments, not subcommands of `release-branch-prs.mjs`.

| Invocation | Action |
| --- | --- |
| `release-lanes status` | Read branch, workflow and npm state. |
| `release-lanes sync` | Dry-run, then perform and push the direct main-to-next sync. |
| `release-lanes sync dry-run` | Inspect the direct sync without committing or pushing. |
| `release-lanes promote` or `promote dry-run` | Dispatch the promotion workflow with `dry_run=true`. |
| `release-lanes promote execute` | Dispatch with `dry_run=false`; verify the generated next-to-main PR. Merge only with merge authority. |
| `release-lanes verify` | Read release workflows, npm tags and GitHub releases. |
| `release-lanes full <scope>` | Status, the explicitly requested promotion/merge or sync steps, then verification. No unrelated release operation is implied. |

### Status

Read state only:

```bash
git fetch origin main next
gh pr list --base main --head next --state open --json number,title,url,state
gh run list --workflow release.yml --branch main --limit 5 \
  --json databaseId,status,conclusion,createdAt,url
gh run list --workflow release.yml --branch next --limit 5 \
  --json databaseId,status,conclusion,createdAt,url
npm view platejs dist-tags --json
```

Record:

- `origin/main` SHA
- `origin/next` SHA
- whether `origin/next:.changeset/pre.json` exists and has tag `beta`
- latest GitHub release
- npm `platejs` dist-tags for `latest` and `beta`
- open promote PR, if any
- stale `sync/main-to-next` PRs, if any

### Sync Main To Next

This fast mode is the whole direct sync recipe. It skips planning and panel review unless a planning artifact was requested.

Run after a stable release, after merging a promote PR, or whenever `main` has
commits missing from `next`.

Dry run first:

```bash
node tooling/scripts/release-branch-prs.mjs sync-main-to-next --dry-run
```

Then run the direct sync from a clean detached worktree, never from the shared checkout. The real sync checks out `origin/next` detached in whatever checkout runs it, and it refuses local changes. Create the worktree with `git worktree add --detach ../plate-sync origin/next`, run `pnpm install` there, and run the sync from it. Remove it afterward with `git worktree remove ../plate-sync`.

For an explicit `dry-run` request, stop after the dry run and report it.

```bash
node tooling/scripts/release-branch-prs.mjs sync-main-to-next --push
```

The script must:

- fetch `main` and `next`
- refuse real direct sync when the checkout has local tracked or untracked
  changes
- create the merge commit on a detached checkout of `origin/next`, leaving local branches and the git identity unchanged
- keep `next` beta package versions over `main` stable versions
- keep `.changeset/pre.json` from `next`, or create beta pre mode in the same
  sync commit when `next` is out of pre mode after promotion
- insert or refresh stable changelog sections from `main`
- create patch changesets for public packages changed by the synced `main`
  commits so the beta lane can publish those fixes
- run `pnpm ci:version` before committing when beta changesets are generated,
  so `next` receives versioned beta package metadata instead of a pending
  Version Packages PR
- use a `[skip release]` sync commit only when no beta changesets were generated
- verify the merge commit with `verify-main-to-next-sync`
- push directly to `origin/next`; a push you type yourself starts with
  `PSTACK_RELEASE=1`, because `guard.mjs` denies every other agent push to
  `next` outside `land.mjs`

If the script stops on files outside known release metadata, do not guess.
Resolve only when source ownership is obvious; otherwise stop with exact files.

Then watch only the workflows created by the pushed sync commit:

```bash
gh run list --branch next --limit 10 \
  --json databaseId,name,workflowName,headSha,status,conclusion,displayTitle,url
gh run watch <release-run-id> --exit-status
gh run watch <ci-run-id> --exit-status
```

- Do not re-run broad release status commands once the pushed SHA is known.
- Do not wait on unrelated old workflow runs.

### Re-Enter Beta

After a beta-to-stable promotion, `next` may be out of prerelease mode. The
direct `main -> next` sync restores beta pre mode in the same unskipped merge
commit, so the next release workflow can publish the generated beta changesets.

Use a standalone beta re-entry commit only when no direct sync is needed and no
beta changesets need publication:

```bash
git switch next
git pull --ff-only origin next
pnpm changeset pre enter beta
git add .changeset/pre.json
git commit -m "chore: enter beta pre-release mode [skip release]"
PSTACK_RELEASE=1 git push origin next
```

If `.changeset/pre.json` already exists with `{ "mode": "pre", "tag": "beta" }`,
record N/A and do not create a duplicate commit.

### Promote Beta To Stable

Run dry first unless the user explicitly asks for the real promotion:

```bash
gh workflow run promote.yml --ref next -f dry_run=true
gh run watch <run-id> --exit-status
```

For a real promotion:

```bash
gh workflow run promote.yml --ref next -f dry_run=false
gh run watch <run-id> --exit-status
```

Then review the generated `next -> main` PR:

- base `main`
- head `next`
- no `.changeset/pre.json`
- package versions are stable, not `-beta.*`
- body tells maintainers to use **Create a merge commit**

Merge the promote PR only when the user explicitly authorized that merge as
part of the release request. Use a merge commit, not squash or rebase.

### Verify Releases

Watch release workflows:

```bash
gh run list --workflow release.yml --branch main --limit 5 \
  --json databaseId,status,conclusion,createdAt,url
gh run list --workflow release.yml --branch next --limit 5 \
  --json databaseId,status,conclusion,createdAt,url
```

Verify npm:

```bash
npm view platejs dist-tags --json
npm view platejs@latest version
npm view platejs@beta version
```

Verify GitHub releases:

```bash
gh release list --limit 10
```

After a promotion deploys, verify that the shadcn CLI fetches the `@plate`
files that match each project's base and style:

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://platejs.org/r/base-nova/editor.json
curl -s https://ui.shadcn.com/r/registries.json | jq -r '.[] | select(.name == "@plate") | .url'
```

The first command prints `200`, and the second prints the URL in
`apps/www/src/lib/plate-registry-config.ts`. When the second prints
`https://platejs.org/r/{name}.json`, the CLI installs the default `base-nova`
files into every project, Radix projects included. Then draft a PR to
`shadcn-ui/ui` that sets the `@plate` URL to
`https://platejs.org/r/{style}/{name}.json` in `apps/v4/registry/directory.json`
and `apps/v4/public/r/registries-legacy.json`, and send it as the Messages rule
allows.

## Stale PR Cleanup

Close stale `sync/main-to-next` PRs after direct sync succeeds:

```bash
gh pr list --base next --head sync/main-to-next --state open --json number,url
gh pr close <number> --comment "Closing because release-lanes synced main directly into next."
```

Do this only after direct sync and verification pass and the active request
authorizes closing the stale PRs and posting the cleanup message.

## Hard Stops

Stop only for:

- missing GitHub or npm auth needed for the requested live action
- real source conflicts outside package manifests, changelogs, and
  `.changeset/pre.json`
- release workflow failure after one clear retry or repair attempt
- npm `latest` or `beta` points at an unexpected version after publication
- branch protection rejects the required merge or push
- local tracked or untracked changes are present before a real direct sync
