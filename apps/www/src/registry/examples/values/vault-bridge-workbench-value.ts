export const VAULT_BRIDGE_WORKBENCH_VAULT_ID = 'northwind-product';

export const VAULT_BRIDGE_WORKBENCH_INITIAL_FILES: Readonly<
  Record<string, string>
> = {
  'architecture-brief.md': `---
title: Architecture brief
tags: [platform, sync]
owner: Maya Chen
---

# Architecture brief

Every note in the Northwind vault stays a plain Markdown file, so it opens in Plate, Obsidian and VS Code alike. Milestones live in [[q4-roadmap]].

## Decisions

- Files on disk are the source of truth.
- A conflicting edit never overwrites: the losing side lands in a sibling file.
- Notes marked private never leave this device.

## Rollout

Rollout starts with design partners in week 2.

![[release-checklist]]
`,
  'comp-bands.md': `---
title: Comp bands
private: true
owner: People Ops
---

# Comp bands

Engineering L4 sits between USD 182k and USD 214k base. Offers above the midpoint need a second approver.

Refresh the bands after the March market survey.
`,
  'q4-roadmap.md': `---
title: Q4 roadmap
tags: [planning]
---

# Q4 roadmap

1. Local-first vault bridge in beta by October 14.
2. Agent proposals land as tracked suggestions.
3. Shared vaults for Pro teams by December 2.

See [[architecture-brief]] for the sync model.
`,
};

export const VAULT_BRIDGE_WORKBENCH_PROPOSAL = {
  authorId: 'coding-agent',
  proposedMarkdown: `---
title: Architecture brief
tags: [platform, sync]
owner: Maya Chen
---

# Architecture brief

Every note in the Northwind vault stays a plain Markdown file, so it opens in Plate, Obsidian and VS Code alike. Milestones live in [[q4-roadmap]].

## Decisions

- Files on disk are the source of truth.
- A conflicting edit never overwrites: the losing side lands in a sibling file.
- Notes marked private never leave this device.

## Rollout

Rollout starts with 12 design partners in week 2, then opens to Pro teams in week 4.

![[release-checklist]]

## Open questions

Should agents write straight to disk, or always stage a proposal first?
`,
  relPath: 'architecture-brief.md',
  summary: 'Size the rollout and add an open question on agent writes',
} as const;
