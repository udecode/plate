import type { Registry } from 'shadcn/schema';

export const registryLib: Registry['items'] = [
  {
    dependencies: ['frimousse@0.4.0'],
    description:
      'Loads Emojibase emoji with GitHub shortcodes and ranks emoji searches.',
    files: [
      {
        path: 'lib/emoji-data.ts',
        type: 'registry:lib',
      },
    ],
    name: 'emoji-data',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    files: [
      {
        path: 'lib/inline-suggestion.ts',
        type: 'registry:lib',
      },
    ],
    name: 'suggestion-style',
    type: 'registry:lib',
  },
  {
    description:
      'Shared leaf block conversion helpers for Block Menu and Turn Into.',
    files: [
      {
        path: 'lib/turn-into-block.ts',
        type: 'registry:lib',
      },
    ],
    name: 'turn-into-block',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Zero-dependency Managed Workspace Policy parser, mode lattice, tag-only context ref parser, Unicode/Spotlighting sanitizer, egress URL guard, and local editor agent policy hook.',
    files: [
      {
        path: 'lib/agent-policy-engine.ts',
        type: 'registry:lib',
      },
    ],
    name: 'agent-policy',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Zero-dependency multi-doc WorkspaceBranch folder-tree review engine, write-set fence evaluator, rooted locked-block integrity checker, cross-doc comment triage, Plannotator feedback formatter, and atomic workspace find/replace planner.',
    files: [
      {
        path: 'lib/branch-inbox-engine.ts',
        type: 'registry:lib',
      },
    ],
    name: 'branch-inbox-engine',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Zero-dependency meeting notes engine: bold-anchored shorthand enhancement planning, anchor preservation checks, transcript citation nodes, bounded proposal provenance, PII and speaker scrubbing, consent evaluation, and zero-audio retention leases.',
    files: [
      {
        path: 'lib/meeting-docs-engine.ts',
        type: 'registry:lib',
      },
    ],
    name: 'meeting-docs-engine',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Zero-dependency #supertag C3 MRO multiple-inheritance engine with monotonic security lattices, accepted inline + #1 record extraction, .base YAML to #9 ShapeFilter and GeneratedColumnSpec compilation, bounded /= inline formulas, and declarative /button workspace action planning.',
    files: [
      {
        path: 'lib/supertags-engine.ts',
        type: 'registry:lib',
      },
    ],
    name: 'supertags-engine',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Zero-dependency E2EE vault engine: BIP-39 12-word recovery phrases, commit-then-reveal emoji SAS device pairing, SVG QR codes, Shamir M-of-N escrow shares, and public-key-sealed, signed .platevault.enc archives with an opacity checker.',
    files: [
      {
        path: 'lib/e2ee-vault-engine.ts',
        type: 'registry:lib',
      },
    ],
    name: 'e2ee-vault-engine',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Zero-dependency batch workspace migration engine for Notion ZIPs, Obsidian vaults, Logseq graphs, Evernote .enex, Confluence HTML/storage, and .docx folders with [[wikilink]] rewriting, Records materialization, Loss & Fidelity Ledger, and CloudSafe quarantine.',
    files: [
      {
        path: 'lib/workspace-migrator-engine.ts',
        type: 'registry:lib',
      },
    ],
    name: 'workspace-migrator-engine',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Zero-dependency Workspace AI policy engine: effective approval-mode clamping, Share-modal agent access grants, sanitized Page-as-Instructions and Skills context compilation, Search-or-Ask ranking, and UTC cron scheduling for creator-ceiling AI tasks.',
    files: [
      {
        path: 'lib/workspace-ai-engine.ts',
        type: 'registry:lib',
      },
    ],
    name: 'workspace-ai-engine',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Zero-dependency engine for inline tabs and AI blocks: tab title and cap rules, CloudSafe page and section checks, prompt approval digests, secret-taint and prompt-injection guards, and page AI share links.',
    files: [
      {
        path: 'lib/ai-block-engine.ts',
        type: 'registry:lib',
      },
    ],
    name: 'ai-block-engine',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Date chip value helpers: optional time and reminder presets stored inside the date value string, relative chip labels, and past-due checks.',
    files: [
      {
        path: 'lib/date-reminder.ts',
        type: 'registry:lib',
      },
    ],
    name: 'date-reminder',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Zero-dependency document sharing and review policy engine: Viewer/Commenter/Editor/Owner role lattice, expiring guest share links, disableExport gating, comment-task validation, auto-grouped Named Version History, and zero-oracle Two-Doc Compare ACLs.',
    files: [
      {
        path: 'lib/doc-share-engine.ts',
        type: 'registry:lib',
      },
    ],
    name: 'doc-share-engine',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Zero-dependency page chrome engine: section and header/footer slot resolution, caption, bookmark and cross-reference indexing, Word SEQ/REF field instructions, watermark SVG, and print HTML compilation.',
    files: [
      {
        path: 'lib/page-chrome-engine.ts',
        type: 'registry:lib',
      },
    ],
    name: 'page-chrome-engine',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Zero-import Format & Style Transfer engine: preset-bound and ad-hoc dropdown chip data, Building Block allowlist sanitizing, structure-only style blueprints, lossless match-format plans, and exemplar bleed scanning.',
    files: [
      {
        path: 'lib/format-blocks-engine.ts',
        type: 'registry:lib',
      },
    ],
    name: 'format-blocks-engine',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Zero-dependency document audio engine: accepted-projection speech extraction, 2-speaker Audio Overview planner, escaped WebVTT block-sync compiler/parser, continuous voice dictation command parser, PII scrubbing, CloudSafe metadata inspection, allowlist audioButton scrubbing, and audience-keyed cache material.',
    files: [
      {
        path: 'lib/doc-audio-engine.ts',
        type: 'registry:lib',
      },
    ],
    name: 'doc-audio-engine',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Zero-import agent projects, persistent memory, and thread branching engine: pure memory normalization, taint-tracked anti-poisoning screening, CloudSafe/PII/secret/directive scrubbing, deterministic FTS5 query tokenization, ChatGPT/Claude/Markdown memory importer, Incognito zero-persistence helpers, thread branch DAG lineage, and embedded SHA-256/HMAC-SHA-256.',
    files: [
      {
        path: 'lib/agent-memory-engine.ts',
        type: 'registry:lib',
      },
    ],
    name: 'agent-memory-engine',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Zero-dependency agent automations engine: reusable skill specs compiled to PromptSkill with canonical SHA-256 instruction-drift digests, 3 canonical OAuth/MCP connector manifests (GitHub, Slack, MCP HTTP) with host pinning and SSRF blocking, monotonic non-loosening Org Managed Policy lattice, embedded-secret scanner and argument diffing, Vixie 5-field UTC Cron scheduler, and pause/resume run state machine.',
    files: [
      {
        path: 'lib/agent-automation-engine.ts',
        type: 'registry:lib',
      },
    ],
    name: 'agent-automation-engine',
    type: 'registry:lib',
  },
  {
    dependencies: [],
    description:
      'Zero-dependency deep research engine: editable research plans with SHA-256 pinning, monotonic Effort and Persistent budget clamping, two-channel provider and web-fetch egress firewall with IP-literal and trailing-dot blocking, monotonic CaMeL capability taint plus multi-layer secret DLP, invisible-first HTML extraction and symmetric nonce-bound Spotlighting, and snippet-verified web and workspace citation grounding.',
    files: [
      {
        path: 'lib/deep-research-engine.ts',
        type: 'registry:lib',
      },
    ],
    name: 'deep-research-engine',
    type: 'registry:lib',
  },
];
