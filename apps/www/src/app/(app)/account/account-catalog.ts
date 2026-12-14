import type { TemplateAppId } from '@/lib/template-demos';

export type AccountLocale = 'cn' | 'en';

export type ProSliceCategory =
  | 'collaboration'
  | 'governance'
  | 'publishing'
  | 'workspace';

export type ProSliceOutcome =
  | 'agents'
  | 'collab'
  | 'data'
  | 'governance'
  | 'platform'
  | 'publishing'
  | 'verification';

export type ProTemplateItem = {
  availability: 'available';
  cloneCommand: string;
  demoHref?: string;
  description: string;
  docsHref: string;
  name: TemplateAppId;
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
  outcome: ProSliceOutcome;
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

type BusinessCanaryGroupShape = {
  canaries: ReadonlyArray<{ id: string; title: string }>;
  id: BusinessCanaryGroupId;
};

export const BUSINESS_CANARY_GROUPS = [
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
          'Unattended automation Always Ask pauses, policy locks & run-time ACL checks',
      },
      {
        id: 'deep-research-egress-firewall',
        title:
          'Deep Research SSRF blocking, secret-taint DLP, spotlighting & signed audits',
      },
    ],
    id: 'publishing',
  },
] as const satisfies readonly BusinessCanaryGroupShape[];

export type BusinessCanaryId =
  (typeof BUSINESS_CANARY_GROUPS)[number]['canaries'][number]['id'];

export const BUSINESS_CANARY_COUNT = BUSINESS_CANARY_GROUPS.reduce(
  (total, group) => total + group.canaries.length,
  0
);

export const PRO_TEMPLATES: readonly ProTemplateItem[] = [
  {
    availability: 'available',
    cloneCommand: 'git clone https://github.com/plate-plus/space.git',
    demoHref: 'https://space.platejs.org',
    description:
      'TanStack Start collaborative web workspace on Cloudflare Workers with D1 storage and Durable Object sync. The monorepo also includes Early preview desktop (Electron 45.7 thin wrapper with native menus, multi-window support, custom macOS titlebar, @electron/fuses, and space:// deep links) and mobile (Expo SDK 58 companion with offline SQLite, Better Auth, Face ID lock, Durable Object sync, bundled offline Plate WebView editor, block-insert sheet, nested subpage tree, and Ask AI) apps with buyer-owned signing, EAS, and updater feeds.',
    docsHref: '/docs/pro/templates',
    name: 'space',
    repoUrl: 'https://github.com/plate-plus/space',
    title: 'Plate Space',
  },
  {
    availability: 'available',
    cloneCommand: 'git clone https://github.com/plate-plus/paper.git',
    demoHref: 'https://paper.platejs.org',
    description:
      'Standalone web app for paginated documents, tracked suggestions, margin comments, and DOCX round-trip.',
    docsHref: '/docs/pro/templates',
    name: 'paper',
    repoUrl: 'https://github.com/plate-plus/paper',
    title: 'Paper',
  },
  {
    availability: 'available',
    cloneCommand: 'git clone https://github.com/plate-plus/agent.git',
    demoHref: 'https://agent.platejs.org',
    description:
      'Standalone Next.js 16 and AI SDK v7 web app with PromptEditor, live Doc, Board, Ink, and Table artifacts, Better Auth, D1 storage, and Durable Object sync.',
    docsHref: '/docs/pro/templates',
    name: 'agent',
    repoUrl: 'https://github.com/plate-plus/agent',
    title: 'Plate Agent',
  },
];

export const PRO_SLICES = [
  {
    category: 'workspace',
    demoHref: '/blocks/agent-skills-tasks-demo',
    description:
      'Self-hosted Cloudflare Worker pack unifying live agent artifact workspaces with turn checkpoints and rewind, D1 or Postgres project instructions and searchable memory with Incognito mode and thread branching, and user-authored agent skills, scheduled tasks, Always Ask approvals, and an encrypted connector vault.',
    docHref: '/docs/pro/slices/agent-runtime',
    files: [
      '@lib/agent-runtime/agent-automations-client.ts',
      '@lib/agent-runtime/agent-automations-d1-catalog.ts',
      '@lib/agent-runtime/agent-automations-d1-store.ts',
      '@lib/agent-runtime/agent-automations-memory-store.ts',
      '@lib/agent-runtime/agent-automations-routes.ts',
      '@lib/agent-runtime/agent-automations-runner.ts',
      '@lib/agent-runtime/agent-automations-store-types.ts',
      '@lib/agent-runtime/agent-automations-store.ts',
      '@lib/agent-runtime/agent-automations-worker-types.ts',
      '@lib/agent-runtime/agent-automations-worker.ts',
      '@lib/agent-runtime/agent-memory-client.ts',
      '@lib/agent-runtime/agent-memory-d1-projects.ts',
      '@lib/agent-runtime/agent-memory-d1-store.ts',
      '@lib/agent-runtime/agent-memory-entries-routes.ts',
      '@lib/agent-runtime/agent-memory-inmemory-store.ts',
      '@lib/agent-runtime/agent-memory-postgres-store.ts',
      '@lib/agent-runtime/agent-memory-projects-routes.ts',
      '@lib/agent-runtime/agent-memory-recall-routes.ts',
      '@lib/agent-runtime/agent-memory-store-types.ts',
      '@lib/agent-runtime/agent-memory-store.ts',
      '@lib/agent-runtime/agent-memory-worker-types.ts',
      '@lib/agent-runtime/agent-memory-worker.ts',
      '@lib/agent-runtime/agent-workspace-artifacts.ts',
      '@lib/agent-runtime/agent-workspace-shares.ts',
      '@lib/agent-runtime/agent-workspace-store.ts',
      '@lib/agent-runtime/agent-workspace-types.ts',
      '@lib/agent-runtime/agent-workspace-worker.ts',
      '@lib/agent-runtime/worker-http.ts',
      '@lib/agent-runtime/README.md',
    ],
    infra: 'Cloudflare Workers + D1 (or Postgres for memory) + Cron Triggers',
    name: 'agent-runtime',
    outcome: 'agents',
    registryDependencies: [
      '@plate/agent-artifact-workspace',
      '@plate/agent-automations',
      '@plate/agent-automations-static',
      '@plate/agent-memory',
      '@plate/agent-memory-static',
      '@plate/diff',
      '@plate/suggestion-review-bar',
    ],
    relatedPluginHref: '/docs/agent-automations',
    title: 'Agent Artifacts, Memory & Automations',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/agent-starter-demo',
    description:
      'Production Next.js 16 + AI SDK v7 agent workspace starter with D1 or Postgres persistence, Upstash rate limiting, fail-closed auth, real-time sync tokens, multi-question human approvals, and an upgrade generator.',
    docHref: '/docs/pro/slices/agent-starter',
    files: [
      '@lib/agent-starter/starter-topology.ts',
      '@lib/agent-starter/starter-rate-limit.ts',
      '@lib/agent-starter/starter-store-d1.ts',
      '@lib/agent-starter/starter-store-memory.ts',
      '@lib/agent-starter/starter-store-postgres.ts',
      '@lib/agent-starter/starter-store-types.ts',
      '@lib/agent-starter/starter-store.ts',
      '@lib/agent-starter/starter-api.ts',
      '@lib/agent-starter/starter-blueprint.ts',
      '@lib/agent-starter/README.md',
      '@lib/agent-starter/starter-api-types.ts',
      '@lib/agent-starter/starter-api-routes.ts',
    ],
    infra:
      'Next.js 16 (Cloudflare Workers + D1/DO or Vercel Hybrid + Postgres)',
    name: 'agent-starter',
    outcome: 'agents',
    registryDependencies: ['@plate/agent-starter'],
    relatedPluginHref: '/docs/pro/templates',
    title: 'Plate Agent Starter',
  },
  {
    category: 'collaboration',
    demoHref: '/blocks/board-demo',
    description:
      'Visual canvas workspace with seven shape types, bounded spatial agent tools, per-viewer overlay sync, and a chat-to-canvas D1 Worker.',
    docHref: '/docs/pro/slices/board-workspace',
    files: [
      '@lib/board/board-agent-contracts.ts',
      '@lib/board/board-agent-edit.ts',
      '@lib/board/board-agent-ops.ts',
      '@lib/board/board-agent-read.ts',
      '@lib/board/board-agent-tools.ts',
      '@lib/board/board-canvas-handler.ts',
      '@lib/board/board-explainer-sync.ts',
      '@lib/board/board-overlay.ts',
      '@lib/board/board-workspace.ts',
      '@lib/board/README.md',
    ],
    infra: 'Browser + Cloudflare DO room (optional AI agent)',
    name: 'board-workspace',
    outcome: 'data',
    registryDependencies: ['@plate/board', '@plate-pro/collab-do'],
    relatedPluginHref: '/docs/board',
    title: 'Board Workspace & Spatial Agent',
  },
  {
    category: 'collaboration',
    description:
      'Hibernatable Cloudflare Durable Object document room with SQLite storage, debounced D1 projection, signed room tokens, an MCP endpoint, zero-knowledge E2EE blind relay, Workspace Shape partial sync, Ink handwriting AI review loop, and fail-closed realtime comment sync.',
    docHref: '/docs/pro/slices/collab-do',
    files: [
      '@lib/sync/document-room.ts',
      '@lib/sync/room-token.ts',
      '@lib/sync/agent-room-mcp.ts',
      '@lib/sync/blind-relay-room.ts',
      '@lib/sync/workspace-shape-storage.ts',
      '@lib/sync/workspace-shape-handler.ts',
      '@lib/sync/workspace-shape-worker.ts',
      '@lib/sync/ink-review-agent.ts',
      '@lib/sync/ink-loop-store.ts',
      '@lib/sync/ink-loop-routes.ts',
      '@lib/sync/ink-loop-worker.ts',
      '@lib/sync/comment-sync-bridge.ts',
      '@lib/sync/worker-http.ts',
      '@lib/sync/README.md',
    ],
    infra: 'Cloudflare Workers + Durable Objects (SQLite) + D1',
    name: 'collab-do',
    outcome: 'collab',
    registryDependencies: [
      '@plate/agent-trace-drawer',
      '@plate/comment',
      '@plate/discussion',
      '@plate/ink',
      '@plate/ink-dock',
      '@plate/remote-cursor-overlay',
      '@plate/suggestion',
      '@plate/sync-review',
      '@plate/sync-status-indicator',
    ],
    relatedPluginHref: '/docs/sync',
    title: 'Cloudflare DO Collab, MCP & Ink Room',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/smart-chip-demo',
    description:
      'External integrations pack pairing live smart-chip OAuth connectors (GitHub, Linear, HubSpot, and Salesforce with guarded write-back and verified webhooks) with a batch workspace migrator for Notion, Confluence, GitBook, and Mintlify with R2 asset re-hosting.',
    docHref: '/docs/pro/slices/connectors',
    files: [
      '@lib/connectors/smart-chip-connectors.ts',
      '@lib/connectors/smart-chip-store.ts',
      '@lib/connectors/smart-chip-routes.ts',
      '@lib/connectors/smart-chip-worker.ts',
      '@lib/connectors/source-connectors.ts',
      '@lib/connectors/workspace-migrator-store.ts',
      '@lib/connectors/workspace-migrator-worker.ts',
      '@lib/connectors/worker-http.ts',
      '@lib/connectors/README.md',
      '@lib/connectors/smart-chip-transport.ts',
      '@lib/connectors/smart-chip-crm-connectors.ts',
    ],
    infra: 'Cloudflare Workers + D1 + R2 + OAuth credentials',
    name: 'connectors',
    outcome: 'platform',
    registryDependencies: ['@plate/smart-chip', '@plate/workspace-migrator'],
    relatedPluginHref: '/docs/link',
    title: 'Smart-Chip Connectors & Workspace Migrator',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/records-demo',
    description:
      'Structured data pack combining 12 views (table, board, cards, list, timeline, calendar, gallery, pivot, chart, dashboard, feed, and map), an exact-decimal formula engine, AI Autofill, linked views, CSV/XLSX table I/O, and supertag .base JSON1 queries with cursor pagination on Cloudflare D1.',
    docHref: '/docs/pro/slices/database-block',
    files: [
      '@lib/database/autofill-views-worker.ts',
      '@lib/database/database-block.ts',
      '@lib/database/portal-handler.ts',
      '@lib/database/portal-routes.ts',
      '@lib/database/portal-store.ts',
      '@lib/database/portal-tokens.ts',
      '@lib/database/records-handler.ts',
      '@lib/database/relational-store-d1-import.ts',
      '@lib/database/relational-store-d1.ts',
      '@lib/database/relational-store-memory.ts',
      '@lib/database/relational-store-types.ts',
      '@lib/database/relational-store.ts',
      '@lib/database/row-automations-cron.ts',
      '@lib/database/row-automations-routes.ts',
      '@lib/database/row-automations-store-d1.ts',
      '@lib/database/row-automations-store-memory.ts',
      '@lib/database/row-automations-types.ts',
      '@lib/database/row-automations-update-requests.ts',
      '@lib/database/row-automations-worker.ts',
      '@lib/database/tableio-handler.ts',
      '@lib/database/worker-http.ts',
      '@lib/database/workspace-types-query.ts',
      '@lib/database/workspace-types-store.ts',
      '@lib/database/workspace-types-worker.ts',
      '@lib/database/README.md',
      '@lib/database/tableio-store.ts',
      '@lib/database/tableio-request.ts',
      '@lib/database/autofill-views-store.ts',
    ],
    infra: 'Cloudflare Worker (D1) + DO room',
    name: 'database-block',
    outcome: 'data',
    registryDependencies: [
      '@plate/editor',
      '@plate/supertags',
      '@plate-pro/collab-do',
    ],
    relatedPluginHref: '/docs/table',
    title: 'Database Block, Records & Supertags',
  },
  {
    category: 'publishing',
    demoHref: '/blocks/deck-demo',
    description:
      'Turns Plate documents into slides with 4 themes, standalone HTML decks, multi-aspect PDFs, native .pptx export, brand-kit extraction, and a presenter sync room.',
    docHref: '/docs/pro/slices/deck',
    files: [
      '@lib/deck/deck-brandkit.ts',
      '@lib/deck/deck-compiler.ts',
      '@lib/deck/deck-html-layout.ts',
      '@lib/deck/deck-pptx-media.ts',
      '@lib/deck/deck-pptx-ooxml.ts',
      '@lib/deck/deck-pptx-slides.ts',
      '@lib/deck/deck-pptx-text.ts',
      '@lib/deck/deck-pptx.ts',
      '@lib/deck/deck-render-backends.ts',
      '@lib/deck/deck-room.ts',
      '@lib/deck/deck-shared.ts',
      '@lib/deck/README.md',
    ],
    infra: 'Cloudflare Worker + Durable Object + Browser Rendering (PDF)',
    name: 'deck',
    outcome: 'publishing',
    registryDependencies: [],
    relatedPluginHref: '/docs/deck',
    title: 'Slide Deck Compiler & Presenter Room',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/deep-research-demo',
    description:
      'Self-hosted Cloudflare Worker + D1/Cron Deep Research engine with editable plans, Effort/Persistent budget caps, BYO Tavily, Exa, Brave, Firecrawl, and MCP search adapters, SSRF-checked fetches, verified Plate citations, and fail-closed Business egress hooks.',
    docHref: '/docs/pro/slices/deep-research',
    files: [
      '@lib/deep-research/worker-http.ts',
      '@lib/deep-research/deep-research-store-types.ts',
      '@lib/deep-research/deep-research-memory-store.ts',
      '@lib/deep-research/deep-research-d1-idempotency.ts',
      '@lib/deep-research/deep-research-d1-store.ts',
      '@lib/deep-research/deep-research-store.ts',
      '@lib/deep-research/deep-research-types.ts',
      '@lib/deep-research/deep-research-providers.ts',
      '@lib/deep-research/deep-research-step-runner.ts',
      '@lib/deep-research/deep-research-routes.ts',
      '@lib/deep-research/deep-research-client.ts',
      '@lib/deep-research/deep-research-worker.ts',
      '@lib/deep-research/README.md',
    ],
    infra: 'Cloudflare Workers + D1 + Cron Triggers',
    name: 'deep-research',
    outcome: 'agents',
    registryDependencies: [
      '@plate/deep-research',
      '@plate/deep-research-static',
    ],
    relatedPluginHref: '/docs/deep-research',
    title: 'Deep Research Resumable Worker',
  },
  {
    category: 'collaboration',
    demoHref: '/blocks/doc-share-demo',
    description:
      'Self-hosted Cloudflare Worker for Viewer, Commenter, and Editor roles, expiring guest share links, server-enforced export blocks, comment tasks, named version history, two-doc compare, and a Paper/Space client.',
    docHref: '/docs/pro/slices/doc-share',
    files: [
      '@lib/doc-share/worker-http.ts',
      '@lib/doc-share/doc-share-store-types.ts',
      '@lib/doc-share/doc-share-memory-store.ts',
      '@lib/doc-share/doc-share-d1-store.ts',
      '@lib/doc-share/doc-share-store.ts',
      '@lib/doc-share/doc-share-room-token.ts',
      '@lib/doc-share/doc-share-worker-types.ts',
      '@lib/doc-share/doc-share-access-routes.ts',
      '@lib/doc-share/doc-share-content-routes.ts',
      '@lib/doc-share/doc-share-worker.ts',
      '@lib/doc-share/README.md',
    ],
    infra: 'Cloudflare Workers + D1 + Durable Object room tokens',
    name: 'doc-share',
    outcome: 'collab',
    registryDependencies: ['@plate/doc-share', '@plate/doc-share-static'],
    relatedPluginHref: '/docs/doc-share',
    title: 'Share Links, Comment Tasks & Version Compare',
  },
  {
    category: 'publishing',
    demoHref: '/blocks/doc-audio-demo',
    description:
      'Voice and audio pack pairing botless browser and Electron meeting capture (zero-retention R2 audio Worker with grounded EmailPress and Deck follow-ups) with per-audience narrated audio, 2-speaker Audio Overviews, paragraph-synced captions, and BYOK TTS streaming.',
    docHref: '/docs/pro/slices/doc-voice',
    files: [
      '@lib/doc-voice/audio-capture-adapters.ts',
      '@lib/doc-voice/doc-audio-store.ts',
      '@lib/doc-voice/doc-audio-worker.ts',
      '@lib/doc-voice/meeting-docs-store.ts',
      '@lib/doc-voice/meeting-docs-worker.ts',
      '@lib/doc-voice/worker-http.ts',
      '@lib/doc-voice/README.md',
      '@lib/doc-voice/meeting-docs-types.ts',
      '@lib/doc-voice/meeting-docs-service.ts',
      '@lib/doc-voice/doc-audio-types.ts',
      '@lib/doc-voice/doc-audio-synthesis.ts',
    ],
    infra: 'Cloudflare Workers + D1 + private/zero-retention R2 + BYOK ASR/TTS',
    name: 'doc-voice',
    outcome: 'publishing',
    registryDependencies: [
      '@plate/doc-audio',
      '@plate/doc-audio-static',
      '@plate/meeting-notes-workspace',
      '@plate/reference',
      '@plate/suggestion-review-bar',
    ],
    relatedPluginHref: '/docs/media',
    title: 'Meeting Docs & Document Audio Worker',
  },
  {
    category: 'publishing',
    demoHref: '/blocks/emailpress-demo',
    description:
      'Publishing pack unifying /llms.txt, Markdown, print HTML, Typst, and Gotenberg/Browser Rendering PDF export, BibTeX/CSL-JSON multi-target citations, org Building Blocks with dropdown presets and style transfer, and EmailPress dual web/email newsletter publishing.',
    docHref: '/docs/pro/slices/docs-press',
    files: [
      '@lib/press/citation-compiler.ts',
      '@lib/press/citations-worker.ts',
      '@lib/press/docker-compose.gotenberg.yml',
      '@lib/press/emailpress-worker.ts',
      '@lib/press/format-blocks-byok.ts',
      '@lib/press/format-blocks-catalog-routes.ts',
      '@lib/press/format-blocks-client.ts',
      '@lib/press/format-blocks-presets-routes.ts',
      '@lib/press/format-blocks-store.ts',
      '@lib/press/format-blocks-transfer-routes.ts',
      '@lib/press/format-blocks-types.ts',
      '@lib/press/format-blocks-worker.ts',
      '@lib/press/gotenberg-adapter.ts',
      '@lib/press/llms-compiler.ts',
      '@lib/press/page-chrome-press.ts',
      '@lib/press/page-css.ts',
      '@lib/press/pdf-worker.ts',
      '@lib/press/typst-compiler.ts',
      '@lib/press/worker-http.ts',
      '@lib/press/README.md',
      '@lib/press/typst-fonts.ts',
      '@lib/press/citation-shared.ts',
      '@lib/press/citation-docx.ts',
      '@lib/press/format-blocks-store-d1.ts',
      '@lib/press/emailpress-store.ts',
      '@lib/press/emailpress-resend.ts',
    ],
    infra:
      'Cloudflare Worker + D1 + Browser Rendering / Gotenberg / Typst + Resend API',
    name: 'docs-press',
    outcome: 'publishing',
    registryDependencies: [
      '@plate/dropdown-chip',
      '@plate/emailpress',
      '@plate/format-blocks',
      '@plate/format-blocks-static',
    ],
    relatedPluginHref: '/docs/static',
    title: 'Docs Press, Citations, Format Blocks & Email',
  },
  {
    category: 'governance',
    demoHref: '/blocks/approvals-demo',
    description:
      'Document governance pack combining lock-invariant CODEOWNERS quorum approvals and freshness checks, revision-pinned stop-step procedures, evasion-resistant compliance guardrails (Vale, LanguageTool, and grounded LLM checks), and freeze-time locked templates with CSV mail-merge.',
    docHref: '/docs/pro/slices/governance',
    files: [
      '@lib/governance/approval-worker.ts',
      '@lib/governance/approval-workflow.ts',
      '@lib/governance/guardrails-worker.ts',
      '@lib/governance/languagetool-adapter.ts',
      '@lib/governance/llm-guardrail-adapter.ts',
      '@lib/governance/procedure-blueprint.ts',
      '@lib/governance/procedure-builder.ts',
      '@lib/governance/rulepack-compiler.ts',
      '@lib/governance/template-worker.ts',
      '@lib/governance/worker-http.ts',
      '@lib/governance/README.md',
      '@lib/governance/approval-workflow-store.ts',
      '@lib/governance/procedure-compiler.ts',
    ],
    infra: 'Cloudflare Worker + D1 + Cron Trigger',
    name: 'governance',
    outcome: 'governance',
    registryDependencies: [
      '@plate/callout',
      '@plate/procedure-runner',
      '@plate/template',
    ],
    relatedPluginHref: '/docs/lock',
    title: 'Approvals, Procedures, Guardrails & Templates',
  },
  {
    category: 'governance',
    demoHref: '/blocks/playbook-demo',
    description:
      'Legal review pack combining audience document projection, PII detection, and counterparty sub-rooms, versioned clause playbooks with stripped-DOCX re-anchoring and SHA-256 redline receipts, and Word .docx tracked-change intake and review helpers.',
    docHref: '/docs/pro/slices/legal-redlines',
    files: [
      '@lib/legal-redlines/disclosure-redaction.ts',
      '@lib/legal-redlines/disclosure-projection.ts',
      '@lib/legal-redlines/disclosure.ts',
      '@lib/legal-redlines/pii-rules.ts',
      '@lib/legal-redlines/pii-ai.ts',
      '@lib/legal-redlines/pii-detector.ts',
      '@lib/legal-redlines/counterparty-room.ts',
      '@lib/legal-redlines/playbook-roundtrip.ts',
      '@lib/legal-redlines/playbook-workspace.ts',
      '@lib/legal-redlines/playbook-handler.ts',
      '@lib/legal-redlines/change-request-intake.ts',
      '@lib/legal-redlines/change-request-review.ts',
      '@lib/legal-redlines/README.md',
      '@lib/legal-redlines/playbook-export.ts',
    ],
    infra: 'Cloudflare Worker / DO sub-rooms or Node.js',
    name: 'legal-redlines',
    outcome: 'governance',
    registryDependencies: ['@plate/diff', '@plate/suggestion-review-bar'],
    relatedPluginHref: '/docs/diff',
    title: 'Disclosure, Clause Playbooks & Word Redlines',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/live-explainer-demo',
    description:
      '47 curated Plate-styled components, a zero-JS server renderer, a Worker for streamed specs, vision, and explainer packs, conflict-safe actions, and Records, Board, and MCP bindings.',
    docHref: '/docs/pro/slices/live-blocks',
    files: [
      '@lib/live-blocks/live-blocks-catalog.ts',
      '@lib/live-blocks/live-blocks-catalog-schema.ts',
      '@lib/live-blocks/live-blocks-catalog-computed.ts',
      '@lib/live-blocks/live-blocks-render-shared.ts',
      '@lib/live-blocks/live-blocks-display-views.tsx',
      '@lib/live-blocks/live-blocks-data-views.tsx',
      '@lib/live-blocks/live-blocks-registry.tsx',
      '@lib/live-blocks/live-blocks-registry-actions.ts',
      '@lib/live-blocks/live-blocks-registry-controls.tsx',
      '@lib/live-blocks/live-blocks-static.tsx',
      '@lib/live-blocks/live-blocks-worker-shared.ts',
      '@lib/live-blocks/live-blocks-worker-templates.ts',
      '@lib/live-blocks/live-blocks-worker-store.ts',
      '@lib/live-blocks/live-blocks-worker-actions.ts',
      '@lib/live-blocks/live-blocks-worker-engine.ts',
      '@lib/live-blocks/live-blocks-worker-handler.ts',
      '@lib/live-blocks/live-blocks-bindings.ts',
      '~/tests/e2e/live-blocks.spec.ts',
      '@lib/live-blocks/README.md',
    ],
    infra: 'Cloudflare Worker + D1 (optional vision LLM)',
    name: 'live-blocks',
    outcome: 'agents',
    registryDependencies: ['@plate/live-block'],
    relatedPluginHref: '/docs/live-block',
    title: 'Generative UI Live Blocks Pro & Worker',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/mcp-app-artifact-demo',
    description:
      'Standalone Cloudflare Worker that sandboxes MCP Apps widgets on a separate origin (sandbox.<domain>), with signed launch tokens, compiled Content-Security-Policy headers, and theme sync.',
    docHref: '/docs/pro/slices/mcp-apps',
    files: [
      '@lib/mcp-apps/mcp-apps-sandbox-worker.ts',
      '@lib/mcp-apps/README.md',
    ],
    infra: 'Cloudflare Worker (sandbox.<domain>)',
    name: 'mcp-apps',
    outcome: 'agents',
    registryDependencies: ['@plate/artifact-sandbox'],
    relatedPluginHref: '/docs/ai',
    title: 'MCP Apps Cross-Origin Sandbox Proxy',
  },
  {
    category: 'workspace',
    description:
      'Add a SQLite cache and sync queue to your Expo app with this standalone headless SDK.',
    docHref: '/docs/pro/slices/mobile-sync',
    files: [
      '@lib/mobile/mobile-auth.ts',
      '@lib/mobile/mobile-sync-gateway.ts',
      '@lib/mobile/mobile-sync-shell.ts',
      '@lib/mobile/offline-sqlite-store.ts',
      '@lib/mobile/README.md',
      '@lib/mobile/mobile-sync-bridge.ts',
    ],
    infra: 'Expo + react-native-webview + Cloudflare DO',
    name: 'mobile-sync',
    outcome: 'platform',
    registryDependencies: [
      '@plate/mobile-webview-bridge',
      '@plate-pro/collab-do',
    ],
    relatedPluginHref: '/docs/mobile',
    title: 'Mobile Offline Sync SDK (Expo / WebView)',
  },
  {
    category: 'workspace',
    description:
      '16 runnable Playwright browser proof suites (17 shipped files including guide) covering typing, IME composition, slash menus, tables, two-tab sync, Ink, document sharing, Page Chrome, Format Blocks, document audio, agent memory and branching, agent automations, deep research, local sync, supertags, migrator, and mobile viewports.',
    docHref: '/docs/pro/slices/playwright-suite',
    files: [
      '~/tests/e2e/agent-automations-proof-suite.ts',
      '~/tests/e2e/agent-memory-proof-suite.ts',
      '~/tests/e2e/agent-starter-proof-suite.ts',
      '~/tests/e2e/agent-workspace-proof-suite.ts',
      '~/tests/e2e/composer-proof-suite.ts',
      '~/tests/e2e/deep-research-proof-suite.ts',
      '~/tests/e2e/doc-audio-proof-suite.ts',
      '~/tests/e2e/doc-share-proof-suite.ts',
      '~/tests/e2e/format-blocks-proof-suite.ts',
      '~/tests/e2e/mcp-apps-proof-suite.ts',
      '~/tests/e2e/page-chrome-proof-suite.ts',
      '~/tests/e2e/plate-proof-suite.md',
      '~/tests/e2e/plate-proof-suite.ts',
      '~/tests/e2e/workspace-ai-proof-suite.ts',
      '~/tests/e2e/workspace-local-sync-proof-suite.ts',
      '~/tests/e2e/workspace-migrator-proof-suite.ts',
      '~/tests/e2e/workspace-types-proof-suite.ts',
      '~/tests/e2e/workspace-local-sync-workspace-proofs.ts',
    ],
    infra: 'Playwright test runner (local or CI)',
    name: 'playwright-suite',
    outcome: 'verification',
    registryDependencies: ['@plate/editor'],
    relatedPluginHref: '/docs/unit-testing',
    title: 'Playwright UI & IME Proof Suite',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/vault-bridge-workbench-demo',
    description:
      'Local-first vault and Git pack uniting the 16-tool multi-vault MCP server and ACP bridge with CloudSafe memory search, source-span .md/.mdx GitHub/GitLab sync, multi-doc branch review inbox with MCP hooks, and zero-knowledge E2EE vault backup with M-of-N recovery CLI.',
    docHref: '/docs/pro/slices/vault-git',
    files: [
      '@lib/vault-git/worker-http.ts',
      '@lib/vault-git/vault-fs-shared.ts',
      '@lib/vault-git/vault-fs-opfs.ts',
      '@lib/vault-git/vault-fs-node.ts',
      '@lib/vault-git/vault-fs-adapters.ts',
      '@lib/vault-git/vault-memory-router.ts',
      '@lib/vault-git/vault-autogit.ts',
      '@lib/vault-git/vault-mcp-protocol.ts',
      '@lib/vault-git/vault-mcp-read-tools.ts',
      '@lib/vault-git/vault-mcp-write-tools.ts',
      '@lib/vault-git/vault-mcp-transports.ts',
      '@lib/vault-git/vault-mcp-server.ts',
      '@lib/vault-git/vault-mcp-worker.ts',
      '@lib/vault-git/git-provider.ts',
      '@lib/vault-git/vault-bridge-cloudsafe.ts',
      '@lib/vault-git/vault-bridge-wikilinks.ts',
      '@lib/vault-git/vault-bridge-authority.ts',
      '@lib/vault-git/vault-bridge-sync.ts',
      '@lib/vault-git/gitsync-store.ts',
      '@lib/vault-git/gitsync-vault-routes.ts',
      '@lib/vault-git/gitsync-git-routes.ts',
      '@lib/vault-git/gitsync-worker.ts',
      '@lib/vault-git/branch-review-store.ts',
      '@lib/vault-git/branch-review-worker.ts',
      '@lib/vault-git/branch-review-mcp.ts',
      '@lib/vault-git/e2ee-vault-store.ts',
      '@lib/vault-git/e2ee-vault-worker.ts',
      '@lib/vault-git/e2ee-vault-cli.ts',
      '@lib/vault-git/README.md',
      '@lib/vault-git/vault-memory-cloudsafe.ts',
      '@lib/vault-git/vault-mcp-store.ts',
      '@lib/vault-git/git-provider-shared.ts',
      '@lib/vault-git/git-provider-github.ts',
      '@lib/vault-git/git-provider-gitlab.ts',
      '@lib/vault-git/branch-review-types.ts',
      '@lib/vault-git/branch-review-service.ts',
      '@lib/vault-git/e2ee-vault-store-types.ts',
      '@lib/vault-git/e2ee-vault-d1-store.ts',
      '@lib/vault-git/e2ee-vault-types.ts',
      '@lib/vault-git/e2ee-vault-escrow.ts',
    ],
    infra: 'Cloudflare Workers + D1/R2 + GitHub/GitLab + local Node/Bun CLI',
    name: 'vault-git',
    outcome: 'platform',
    registryDependencies: [
      '@plate/diff',
      '@plate/e2ee-room-console',
      '@plate/local-sync-status',
      '@plate/recovery-kit-sheet',
      '@plate/workspace-branch-inbox',
    ],
    relatedPluginHref: '/docs/workspace',
    title: 'Vault MCP, GitSync, Branch Review & E2EE',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/context-chips-demo',
    description:
      'Workspace AI pack combining docked companion chat, scheduled AI tasks and AI Block refreshes with per-page Share-modal agent access, multi-source @ context registries, server-side mention expansion with untrusted-data framing, and a parameterized command runner.',
    docHref: '/docs/pro/slices/workspace-ai',
    files: [
      '@lib/workspace-ai/composer-worker.ts',
      '@lib/workspace-ai/context-expander.ts',
      '@lib/workspace-ai/context-sources.ts',
      '@lib/workspace-ai/worker-http.ts',
      '@lib/workspace-ai/workspace-ai-blocks-routes.ts',
      '@lib/workspace-ai/workspace-ai-byok.ts',
      '@lib/workspace-ai/workspace-ai-client.ts',
      '@lib/workspace-ai/workspace-ai-d1-pages-grants.ts',
      '@lib/workspace-ai/workspace-ai-d1-tasks-blocks.ts',
      '@lib/workspace-ai/workspace-ai-memory-store.ts',
      '@lib/workspace-ai/workspace-ai-pages-routes.ts',
      '@lib/workspace-ai/workspace-ai-scheduler.ts',
      '@lib/workspace-ai/workspace-ai-store-schema.ts',
      '@lib/workspace-ai/workspace-ai-store.ts',
      '@lib/workspace-ai/workspace-ai-tasks-chat-routes.ts',
      '@lib/workspace-ai/workspace-ai-types.ts',
      '@lib/workspace-ai/workspace-ai-worker.ts',
      '@lib/workspace-ai/workspace-policy-presets.ts',
      '@lib/workspace-ai/README.md',
      '@lib/workspace-ai/context-doc-extract.ts',
      '@lib/workspace-ai/parameterized-commands.ts',
      '@lib/workspace-ai/composer-store.ts',
    ],
    infra: 'Cloudflare Workers + D1 + Cron Trigger',
    name: 'workspace-ai',
    outcome: 'agents',
    registryDependencies: [
      '@plate/command-bar',
      '@plate/prompt-editor',
      '@plate/workspace-ai-drawer',
      '@plate/workspace-ai-drawer-static',
    ],
    relatedPluginHref: '/docs/ai',
    title: 'Workspace AI, Context Chips & Command Bar',
  },
  {
    category: 'collaboration',
    demoHref: '/blocks/synced-block-demo',
    description:
      'Cross-document graph pack unifying two-way synced blocks and Loop components with Durable Object fan-out, a location-only D1 backlink index with cycle-bounded transclusion and citation drift scanning, and 3-level nested document tabs with multi-tab Markdown and /llms.txt export.',
    docHref: '/docs/pro/slices/workspace-graph',
    files: [
      '@lib/workspace-graph/synced-block.ts',
      '@lib/workspace-graph/synced-block-worker.ts',
      '@lib/workspace-graph/synced-block-store.ts',
      '@lib/workspace-graph/synced-block-fanout.ts',
      '@lib/workspace-graph/synced-block-mentions.ts',
      '@lib/workspace-graph/synced-block-routes.ts',
      '@lib/workspace-graph/shared.ts',
      '@lib/workspace-graph/backlink-index.ts',
      '@lib/workspace-graph/transclusion.ts',
      '@lib/workspace-graph/citation-drift.ts',
      '@lib/workspace-graph/document-tabs-workspace.ts',
      '@lib/workspace-graph/document-tabs-worker.ts',
      '@lib/workspace-graph/worker-http.ts',
      '@lib/workspace-graph/README.md',
      '@lib/workspace-graph/backlink-mentions.ts',
      '@lib/workspace-graph/backlink-index-d1.ts',
    ],
    infra: 'Cloudflare Worker + D1 + Durable Object fan-out',
    name: 'workspace-graph',
    outcome: 'collab',
    registryDependencies: [
      '@plate/document-tabs',
      '@plate/editor',
      '@plate-pro/collab-do',
    ],
    relatedPluginHref: '/docs/reference',
    title: 'Synced Blocks, Backlinks & Document Tabs',
  },
] as const satisfies readonly ProSliceItem[];

export type ProSliceName = (typeof PRO_SLICES)[number]['name'];

export const PRO_SKILLS = [
  {
    description:
      '18 pack-aligned deploy scripts for Cloudflare Workers, Durable Objects, D1, R2, Cron Triggers, and Browser Rendering with live smoke verification.',
    name: 'plate-deploy-cloudflare',
    tier: 'pro',
    title: 'Deploy Plate on Cloudflare Workers',
  },
  {
    description:
      'Wire the @plate-pro/mobile-sync headless offline sync SDK into your own Expo + react-native-webview app, validate the native bridge, and configure builds with your own EAS credentials and signing.',
    name: 'plate-deploy-expo',
    tier: 'pro',
    title: 'Deploy Mobile Sync with Expo EAS',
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
] as const satisfies readonly SkillCatalogItem[];

export type ProSkillName = (typeof PRO_SKILLS)[number]['name'];

export const PRO_SKILL_COUNT = PRO_SKILLS.length;

export const BUSINESS_MODULES = [
  {
    description:
      'Core composable createPlateSecurity(policy, ...extensions) kernel (~0.9 MB source, zero third-party sync deps) covering wire and scoped-lens redaction, raster redaction, doc-share, comments, approvals, workspace-query, audit evidence export, Core profile readiness, SIEM streaming (JSONL, Datadog, Splunk HEC, OCSF), IPv4/IPv6 CIDR allowlists, standalone export-clean, and shared stores, SSRF, webhooks, and canonical helpers. Space and Paper vendor Core alone.',
    docHref: '/docs/business/security-kernel',
    files: [
      'src/server/plate-security/security-kernel/index.ts',
      'src/server/plate-security/security-kernel/*.ts',
      'src/server/plate-security/security-kernel/README.md',
    ],
    infra: 'Self-hosted Cloudflare Workers / Node.js / VPC sync server',
    name: 'security-kernel',
    registryDependencies: [],
    title: 'Security Kernel (Core)',
  },
  {
    description:
      'Composable withAgentSecurity(policy) extension on Core covering agent-starter, starter-topology, agent-workspace, agent-artifact-workspace, agent-composer, context-chips, agent-memory, agent-automations, deep-research, live-blocks, and mcp-apps. Plate Agent vendors Core plus Agent.',
    docHref: '/docs/business/agent-security',
    files: [
      'src/server/plate-security/agent-security/index.ts',
      'src/server/plate-security/agent-security/*.ts',
      'src/server/plate-security/agent-security/README.md',
    ],
    infra: 'Self-hosted Cloudflare Workers / Node.js / VPC sync server',
    name: 'agent-security',
    registryDependencies: ['@plate-business/security-kernel'],
    title: 'Agent Security Pack',
  },
  {
    description:
      'Composable withRecordsSecurity(policy) extension on Core covering records field ACLs, relational rollups, role-scoped portals, Row Owners, row automations, quarantined CSV/XLSX table I/O, AI Autofill enrichment firewall, and workspace supertag schemas.',
    docHref: '/docs/business/records-security',
    files: [
      'src/server/plate-security/records-security/index.ts',
      'src/server/plate-security/records-security/*.ts',
      'src/server/plate-security/records-security/README.md',
    ],
    infra: 'Self-hosted Cloudflare Workers / Node.js / VPC sync server',
    name: 'records-security',
    registryDependencies: ['@plate-business/security-kernel'],
    title: 'Records Security Pack',
  },
  {
    description:
      'Composable withVerticalSecurity(policy) extension on Core covering governance, guardrails, playbooks, procedures, templates, workspace-sync, workspace-blobs, markdown-vault, gitsync, e2ee-recovery, docs-feed, print-chrome, deck, doc-audio, citations, emailpress, format-transfer, board-canvas, smart-chips, voice-compliance, workspace-migration, synced-components, sources, tabs, agent-access-grant, ai-blocks, and ink-loop.',
    docHref: '/docs/business/vertical-security',
    files: [
      'src/server/plate-security/vertical-security/index.ts',
      'src/server/plate-security/vertical-security/*.ts',
      'src/server/plate-security/vertical-security/README.md',
    ],
    infra: 'Self-hosted Cloudflare Workers / Node.js / VPC sync server',
    name: 'vertical-security',
    registryDependencies: ['@plate-business/security-kernel'],
    title: 'Vertical Security Pack',
  },
  {
    description:
      'Zero-network Compliance PDF worker with irreversible redaction, SSRF-safe media inlining, offline Chromium or Typst rendering, forensic watermarks, metadata scrub, and a signed SHA-256 attestation.',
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
    description: `${BUSINESS_CANARY_COUNT} deterministic must-fail security canaries and the PlateSecurityProfile verifier across all 4 composable security packs and Compliance PDF, wired into all 26 plate verify CI suites.`,
    docHref: '/docs/business/security-proof',
    files: [
      'src/server/plate-security/security-proof/index.ts',
      'src/server/plate-security/security-proof/*.ts',
      'src/server/plate-security/security-proof/README.md',
    ],
    infra: 'Local runner or GitHub Actions / CI',
    name: 'security-proof',
    registryDependencies: [
      '@plate-business/security-kernel',
      '@plate-business/agent-security',
      '@plate-business/records-security',
      '@plate-business/vertical-security',
      '@plate-business/compliance-pdf',
    ],
    title: `Security Proof Pack (${BUSINESS_CANARY_COUNT} Canaries)`,
  },
] as const satisfies readonly BusinessModuleItem[];

export type BusinessModuleName = (typeof BUSINESS_MODULES)[number]['name'];

export const BUSINESS_MODULE_COUNT = BUSINESS_MODULES.length;

export const BUSINESS_SKILLS = [
  {
    description: `Audit and harden self-hosted Plate sync servers, agent sandboxes, ACL boundaries, and Compliance PDF exports against all ${BUSINESS_CANARY_COUNT} security canaries.`,
    name: 'plate-security-hardening',
    tier: 'business',
    title: 'Plate Security Hardening',
  },
] as const satisfies readonly SkillCatalogItem[];

export type BusinessSkillName = (typeof BUSINESS_SKILLS)[number]['name'];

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
  const skillFlag = skillName ? ` --skills ${skillName}` : '';

  return `${PLATE_CLI_COMMAND} skills sync${skillFlag} --registry ${apiUrl}/skills/pro --token-env PLATE_API_KEY`;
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
    string | { headers: { Authorization: string }; url: string }
  > = {
    '@plate': 'https://beta.platejs.org/r/{style}/{name}.json',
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

  return JSON.stringify({ iconLibrary: 'lucide', registries }, null, 2);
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
