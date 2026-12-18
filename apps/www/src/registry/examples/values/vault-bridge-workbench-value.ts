import type { VaultGroundingSeed } from '@/registry/components/editor/vault-bridge-workbench';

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

const POLICY_PDF = {
  name: 'northwind-sync-policy-2026.pdf',
  sourceId: 'northwind-sync-policy-pdf',
  sourceKind: 'pdf',
} as const;
const BRIDGE_RFC = {
  name: 'Vault Bridge RFC',
  sourceId: 'vault-bridge-rfc',
  sourceKind: 'notion',
} as const;
const EGRESS_MATRIX = {
  name: 'Egress Matrix',
  sourceId: 'egress-matrix',
  sourceKind: 'gdrive',
} as const;
const MCP_DOCS = {
  name: 'docs.northwind.dev/mcp',
  sourceId: 'northwind-mcp-docs',
  sourceKind: 'url',
} as const;

const chunk = (
  source: Readonly<{
    name: string;
    sourceId: string;
    sourceKind: 'gdrive' | 'notion' | 'pdf' | 'url';
  }>,
  pageLabel: string,
  scores: readonly [cosineScore: number, rerankScore: number],
  text: string,
  isTocStub?: boolean
) => ({
  cosineScore: scores[0],
  id: `${source.sourceId}:${pageLabel}`,
  isTocStub,
  localOnly: false,
  pageLabel,
  rerankScore: scores[1],
  sourceId: source.sourceId,
  sourceKind: source.sourceKind,
  sourceName: source.name,
  text,
});

// Each chunk's scores are priors; the table-of-contents and changelog stubs
// look close to every query but carry almost no answer, so rerank sinks them.
export const VAULT_BRIDGE_WORKBENCH_GROUNDING: VaultGroundingSeed = {
  chunks: [
    chunk(
      POLICY_PDF,
      'p. 2',
      [0.9, 0.12],
      'Contents. 1 Scope · 2 Sync model · 3 Conflict resolution policy · 4 Private note egress · 5 Rollout · 6 Retention',
      true
    ),
    chunk(
      POLICY_PDF,
      'p. 14',
      [0.86, 0.96],
      '3.2 Conflict resolution policy. When the editor and the file on disk change the same lines, the editor copy wins and the disk version is written to a sibling .conflict-<sha>.md file. Neither side is overwritten, and the sidecar stays until a person resolves it.'
    ),
    chunk(
      POLICY_PDF,
      'p. 15',
      [0.86, 0.74],
      '3.3 Merge window. Edits to different lines merge without a prompt; the conflict policy applies only to overlapping hunks.'
    ),
    chunk(
      POLICY_PDF,
      'p. 18',
      [0.84, 0.94],
      '4.1 Private note egress. A note with private: true in its frontmatter never leaves this device. The bridge refuses to send its frames and withholds CloudSafe receipts.'
    ),
    chunk(
      POLICY_PDF,
      'p. 21',
      [0.82, 0.9],
      '5 Rollout. The Q4 rollout timeline follows the product roadmap: design partners from week 2, Pro teams from week 4.'
    ),
    chunk(
      BRIDGE_RFC,
      '§ Conflicts',
      [0.81, 0.88],
      'Resolution policy: a conflict is never resolved silently. Both versions stay on disk until someone picks one in the workbench.'
    ),
    chunk(
      BRIDGE_RFC,
      '§ Rollout',
      [0.83, 0.93],
      'Q4 rollout timeline: vault bridge beta on October 14, shared vaults for Pro teams on December 2.'
    ),
    chunk(
      EGRESS_MATRIX,
      'Sheet 1',
      [0.85, 0.86],
      'Egress by note type: public notes sync to the cloud, private notes stay on the device, and agent proposals leave only after acceptance.'
    ),
    chunk(
      MCP_DOCS,
      '§ Changelog',
      [0.89, 0.18],
      'Changelog. Q4 rollout timeline: see the roadmap.',
      true
    ),
    chunk(
      MCP_DOCS,
      '§ Tools',
      [0.8, 0.8],
      'The vault MCP server exposes read_note, search_vault and propose_edit. Private notes are filtered out before any tool result leaves the device.'
    ),
  ],
  defaultQuery: 'conflict resolution policy',
  sources: [
    {
      id: POLICY_PDF.sourceId,
      ingestion: {
        chunkCount: 68,
        completedChunks: 51,
        percent: 69,
        stage: 'embed',
        status: 'running',
      },
      kind: 'pdf',
      localOnly: false,
      meta: 'PDF · 24 pages',
      name: POLICY_PDF.name,
    },
    {
      id: BRIDGE_RFC.sourceId,
      ingestion: { chunkCount: 12, status: 'indexed' },
      kind: 'notion',
      localOnly: false,
      meta: 'Notion · 12 blocks',
      name: BRIDGE_RFC.name,
    },
    {
      id: EGRESS_MATRIX.sourceId,
      ingestion: { chunkCount: 9, status: 'indexed' },
      kind: 'gdrive',
      localOnly: false,
      meta: 'Google Drive · Sheet',
      name: EGRESS_MATRIX.name,
    },
    {
      id: MCP_DOCS.sourceId,
      ingestion: { chunkCount: 14, status: 'indexed' },
      kind: 'url',
      localOnly: false,
      meta: 'URL · 6 pages',
      name: MCP_DOCS.name,
    },
  ],
  starterQueries: [
    'conflict resolution policy',
    'private note egress',
    'Q4 rollout timeline',
  ],
};
