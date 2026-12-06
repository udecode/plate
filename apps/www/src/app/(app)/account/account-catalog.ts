export type AccountLocale = 'cn' | 'en';

export type ProSliceCategory =
  | 'collaboration'
  | 'governance'
  | 'publishing'
  | 'workspace';

export type ProTemplateItem = {
  availability: 'available' | 'early-access';
  cloneCommand: string;
  demoHref?: string;
  description: string;
  docsHref: string;
  name: string;
  repoUrl: string;
  title: string;
};

export type ProSliceItem = {
  category: ProSliceCategory;
  demoHref?: string;
  description: string;
  docHref: string;
  files: readonly string[];
  infra: string;
  name: string;
  registryDependencies: readonly string[];
  relatedPluginHref: string;
  title: string;
};

export type SkillCatalogItem = {
  description: string;
  name: string;
  tier: 'business' | 'pro';
  title: string;
};

export type BusinessModuleItem = {
  description: string;
  docHref: string;
  files: readonly string[];
  infra: string;
  name: string;
  registryDependencies: readonly string[];
  title: string;
};

export type CatalogEntitlement = {
  hasBusinessModules: boolean;
  hasPlateVerifyCi: boolean;
  hasProBlueprints: boolean;
  isFoundingPlus: boolean;
};

export type BusinessCanaryGroupId =
  | 'agents'
  | 'approvals'
  | 'publishing'
  | 'read-isolation';

export const BUSINESS_CANARY_GROUPS: ReadonlyArray<{
  canaries: ReadonlyArray<{ id: string; title: string }>;
  id: BusinessCanaryGroupId;
}> = [
  {
    canaries: [
      { id: 'wire-redaction', title: 'Wire-level sync read redaction' },
      {
        id: 'scoped-writer-lens-sync-redaction',
        title: 'Live suggest and edit redaction in shared rooms',
      },
      { id: 'section-tab-redaction', title: 'Section and tab redaction' },
      { id: 'press-redaction', title: 'Published press redaction' },
      { id: 'deck-redaction', title: 'Slide deck redaction' },
      { id: 'document-tabs-acl', title: 'Document tab ACLs' },
      { id: 'records-field-acl', title: 'Records field-level ACLs' },
      {
        id: 'relations-workbook-acl',
        title: 'Relational rollups & workbook attestation',
      },
      {
        id: 'records-aggregate-oracle',
        title: 'Small-group suppression in totals',
      },
      {
        id: 'table-portals-row-owner-acl',
        title: 'Role-scoped database portals & Row Owners',
      },
      {
        id: 'table-io-quarantine-and-redacted-xlsx',
        title: 'Quarantined table imports & redacted XLSX exports',
      },
      {
        id: 'synced-component-acl-and-quorum',
        title: 'Multi-root synced component ACL & quorum',
      },
      {
        id: 'authorized-sources-backlinks',
        title: 'Authorized sources & backlinks',
      },
      {
        id: 'citation-corpus-grounding',
        title: 'Citation corpus grounding & ethical walls',
      },
      {
        id: 'workspace-shape-and-e2ee-key-epoch',
        title: 'Workspace access shapes, agent write sets & E2EE key rotation',
      },
      {
        id: 'markdown-vault-cloudsafe-and-authority-lock',
        title: 'Markdown vault privacy tags, folder locks & MCP limits',
      },
      {
        id: 'e2ee-recovery-escrow-revocation-and-opacity',
        title: 'E2EE trustee recovery, device revocation & sealed vault files',
      },
    ],
    id: 'read-isolation',
  },
  {
    canaries: [
      { id: 'agent-confinement', title: 'Propose-only agent confinement' },
      { id: 'mutation-budgets', title: 'Agent mutation budgets' },
      { id: 'multi-agent-room', title: 'Multi-agent room isolation' },
      { id: 'procedure-enforcement', title: 'Procedure step enforcement' },
      {
        id: 'context-chips-command-bar',
        title: 'Context chip & command bar scope',
      },
      {
        id: 'agent-composer-security',
        title: 'Agent composer skills, DLP & steer receipts',
      },
      {
        id: 'agent-workspace-trust-kernel',
        title: 'Agent workspace trust kernel & managed policy',
      },
      {
        id: 'agent-starter-trust-boundary',
        title: 'Agent starter tenant, HITL & handoff boundary',
      },
      {
        id: 'agent-artifact-workspace-security',
        title: 'Agent artifact section locks, policy caps & scoped shares',
      },
      {
        id: 'mcp-apps-security',
        title: 'MCP Apps CSP locks, pinned widgets & prompt isolation',
      },
      {
        id: 'artifact-ux-share-remix-security',
        title: 'Artifact design locks & scoped Share/Remix forks',
      },
      {
        id: 'smart-chips-oauth-isolation',
        title: 'Live smart chip OAuth isolation',
      },
      {
        id: 'smart-chips-writeback-acl-and-pinning',
        title: 'Smart chip write-back ACLs & Salesforce domain pinning',
      },
      { id: 'ink-loop-review-gate', title: 'Ink-loop review gate' },
      {
        id: 'board-overlay-isolation',
        title: 'Board overlay isolation & frame locks',
      },
      {
        id: 'live-blocks-security',
        title: 'Live Blocks admission, projections & receipts',
      },
      {
        id: 'workspace-branch-inbox-and-refactor-locks',
        title:
          'Branch review inbox, refactor locks & scoped cross-doc comments',
      },
      {
        id: 'workspace-query-fts-acl-and-cursor-isolation',
        title: 'Workspace search ACLs, signed cursors & scoped totals',
      },
      {
        id: 'workspace-schemas-lock-redaction-and-formula-sandbox',
        title: 'Workspace schema locks, field redaction & formula sandbox',
      },
      {
        id: 'workspace-ai-agent-access-grant-and-scheduled-non-escalation',
        title: 'Workspace AI agent access grants & scheduled-task limits',
      },
      {
        id: 'ai-block-prompt-injection-and-cloudsafe-egress',
        title: 'AI Block prompt-injection guard & private-data egress block',
      },
      {
        id: 'agent-memory-firewall-taint-isolation-incognito-gdpr',
        title:
          'Agent memory poisoning guard, project isolation, Incognito & GDPR forget',
      },
    ],
    id: 'agents',
  },
  {
    canaries: [
      {
        id: 'revision-pinned-approvals',
        title: 'Revision-pinned approvals',
      },
      {
        id: 'formal-approvals-governance',
        title: 'Formal approvals & signed receipts',
      },
      {
        id: 'signed-comparison-receipts',
        title: 'Signed comparison receipts',
      },
      { id: 'guardrail-enforcement', title: 'Compliance guardrails' },
      {
        id: 'playbook-ethical-wall-and-clause-lock',
        title: 'Clause playbook locks & ethical walls',
      },
      {
        id: 'template-firewall-signing',
        title: 'Locked templates & signing',
      },
      {
        id: 'row-automation-policy',
        title: 'Row automations & approval locks',
      },
      {
        id: 'voice-compliance-consent-pii-and-zero-audio',
        title: 'Voice consent gates, PII redaction & zero audio retention',
      },
    ],
    id: 'approvals',
  },
  {
    canaries: [
      {
        id: 'emailpress-paywall-and-broadcast-isolation',
        title: 'Emailpress paywall & broadcast isolation',
      },
      { id: 'comment-governance', title: 'Comment governance' },
      { id: 'gitsync-premerge-security', title: 'Git/MDX pre-merge gates' },
      { id: 'immutable-audit-chain', title: 'Immutable audit chain' },
      { id: 'compliance-pdf', title: 'Compliance PDF export' },
      {
        id: 'raster-image-region-redaction',
        title: 'Image region redaction',
      },
      {
        id: 'typst-pdf-real-compilation',
        title: 'Typst PDF/A compilation & metadata checks',
      },
      {
        id: 'workspace-migration-quarantine-dlp-and-cloudsafe',
        title: 'Workspace import quarantine & automatic DLP tagging',
      },
      {
        id: 'enrichment-firewall-and-linked-view-redaction',
        title: 'AI Autofill column scoping, spend caps & redacted linked views',
      },
      {
        id: 'workspace-blobs-acl-quarantine-and-worm-gc',
        title: 'Workspace file ACLs, upload quarantine & audit-safe cleanup',
      },
      {
        id: 'doc-share-commenter-fence-link-expiry-and-export-gate',
        title:
          'Role-scoped share links, suggest-only commenters & export blocks',
      },
      {
        id: 'print-chrome-classification-watermark-and-line-seal',
        title:
          'Print classification banners, locked line numbers & viewer watermarks',
      },
      {
        id: 'format-transfer-canary-bleed-and-org-block-lock',
        title:
          'Style-only format transfer, org block approval locks & signed receipts',
      },
      {
        id: 'doc-audio-redaction-cache-cloudsafe-and-receipt',
        title:
          'Document audio redaction before speech, tab ACLs & cache isolation',
      },
      {
        id: 'agent-automations-firewall',
        title:
          'Unattended automations: Always Ask pauses, policy locks & run-time ACL checks',
      },
      {
        id: 'deep-research-egress-firewall',
        title:
          'Deep Research egress firewall: SSRF blocking, secret-taint DLP, spotlighting & signed audits',
      },
    ],
    id: 'publishing',
  },
];

export const BUSINESS_CANARY_COUNT = BUSINESS_CANARY_GROUPS.reduce(
  (total, group) => total + group.canaries.length,
  0
);

export const PRO_TEMPLATES: readonly ProTemplateItem[] = [
  {
    availability: 'available',
    cloneCommand: 'git clone https://github.com/plate-plus/potion.git',
    demoHref: 'https://potion.platejs.org',
    description:
      'Notion-style collaborative workspace template on Plate, TanStack Start, Cloudflare Workers, D1, and Durable Object sync.',
    docsHref: '/docs/pro/templates',
    name: 'potion',
    repoUrl: 'https://github.com/plate-plus/potion',
    title: 'Potion',
  },
  {
    availability: 'early-access',
    cloneCommand: 'git clone https://github.com/plate-plus/paper.git',
    demoHref: 'https://paper.platejs.org',
    description:
      'Paginated document and review workspace template on Plate with paged layout, tracked suggestions, margin comments, and DOCX round-trip.',
    docsHref: '/docs/pro/templates',
    name: 'paper',
    repoUrl: 'https://github.com/plate-plus/paper',
    title: 'Paper',
  },
  {
    availability: 'early-access',
    cloneCommand: 'git clone https://github.com/plate-plus/agent.git',
    demoHref: 'https://agent.platejs.org',
    description:
      'Next.js 16 + AI SDK v7 agent workspace template with rich PromptEditor, live Docs/Board/Ink/Table artifacts, Better Auth, D1 persistence, and Durable Object sync.',
    docsHref: '/docs/pro/templates',
    name: 'agent',
    repoUrl: 'https://github.com/plate-plus/agent',
    title: 'Plate Agent',
  },
];

export const PRO_SLICES: readonly ProSliceItem[] = [
  {
    category: 'workspace',
    demoHref: '/blocks/agent-skills-tasks-demo',
    description:
      'Self-hosted Cloudflare Worker for user-authored agent skills, scheduled tasks, Always Ask pause and resume, an encrypted connector vault for GitHub, Slack, and MCP, and Business policy hooks that fail closed.',
    docHref: '/docs/pro/slices/agent-automations',
    files: [
      '@lib/agent-automations/agent-automation-engine.ts',
      '@lib/agent-automations/agent-automations-store.ts',
      '@lib/agent-automations/agent-automations-worker.ts',
      '@lib/agent-automations/README.md',
    ],
    infra: 'Cloudflare Workers + D1 + Cron Triggers',
    name: 'agent-automations',
    registryDependencies: [
      '@plate/agent-automation-engine',
      '@plate/agent-automations',
      '@plate/agent-automations-static',
    ],
    relatedPluginHref: '/docs/agent-automations',
    title: 'Agent Automations & Scheduled Tasks',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/agent-projects-memory-demo',
    description:
      'Self-hosted Cloudflare Worker with D1 or Postgres storage for project instructions and files, searchable memory with source citations, Incognito sessions that store nothing, memory import, and thread branch checkpoints.',
    docHref: '/docs/pro/slices/agent-memory',
    files: [
      '@lib/agent-memory/agent-memory-engine.ts',
      '@lib/agent-memory/agent-memory-store.ts',
      '@lib/agent-memory/agent-memory-worker.ts',
      '@lib/agent-memory/README.md',
    ],
    infra: 'Cloudflare Workers + D1 or Postgres',
    name: 'agent-memory',
    registryDependencies: [
      '@plate/agent-memory-engine',
      '@plate/agent-memory',
      '@plate/agent-memory-static',
    ],
    relatedPluginHref: '/docs/agent-memory',
    title: 'Agent Projects, Memory & Thread Branching Worker',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/agent-starter-demo',
    description:
      'Production Next.js 16 + AI SDK v7 agent workspace starter with D1 or Postgres persistence, Upstash rate limiting, fail-closed auth, real-time sync tokens, multi-question human approvals, and an upgrade generator.',
    docHref: '/docs/pro/slices/agent-starter',
    files: [
      '@lib/agent-starter/agent-starter-engine.ts',
      '@lib/agent-starter/starter-topology.ts',
      '@lib/agent-starter/starter-store.ts',
      '@lib/agent-starter/starter-api.ts',
      '@lib/agent-starter/starter-blueprint.ts',
      '@lib/agent-starter/README.md',
    ],
    infra:
      'Next.js 16 (Cloudflare Workers + D1/DO or Vercel Hybrid + Postgres)',
    name: 'agent-starter',
    registryDependencies: ['@plate/agent-starter'],
    relatedPluginHref: '/docs/pro/templates',
    title: 'Plate Agent Starter',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/chat-doc-artifact-demo',
    description:
      'Standalone Cloudflare Worker and D1 store for live Plate agent artifacts, per-turn checkpoints, safe rewind, and versioned share links.',
    docHref: '/docs/pro/slices/agent-workspace',
    files: [
      '@lib/agent-workspace/agent-workspace-engine.ts',
      '@lib/agent-workspace/agent-workspace-worker.ts',
      '@lib/agent-workspace/README.md',
    ],
    infra: 'Cloudflare Worker + D1',
    name: 'agent-workspace',
    registryDependencies: [],
    relatedPluginHref: '/docs/ai',
    title: 'Agent Artifact Workspace & Share Worker',
  },
  {
    category: 'governance',
    demoHref: '/blocks/approvals-demo',
    description:
      'Approvals that keep locked content intact, CODEOWNERS quorum sign-offs, a scheduled freshness check, and a D1 Worker handler.',
    docHref: '/docs/pro/slices/approvals',
    files: [
      '@lib/approvals/approval-engine.ts',
      '@lib/approvals/approval-workflow.ts',
      '@lib/approvals/approval-worker.ts',
      '@lib/approvals/README.md',
    ],
    infra: 'Cloudflare Worker + D1 + Cron Trigger',
    name: 'approvals',
    registryDependencies: [],
    relatedPluginHref: '/docs/lock',
    title: 'Formal Approvals & Verified Freshness',
  },
  {
    category: 'collaboration',
    demoHref: '/blocks/board-demo',
    description:
      'Visual canvas workspace with seven shape types, bounded spatial agent tools, per-viewer overlay sync, and a chat-to-canvas D1 Worker.',
    docHref: '/docs/pro/slices/board-workspace',
    files: [
      '@lib/board/agent-canvas-engine.ts',
      '@lib/board/board-workspace.ts',
      '@lib/board/board-overlay.ts',
      '@lib/board/board-agent-tools.ts',
      '@lib/board/board-canvas-handler.ts',
      '@lib/board/README.md',
    ],
    infra: 'Browser + Cloudflare DO room (optional AI agent)',
    name: 'board-workspace',
    registryDependencies: ['@plate/board', '@plate-pro/collab-do'],
    relatedPluginHref: '/docs/board',
    title: 'Board Workspace & Spatial Agent',
  },
  {
    category: 'governance',
    demoHref: '/blocks/branch-review-inbox-demo',
    description:
      'Cloudflare Worker and D1 store for a multi-doc branch review inbox, cross-doc comment triage, an MCP coding-agent loop, and hook snippets for Claude Code, Cursor, and T3 Code.',
    docHref: '/docs/pro/slices/branch-review',
    files: [
      '@lib/branch-review/branch-inbox-engine.ts',
      '@lib/branch-review/branch-review-store.ts',
      '@lib/branch-review/branch-review-worker.ts',
      '@lib/branch-review/branch-review-mcp.ts',
      '@lib/branch-review/README.md',
    ],
    infra: 'Cloudflare Workers + D1',
    name: 'branch-review',
    registryDependencies: [
      '@plate/branch-inbox-engine',
      '@plate/workspace-branch-inbox',
      '@plate/diff',
    ],
    relatedPluginHref: '/docs/diff',
    title: 'Branch Review Inbox & MCP Hooks',
  },
  {
    category: 'governance',
    demoHref: '/blocks/mobile-diff-demo',
    description:
      'Word .docx tracked-change intake (propose and direct redline modes) and multi-author change-request review helpers.',
    docHref: '/docs/pro/slices/change-requests',
    files: [
      '@lib/change-requests/change-request-intake.ts',
      '@lib/change-requests/change-request-review.ts',
      '@lib/change-requests/README.md',
    ],
    infra: 'Browser or Node.js / Edge Worker',
    name: 'change-requests',
    registryDependencies: ['@plate/diff', '@plate/suggestion-review-bar'],
    relatedPluginHref: '/docs/diff',
    title: 'Change Requests & Word Redlines',
  },
  {
    category: 'publishing',
    demoHref: '/blocks/citations-demo',
    description:
      'BibTeX/CSL-JSON parser, cross-reference indexer, and multi-target Typst, CSP-locked Tufte HTML, and Word OOXML SEQ/REF citation compiler Worker.',
    docHref: '/docs/pro/slices/citations',
    files: [
      '@lib/citations/citations-engine.ts',
      '@lib/citations/citation-compiler.ts',
      '@lib/citations/citations-worker.ts',
      '@lib/citations/README.md',
    ],
    infra: 'Cloudflare Worker or Node.js',
    name: 'citations',
    registryDependencies: [],
    relatedPluginHref: '/docs/footnote',
    title: 'Multi-Target Citations & BibTeX/CSL',
  },
  {
    category: 'collaboration',
    description:
      'Hibernatable Cloudflare Durable Object document room with SQLite storage, debounced D1 projection, signed tokens, and an MCP endpoint.',
    docHref: '/docs/pro/slices/collab-do',
    files: [
      '@lib/sync/document-room.ts',
      '@lib/sync/room-token.ts',
      '@lib/sync/agent-room-mcp.ts',
      '@lib/sync/README.md',
    ],
    infra: 'Cloudflare Workers + Durable Objects (SQLite) + D1',
    name: 'collab-do',
    registryDependencies: [
      '@plate/remote-cursor-overlay',
      '@plate/sync-status-indicator',
      '@plate/sync-review',
      '@plate/agent-trace-drawer',
    ],
    relatedPluginHref: '/docs/sync',
    title: 'Cloudflare DO Collab & MCP Room',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/context-chips-demo',
    description:
      'Multi-source @ context registry, server-side mention expander with untrusted-data framing, and parameterized command runner.',
    docHref: '/docs/pro/slices/context-chips',
    files: [
      '@lib/plate-pro/context-sources.ts',
      '@lib/plate-pro/context-expander.ts',
      '@lib/plate-pro/agent-policy-engine.ts',
      '@lib/plate-pro/workspace-policy-presets.ts',
      '@lib/plate-pro/README.md',
    ],
    infra: 'Browser + server route or Edge Worker',
    name: 'context-chips',
    registryDependencies: ['@plate/prompt-editor', '@plate/command-bar'],
    relatedPluginHref: '/docs/prompt-editor',
    title: 'Context Chips & Command Bar',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/records-demo',
    description:
      'Table, board, timeline, calendar, gallery, pivot, chart, dashboard, feed, and map views with an exact-decimal formula engine, AI Autofill, multi-source linked views, auto-ID sequences, sandboxed chart and map endpoints, and D1 or Postgres handlers.',
    docHref: '/docs/pro/slices/database-block',
    files: [
      '@lib/database/database-block.ts',
      '@lib/database/records-engine.ts',
      '@lib/database/records-handler.ts',
      '@lib/database/autofill-views-engine.ts',
      '@lib/database/autofill-views-worker.ts',
      '@lib/database/README.md',
    ],
    infra: 'Cloudflare Worker (D1) or Postgres + DO room',
    name: 'database-block',
    registryDependencies: ['@plate/editor', '@plate-pro/collab-do'],
    relatedPluginHref: '/docs/table',
    title: 'Database Block & Records Engine',
  },
  {
    category: 'publishing',
    demoHref: '/blocks/deck-demo',
    description:
      'Turns Plate documents into slides with 4 themes, standalone HTML decks, 16:9 PDF handouts, and a presenter sync room.',
    docHref: '/docs/pro/slices/deck',
    files: [
      '@lib/deck/deck-projection.ts',
      '@lib/deck/deck-compiler.ts',
      '@lib/deck/deck-room.ts',
      '@lib/deck/README.md',
    ],
    infra: 'Cloudflare Worker + Durable Object + Browser Rendering (PDF)',
    name: 'deck',
    registryDependencies: [],
    relatedPluginHref: '/docs/deck',
    title: 'Slide Deck Compiler & Presenter Room',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/deep-research-demo',
    description:
      'Self-hosted Cloudflare Worker + D1/Cron Deep Research engine with editable plans, Effort/Persistent budget caps, BYO Tavily/Exa/Brave/Firecrawl/MCP adapters, per-hop SSRF fetch, verified Plate citations, and Business ResearchEgressFirewall hooks.',
    docHref: '/docs/pro/slices/deep-research',
    files: [
      '@lib/deep-research/deep-research-engine.ts',
      '@lib/deep-research/deep-research-store.ts',
      '@lib/deep-research/deep-research-worker.ts',
      '@lib/deep-research/README.md',
    ],
    infra: 'Cloudflare Workers + D1 + Cron Triggers',
    name: 'deep-research',
    registryDependencies: [
      '@plate/deep-research-engine',
      '@plate/deep-research',
      '@plate/deep-research-static',
    ],
    relatedPluginHref: '/docs/deep-research',
    title: 'Deep Research Resumable Worker',
  },
  {
    category: 'governance',
    demoHref: '/blocks/blackout-redaction-demo',
    description:
      'Audience document projection across headings and tabs, deterministic + pluggable AI PII and privileged-clause detection, clean DOCX/HTML/Markdown export, and counterparty sub-room reconciliation.',
    docHref: '/docs/pro/slices/disclosure',
    files: [
      '@lib/disclosure/disclosure.ts',
      '@lib/disclosure/pii-detector.ts',
      '@lib/disclosure/counterparty-room.ts',
      '@lib/disclosure/README.md',
    ],
    infra: 'Node.js or Cloudflare Worker / DO sub-rooms',
    name: 'disclosure',
    registryDependencies: [],
    relatedPluginHref: '/docs/lock',
    title: 'Audience Disclosure, PII Detector & Clean Export',
  },
  {
    category: 'publishing',
    demoHref: '/blocks/doc-audio-demo',
    description:
      'Self-hosted Cloudflare Worker that turns documents into narrated audio and 2-speaker Audio Overviews, with paragraph-synced captions, range streaming, bring-your-own TTS keys, and Business policy hooks that fail closed.',
    docHref: '/docs/pro/slices/doc-audio',
    files: [
      '@lib/doc-audio/doc-audio-engine.ts',
      '@lib/doc-audio/doc-audio-store.ts',
      '@lib/doc-audio/doc-audio-worker.ts',
      '@lib/doc-audio/README.md',
    ],
    infra: 'Cloudflare Workers + D1 + private R2 + BYOK TTS',
    name: 'doc-audio',
    registryDependencies: [
      '@plate/doc-audio-engine',
      '@plate/doc-audio',
      '@plate/doc-audio-static',
    ],
    relatedPluginHref: '/docs/media',
    title: 'Document Audio Overviews & Audience-Keyed TTS Worker',
  },
  {
    category: 'collaboration',
    demoHref: '/blocks/doc-share-demo',
    description:
      'Self-hosted Cloudflare Worker for Viewer, Commenter, and Editor roles, expiring guest share links, server-enforced export blocks, comment tasks, named version history, two-doc compare, and a Paper/Potion client.',
    docHref: '/docs/pro/slices/doc-share',
    files: [
      '@lib/doc-share/doc-share-engine.ts',
      '@lib/doc-share/doc-share-store.ts',
      '@lib/doc-share/doc-share-worker.ts',
      '@lib/doc-share/README.md',
    ],
    infra: 'Cloudflare Workers + D1 + Durable Object room tokens',
    name: 'doc-share',
    registryDependencies: [
      '@plate/doc-share-engine',
      '@plate/doc-share',
      '@plate/doc-share-static',
    ],
    relatedPluginHref: '/docs/doc-share',
    title:
      'Role-Scoped Share Links, Comment Tasks & Named Version Compare Worker',
  },
  {
    category: 'publishing',
    description:
      'Publishes workspaces as /llms.txt, Markdown, print-styled HTML, Typst, and PDF with captions, cross-references, and line numbers, rendered by Cloudflare Browser Rendering, self-hosted Gotenberg, or Typst WASM.',
    docHref: '/docs/pro/slices/docs-press',
    files: [
      '@lib/press/page-chrome-engine.ts',
      '@lib/press/page-chrome-press.ts',
      '@lib/press/page-css.ts',
      '@lib/press/typst-compiler.ts',
      '@lib/press/gotenberg-adapter.ts',
      '@lib/press/docker-compose.gotenberg.yml',
      '@lib/press/llms-compiler.ts',
      '@lib/press/pdf-worker.ts',
      '@lib/press/README.md',
    ],
    infra:
      'Cloudflare Worker + Browser Rendering, Gotenberg v9 Docker, or Typst WASM/CLI',
    name: 'docs-press',
    registryDependencies: [],
    relatedPluginHref: '/docs/static',
    title: 'Docs Publisher & PDF Press Worker',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/document-tabs-demo',
    description:
      '3-level nested document tabs engine, multi-tab /llms.txt and .md compiler with cross-tab links, and Cloudflare Worker/D1 handler.',
    docHref: '/docs/pro/slices/document-tabs',
    files: [
      '@lib/document-tabs/document-tabs-engine.ts',
      '@lib/document-tabs/document-tabs-workspace.ts',
      '@lib/document-tabs/document-tabs-worker.ts',
      '@lib/document-tabs/README.md',
    ],
    infra: 'Cloudflare Worker + D1',
    name: 'document-tabs',
    registryDependencies: ['@plate/document-tabs'],
    relatedPluginHref: '/docs/toc',
    title: 'Nested Document Tabs Workspace',
  },
  {
    category: 'collaboration',
    demoHref: '/blocks/local-sync-demo',
    description:
      'Self-hosted zero-knowledge backup Worker for encrypted vault archives, QR device pairing, M-of-N trustee recovery, and an offline recovery CLI.',
    docHref: '/docs/pro/slices/e2ee-vault',
    files: [
      '@lib/e2ee-vault/e2ee-vault-engine.ts',
      '@lib/e2ee-vault/e2ee-vault-store.ts',
      '@lib/e2ee-vault/e2ee-vault-worker.ts',
      '@lib/e2ee-vault/e2ee-vault-cli.ts',
      '@lib/e2ee-vault/README.md',
    ],
    infra: 'Cloudflare Worker + D1 + R2 + offline Node/Bun CLI',
    name: 'e2ee-vault',
    registryDependencies: [
      '@plate/e2ee-vault-engine',
      '@plate/e2ee-room-console',
      '@plate/recovery-kit-sheet',
      '@plate/local-sync-status',
    ],
    relatedPluginHref: '/docs/local-sync',
    title: 'Sovereign E2EE Vault Backup Worker & Offline CLI',
  },
  {
    category: 'publishing',
    demoHref: '/blocks/emailpress-demo',
    description:
      'Dual web and Outlook/Gmail/dark-mode email HTML compiler, Resend Batch/Broadcast adapter, subscriber gating, and RFC 8058 unsubscribe.',
    docHref: '/docs/pro/slices/emailpress',
    files: [
      '@lib/emailpress/emailpress-compiler.ts',
      '@lib/emailpress/emailpress-worker.ts',
      '@lib/emailpress/README.md',
    ],
    infra: 'Cloudflare Worker + D1 + Resend API',
    name: 'emailpress',
    registryDependencies: ['@plate/emailpress'],
    relatedPluginHref: '/docs/serializing',
    title: 'Newsletter & Email Dual-Publisher',
  },
  {
    category: 'collaboration',
    demoHref: '/blocks/discussion-demo',
    description:
      'Wide-screen margin comment and authored-suggestion density controller with fail-closed realtime comment sync.',
    docHref: '/docs/pro/slices/floating-discussion',
    files: [
      '@lib/discussion/floating-discussion-layout.ts',
      '@lib/discussion/comment-sync-bridge.ts',
      '@lib/discussion/README.md',
    ],
    infra: 'Browser + any Plate SyncServer or DO room',
    name: 'floating-discussion',
    registryDependencies: [
      '@plate/comment',
      '@plate/discussion',
      '@plate/suggestion',
    ],
    relatedPluginHref: '/docs/discussion',
    title: 'Floating Discussion & Comment Sync',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/format-blocks-demo',
    description:
      'Self-hosted Cloudflare Worker for org Building Blocks with two-person approval, org status dropdown presets, Match doc format and Match writing style with your own AI key, leak scanning on style examples, and a Paper-ready client.',
    docHref: '/docs/pro/slices/format-blocks',
    files: [
      '@lib/format-blocks/format-blocks-engine.ts',
      '@lib/format-blocks/format-blocks-store.ts',
      '@lib/format-blocks/format-blocks-worker.ts',
      '@lib/format-blocks/README.md',
    ],
    infra: 'Cloudflare Workers + D1',
    name: 'format-blocks',
    registryDependencies: [
      '@plate/dropdown-chip',
      '@plate/format-blocks',
      '@plate/format-blocks-static',
      '@plate/format-blocks-engine',
    ],
    relatedPluginHref: '/docs/format-blocks',
    title: 'Org Building Blocks, Dropdown Presets & Style Transfer Worker',
  },
  {
    category: 'publishing',
    demoHref: '/blocks/gitsync-demo',
    description:
      'Source-span .md/.mdx diff-minimal patcher, GitHub App and GitLab provider adapters, webhook verifiers, 3-way conflict detector, and Worker/D1 sync handler.',
    docHref: '/docs/pro/slices/gitsync',
    files: [
      '@lib/gitsync/gitsync-engine.ts',
      '@lib/gitsync/git-provider.ts',
      '@lib/gitsync/vault-bridge-sync.ts',
      '@lib/gitsync/gitsync-worker.ts',
      '@lib/gitsync/README.md',
    ],
    infra: 'Cloudflare Worker + D1 + GitHub App or GitLab token',
    name: 'gitsync',
    registryDependencies: [],
    relatedPluginHref: '/docs/markdown',
    title: 'Git/MDX Sync & Living RFCs',
  },
  {
    category: 'governance',
    demoHref: '/blocks/guardrails-demo',
    description:
      'Evasion-resistant rulepack engine, Vale importer, LanguageTool and grounded LLM adapters with DLP scrubbing, and Check Worker.',
    docHref: '/docs/pro/slices/guardrails',
    files: [
      '@lib/guardrails/guardrails-engine.ts',
      '@lib/guardrails/rulepack-compiler.ts',
      '@lib/guardrails/languagetool-adapter.ts',
      '@lib/guardrails/llm-guardrail-adapter.ts',
      '@lib/guardrails/guardrails-worker.ts',
      '@lib/guardrails/README.md',
    ],
    infra: 'Cloudflare Worker or Node.js (optional LanguageTool / LLM)',
    name: 'guardrails',
    registryDependencies: [],
    relatedPluginHref: '/docs/lint',
    title: 'Compliance Guardrails & Check Worker',
  },
  {
    category: 'collaboration',
    demoHref: '/blocks/ink-demo',
    description:
      'End-to-end handwriting annotation and server-side AI review loop that pairs Plate ink with sync-server agents.',
    docHref: '/docs/pro/slices/ink-loop',
    files: [
      '@lib/ink/ink-review-agent.ts',
      '@lib/ink/ink-loop-worker.ts',
      '@lib/ink/README.md',
    ],
    infra: 'Cloudflare Worker + Durable Object + vision LLM',
    name: 'ink-loop',
    registryDependencies: [
      '@plate/ink',
      '@plate/ink-dock',
      '@plate/suggestion',
      '@plate-pro/collab-do',
    ],
    relatedPluginHref: '/docs/ink',
    title: 'Ink-Loop Handwriting Review Room',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/live-block-demo',
    description:
      '47 curated Plate-styled components, a zero-JS server renderer, a Worker for streamed specs, vision, and explainer packs, conflict-safe actions, and Records, Board, and MCP bindings.',
    docHref: '/docs/pro/slices/live-blocks',
    files: [
      '@lib/live-blocks/live-blocks-catalog.ts',
      '@lib/live-blocks/live-blocks-registry.tsx',
      '@lib/live-blocks/live-blocks-static.tsx',
      '@lib/live-blocks/live-blocks-worker-engine.ts',
      '@lib/live-blocks/live-blocks-worker-handler.ts',
      '@lib/live-blocks/live-blocks-bindings.ts',
      '~/tests/e2e/live-blocks.spec.ts',
      '@lib/live-blocks/README.md',
    ],
    infra: 'Cloudflare Worker + D1 (optional vision LLM)',
    name: 'live-blocks',
    registryDependencies: ['@plate/live-block'],
    relatedPluginHref: '/docs/live-block',
    title: 'Generative UI Live Blocks Pro & Worker',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/mcp-app-artifact-demo',
    description:
      'Standalone Cloudflare Worker that sandboxes MCP Apps widgets on a separate origin, with signed launch tokens, compiled Content-Security-Policy headers, and theme sync.',
    docHref: '/docs/pro/slices/mcp-apps',
    files: [
      '@lib/mcp-apps/artifact-sandbox-engine.ts',
      '@lib/mcp-apps/mcp-apps-sandbox-worker.ts',
      '@lib/mcp-apps/README.md',
    ],
    infra: 'Cloudflare Worker (sandbox.<domain>)',
    name: 'mcp-apps',
    registryDependencies: ['@plate/artifact-sandbox'],
    relatedPluginHref: '/docs/ai',
    title: 'MCP Apps Cross-Origin Sandbox Proxy',
  },
  {
    category: 'governance',
    demoHref: '/blocks/meeting-to-spec-demo',
    description:
      'Botless browser and Electron audio capture, a D1 or in-memory session store, a Cloudflare Worker that never retains audio, and grounded EmailPress and Deck follow-ups.',
    docHref: '/docs/pro/slices/meeting-docs',
    files: [
      '@lib/meeting-docs/meeting-docs-engine.ts',
      '@lib/meeting-docs/audio-capture-adapters.ts',
      '@lib/meeting-docs/meeting-docs-store.ts',
      '@lib/meeting-docs/meeting-docs-worker.ts',
      '@lib/meeting-docs/README.md',
    ],
    infra:
      'Cloudflare Worker + D1 + zero-retention R2 (or direct stream) + BYOK ASR/LLM',
    name: 'meeting-docs',
    registryDependencies: [
      '@plate/meeting-docs-engine',
      '@plate/meeting-notes-workspace',
      '@plate/suggestion-review-bar',
      '@plate/reference',
    ],
    relatedPluginHref: '/docs/suggestion',
    title: 'Meeting-to-Tracked-Doc & Zero-Retention Audio Worker',
  },
  {
    category: 'governance',
    demoHref: '/blocks/playbook-demo',
    description:
      'Versioned legal clause playbook evaluation, stripped-DOCX re-anchoring, redline export with SHA-256 receipts, and Worker API.',
    docHref: '/docs/pro/slices/playbooks',
    files: [
      '@lib/playbooks/playbook-engine.ts',
      '@lib/playbooks/playbook-roundtrip.ts',
      '@lib/playbooks/playbook-workspace.ts',
      '@lib/playbooks/playbook-handler.ts',
      '@lib/playbooks/README.md',
    ],
    infra: 'Cloudflare Worker or Node.js + D1/KV',
    name: 'playbooks',
    registryDependencies: [
      '@plate-pro/change-requests',
      '@plate-pro/disclosure',
    ],
    relatedPluginHref: '/docs/diff',
    title: 'Clause Playbooks & Redline Round-Trip',
  },
  {
    category: 'workspace',
    description:
      '16 runnable Playwright browser proof suites covering typing, IME composition, slash menus, tables, two-tab sync, Ink, document sharing, Page Chrome pagination/sections/press routes, Format Blocks, document audio, agent project memory & branching, agent automations, deep research, and mobile viewports.',
    docHref: '/docs/pro/slices/playwright-suite',
    files: [
      '~/tests/e2e/plate-proof-suite.ts',
      '~/tests/e2e/page-chrome-proof-suite.ts',
      '~/tests/e2e/doc-audio-proof-suite.ts',
      '~/tests/e2e/agent-memory-proof-suite.ts',
      '~/tests/e2e/agent-automations-proof-suite.ts',
      '~/tests/e2e/deep-research-proof-suite.ts',
      '~/tests/e2e/plate-proof-suite.md',
    ],
    infra: 'Playwright test runner (local or CI)',
    name: 'playwright-suite',
    registryDependencies: ['@plate/editor'],
    relatedPluginHref: '/docs/unit-testing',
    title: 'Playwright UI & IME Proof Suite',
  },
  {
    category: 'workspace',
    description:
      'Expo + react-native-webview mobile companion with Better Auth Bearer sessions, SQLite offline outbox, DO sync, and native tabs.',
    docHref: '/docs/pro/slices/potion-mobile',
    files: [
      '@lib/mobile/mobile-auth.ts',
      '@lib/mobile/offline-sqlite-store.ts',
      '@lib/mobile/mobile-sync-gateway.ts',
      '@lib/mobile/potion-mobile-shell.ts',
      '@lib/mobile/README.md',
    ],
    infra: 'Expo + react-native-webview + Cloudflare DO sync',
    name: 'potion-mobile',
    registryDependencies: [
      '@plate/mobile-webview-bridge',
      '@plate-pro/collab-do',
    ],
    relatedPluginHref: '/docs/mobile',
    title: 'Potion Mobile Companion (Expo)',
  },
  {
    category: 'governance',
    demoHref: '/blocks/procedure-demo',
    description:
      'Procedure template compiler with revision pinning, enforced stop steps, field branching, and run tools for people and agents.',
    docHref: '/docs/pro/slices/procedures',
    files: [
      '@lib/procedures/procedure-blueprint.ts',
      '@lib/procedures/procedure-builder.ts',
      '@lib/procedures/README.md',
    ],
    infra: 'Browser + Node.js or Cloudflare Worker',
    name: 'procedures',
    registryDependencies: ['@plate/callout', '@plate/procedure-runner'],
    relatedPluginHref: '/docs/callout',
    title: 'Procedures & Workflow Run Engine',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/smart-chip-demo',
    description:
      'Smart-chip URL and field engine, GitHub, Linear, and HubSpot OAuth connectors with verified webhooks, and per-viewer Worker handlers.',
    docHref: '/docs/pro/slices/smart-chips',
    files: [
      '@lib/smart-chips/smart-chip-engine.ts',
      '@lib/smart-chips/smart-chip-connectors.ts',
      '@lib/smart-chips/smart-chip-worker.ts',
      '@lib/smart-chips/README.md',
    ],
    infra: 'Cloudflare Worker + D1/KV + OAuth provider credentials',
    name: 'smart-chips',
    registryDependencies: ['@plate/smart-chip'],
    relatedPluginHref: '/docs/link',
    title: 'Live External Smart Chips',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/reference-demo',
    description:
      'D1 backlink index, a transclusion resolver that stops on cycles, and a workspace citation drift scanner.',
    docHref: '/docs/pro/slices/sources',
    files: [
      '@lib/sources/shared.ts',
      '@lib/sources/backlink-index.ts',
      '@lib/sources/transclusion.ts',
      '@lib/sources/citation-drift.ts',
      '@lib/sources/README.md',
    ],
    infra: 'Cloudflare Worker + D1',
    name: 'sources',
    registryDependencies: [],
    relatedPluginHref: '/docs/reference',
    title: 'Backlink Index & Transclusion',
  },
  {
    category: 'collaboration',
    demoHref: '/blocks/synced-block-demo',
    description:
      'Two-way synced-block and Loop component engine, shared-root Plate plugin, D1 hub with conflict-safe revisions, voting, and Durable Object fan-out.',
    docHref: '/docs/pro/slices/synced-block',
    files: [
      '@lib/synced-block/synced-block-engine.ts',
      '@lib/synced-block/synced-block.ts',
      '@lib/synced-block/synced-block-worker.ts',
      '@lib/synced-block/README.md',
    ],
    infra: 'Cloudflare Worker + D1 + Durable Object fanout',
    name: 'synced-block',
    registryDependencies: ['@plate/editor', '@plate-pro/collab-do'],
    relatedPluginHref: '/docs/sync',
    title: 'Synced Blocks & Loop Components',
  },
  {
    category: 'publishing',
    demoHref: '/blocks/template-demo',
    description:
      'Freeze-time template compiler (if/else clauses, repeating rows, CSV mail-merge) plus D1 Workers for intake forms and sequential signing.',
    docHref: '/docs/pro/slices/templates',
    files: [
      '@lib/templates/template-compiler.ts',
      '@lib/templates/template-worker.ts',
      '@lib/templates/README.md',
    ],
    infra: 'Cloudflare Worker + D1',
    name: 'templates',
    registryDependencies: ['@plate/template'],
    relatedPluginHref: '/docs/field',
    title: 'Locked Templates & Batch Mail-Merge',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/vault-bridge-workbench-demo',
    description:
      '16-tool multi-vault MCP server, ACP client bridge, cross-vault memory search with privacy tags, hardened Node and browser file adapters, automatic Git snapshots, and a D1 Worker.',
    docHref: '/docs/pro/slices/vault-mcp',
    files: [
      '@lib/vault-mcp/vault-fs-adapters.ts',
      '@lib/vault-mcp/vault-memory-router.ts',
      '@lib/vault-mcp/vault-autogit.ts',
      '@lib/vault-mcp/vault-mcp-server.ts',
      '@lib/vault-mcp/vault-mcp-worker.ts',
      '@lib/vault-mcp/README.md',
    ],
    infra: 'Cloudflare Worker + D1 FTS5 or local stdio/HTTP',
    name: 'vault-mcp',
    registryDependencies: ['@plate-pro/gitsync'],
    relatedPluginHref: '/docs/workspace',
    title: 'Multi-Vault MCP, ACP & CloudSafe Memory Router',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/workspace-ai-chat-demo',
    description:
      'Standalone Cloudflare Worker for scheduled AI tasks with daily caps, AI Block refresh proposals and approvals, pages and workspace skills as instructions, per-page agent access from the Share modal, and SSRF-safe bring-your-own LLM calls.',
    docHref: '/docs/pro/slices/workspace-ai',
    files: [
      '@lib/workspace-ai/workspace-ai-engine.ts',
      '@lib/workspace-ai/ai-block-engine.ts',
      '@lib/workspace-ai/workspace-ai-store.ts',
      '@lib/workspace-ai/workspace-ai-worker.ts',
      '@lib/workspace-ai/README.md',
    ],
    infra: 'Cloudflare Workers + D1 + Cron Trigger',
    name: 'workspace-ai',
    registryDependencies: [
      '@plate/workspace-ai-engine',
      '@plate/workspace-ai-drawer',
      '@plate/workspace-ai-drawer-static',
    ],
    relatedPluginHref: '/docs/ai',
    title: 'Workspace AI Companion Chat & Scheduled Tasks Worker',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/workspace-migrator-demo',
    description:
      'Standalone Cloudflare Worker that imports from Notion, Confluence, GitBook, and Mintlify in batches, re-hosts assets in R2, and quarantines risky files for Business.',
    docHref: '/docs/pro/slices/workspace-migrator',
    files: [
      '@lib/workspace-migrator/workspace-migrator-engine.ts',
      '@lib/workspace-migrator/source-connectors.ts',
      '@lib/workspace-migrator/workspace-migrator-store.ts',
      '@lib/workspace-migrator/workspace-migrator-worker.ts',
      '@lib/workspace-migrator/README.md',
    ],
    infra: 'Cloudflare Workers + D1 + R2',
    name: 'workspace-migrator',
    registryDependencies: [
      '@plate/workspace-migrator-engine',
      '@plate/workspace-migrator',
    ],
    relatedPluginHref: '/docs/markdown',
    title: 'Workspace Migrator & Asset Re-Hosting Worker',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/supertags-demo',
    description:
      'Standalone Cloudflare Worker and D1 store for typed workspace records, JSON queries with cursor pagination, bounded formulas, and button actions ready for Business guards.',
    docHref: '/docs/pro/slices/workspace-types',
    files: [
      '@lib/workspace-types/supertags-engine.ts',
      '@lib/workspace-types/workspace-types-store.ts',
      '@lib/workspace-types/workspace-types-query.ts',
      '@lib/workspace-types/workspace-types-worker.ts',
      '@lib/workspace-types/README.md',
    ],
    infra: 'Cloudflare Workers + D1',
    name: 'workspace-types',
    registryDependencies: ['@plate/supertags-engine', '@plate/supertags'],
    relatedPluginHref: '/docs/records',
    title: 'Workspace Supertags & .base D1/JSON1 Worker',
  },
];

export const PRO_SKILLS: readonly SkillCatalogItem[] = [
  {
    description:
      '1-command Cloudflare Workers, Durable Objects, D1, R2, Cron Triggers, and Browser Run deploy (v1.44.0) with live deep-research, agent-automations, agent-memory, doc-audio, format-blocks, print-chrome, and workspace smoke verification.',
    name: 'plate-deploy-cloudflare',
    tier: 'pro',
    title: 'Deploy Plate on Cloudflare Workers',
  },
  {
    description:
      'Build, validate, and submit a self-hosted Expo + react-native-webview Potion Mobile companion with EAS.',
    name: 'plate-deploy-expo',
    tier: 'pro',
    title: 'Deploy Potion Mobile with Expo EAS',
  },
  {
    description:
      'Deploy a Next.js Plate frontend to Vercel paired with a Cloudflare DO or Postgres WebSocket sync sidecar.',
    name: 'plate-deploy-vercel',
    tier: 'pro',
    title: 'Deploy Plate on Vercel',
  },
  {
    description:
      'Upgrade customized Plate apps across releases using 3-way plate sync, codemods, migrations, and Playwright proof.',
    name: 'plate-upgrade',
    tier: 'pro',
    title: 'Continuous Plate Upgrade Playbook',
  },
];

export const BUSINESS_MODULES: readonly BusinessModuleItem[] = [
  {
    description:
      'Unified server security policy kernel: wire-level redaction, multi-root tab and synced-block ACLs, propose-only agent sandboxes, mutation budgets, revision-pinned approvals, and append-only SHA-256 audit chains.',
    docHref: '/docs/business/security-kernel',
    files: [
      'src/server/plate-security/security-kernel/index.ts',
      'src/server/plate-security/security-kernel/*.ts',
      'src/server/plate-security/security-kernel/README.md',
    ],
    infra: 'Self-hosted Cloudflare Workers / Node.js / VPC sync server',
    name: 'security-kernel',
    registryDependencies: [],
    title: 'Plate Business Security Kernel',
  },
  {
    description:
      'Zero-network Compliance PDF worker: irreversible redaction, SSRF-safe media inlining, offline Chromium or Typst rendering, forensic watermarks, metadata scrub, and a signed SHA-256 attestation.',
    docHref: '/docs/business/compliance-pdf',
    files: [
      'src/server/plate-security/compliance-pdf/index.ts',
      'src/server/plate-security/compliance-pdf/*.ts',
      'src/server/plate-security/compliance-pdf/README.md',
    ],
    infra: 'Self-hosted Cloudflare Worker / Playwright / Typst (zero egress)',
    name: 'compliance-pdf',
    registryDependencies: ['@plate-business/security-kernel'],
    title: 'Compliance PDF Worker',
  },
  {
    description: `${BUSINESS_CANARY_COUNT} deterministic must-fail security canaries and PlateSecurityProfile CI verifier for plate verify --suite sync-security,ai-sandbox,agent-workspace,live-blocks,mcp-apps,artifact-share,workspace-sync,markdown-vault,workspace-query,workspace-blobs,voice-compliance,workspace-schemas,e2ee-recovery,workspace-migration,workspace-ai,ai-blocks,doc-share,scoped-lens,print-chrome,format-transfer,doc-audio,agent-memory,agent-automations,deep-research.`,
    docHref: '/docs/business/security-proof',
    files: [
      'src/server/plate-security/security-proof/index.ts',
      'src/server/plate-security/security-proof/README.md',
    ],
    infra: 'Local runner or GitHub Actions / CI',
    name: 'security-proof',
    registryDependencies: [
      '@plate-business/security-kernel',
      '@plate-business/compliance-pdf',
    ],
    title: `Security Proof Pack (${BUSINESS_CANARY_COUNT} Canaries)`,
  },
];

export const BUSINESS_SKILLS: readonly SkillCatalogItem[] = [
  {
    description: `Audit and harden self-hosted Plate sync servers, agent sandboxes, ACL boundaries, and Compliance PDF exports against all ${BUSINESS_CANARY_COUNT} security canaries.`,
    name: 'plate-security-hardening',
    tier: 'business',
    title: 'Plate Security Hardening',
  },
];

export const PRO_SLICE_COUNT = PRO_SLICES.length;

export const PLATE_CLI_COMMAND = 'npx @platejs/cli@beta';

export function getProSliceInstallCommand(slug: string): string {
  return `npx shadcn@latest add @plate-pro/${slug}`;
}

export function getProSliceSyncCommand(slug: string): string {
  return `${PLATE_CLI_COMMAND} sync @plate-pro/${slug}`;
}

export function getProSkillSyncCommand(
  apiUrl: string,
  skillName?: string
): string {
  const base = `${PLATE_CLI_COMMAND} skills sync --registry ${apiUrl}/skills/pro --token-env PLATE_API_KEY`;

  return skillName ? `${base} --skills ${skillName}` : base;
}

export function getBusinessModuleInstallCommand(slug: string): string {
  return `${PLATE_CLI_COMMAND} sync @plate-business/${slug}`;
}

export function getBusinessAllModulesInstallCommand(): string {
  return `${PLATE_CLI_COMMAND} sync ${BUSINESS_MODULES.map((item) => `@plate-business/${item.name}`).join(' ')}`;
}

export function getBusinessSkillSyncCommand(apiUrl: string): string {
  return `${PLATE_CLI_COMMAND} skills sync --registry ${apiUrl}/skills/business --token-env PLATE_API_KEY`;
}

export function getPlateVerifyCommand(): string {
  return `PLATE_VERIFY_KEY=$PLATE_API_KEY ${PLATE_CLI_COMMAND} verify --suite editor,sync-security,ai-sandbox`;
}

export function getWhoamiCommand(apiUrl: string): string {
  return `curl -sS -H "Authorization: Bearer $PLATE_API_KEY" ${apiUrl}/whoami`;
}

export function getComponentsJsonSnippet(
  apiUrl: string,
  includeBusiness: boolean
): string {
  const bearerHeader = ['Bearer $', '{PLATE_API_KEY}'].join('');
  const registries: Record<
    string,
    { headers: { Authorization: string }; url: string }
  > = {
    '@plate-pro': {
      headers: {
        Authorization: bearerHeader,
      },
      url: `${apiUrl}/r/{name}.json`,
    },
  };

  if (includeBusiness) {
    registries['@plate-business'] = {
      headers: {
        Authorization: bearerHeader,
      },
      url: `${apiUrl}/r/business/{name}.json`,
    };
  }

  return JSON.stringify({ registries }, null, 2);
}

export function getCatalogAccess(entitlement: CatalogEntitlement) {
  const hasPro = entitlement.hasProBlueprints;
  const hasBusiness = entitlement.hasBusinessModules;
  const hasVerifyCi = entitlement.hasPlateVerifyCi;

  const unlockedCount =
    (hasPro
      ? PRO_TEMPLATES.length + PRO_SLICES.length + PRO_SKILLS.length
      : 0) +
    (hasBusiness ? BUSINESS_MODULES.length + BUSINESS_SKILLS.length : 0) +
    (hasVerifyCi ? 1 : 0);

  return {
    hasBusiness,
    hasPro,
    hasVerifyCi,
    unlockedCount,
  };
}
