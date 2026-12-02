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
  name: string;
  registryDependencies: readonly string[];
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

export const BUSINESS_CANARY_COUNT = 27;

export const PRO_TEMPLATES: readonly ProTemplateItem[] = [
  {
    availability: 'available',
    cloneCommand: 'git clone https://github.com/plate-plus/potion.git',
    demoHref: 'https://potion.platejs.org',
    description:
      'Notion-style collaborative workspace blueprint on Plate v2 beta, TanStack Start, Cloudflare Workers, D1, and Durable Object sync.',
    docsHref: '/docs/pro/templates',
    name: 'potion',
    repoUrl: 'https://github.com/plate-plus/potion',
    title: 'Potion v2',
  },
  {
    availability: 'early-access',
    cloneCommand: 'git clone https://github.com/plate-plus/paper.git',
    description:
      'Paginated document and review workspace blueprint on Plate v2 beta with paged layout, tracked suggestions, margin comments, and DOCX round-trip.',
    docsHref: '/docs/pro/templates',
    name: 'paper',
    repoUrl: 'https://github.com/plate-plus/paper',
    title: 'Paper v2',
  },
];

export const PRO_SLICES: readonly ProSliceItem[] = [
  {
    category: 'governance',
    demoHref: '/blocks/approvals-demo',
    description:
      'Lock-invariant Plate AST approvals, CODEOWNERS quorum sign-offs, Verified freshness Cron, and D1 Worker handler.',
    docHref: '/docs/lock',
    name: 'approvals',
    registryDependencies: [],
    title: 'Formal Approvals & Verified Freshness',
  },
  {
    category: 'collaboration',
    demoHref: '/blocks/board-demo',
    description:
      'Visual canvas workspace with BaseBoardPlugin, seven shape plugins, confined spatial agent tools, and overlay sync.',
    docHref: '/docs/board',
    name: 'board-workspace',
    registryDependencies: ['@plate/board', '@plate-pro/collab-do'],
    title: 'Board Workspace & Spatial Agent',
  },
  {
    category: 'governance',
    demoHref: '/blocks/mobile-diff-demo',
    description:
      'Word .docx tracked-change intake (propose and direct redline modes) and multi-author change-request review helpers.',
    docHref: '/docs/diff',
    name: 'change-requests',
    registryDependencies: ['@plate/diff', '@plate/suggestion-review-bar'],
    title: 'Change Requests & Word Redlines',
  },
  {
    category: 'publishing',
    demoHref: '/blocks/citations-demo',
    description:
      'BibTeX/CSL-JSON parser, cross-reference indexer, and multi-target Typst, CSP-locked Tufte HTML, and Word OOXML SEQ/REF citation compiler Worker.',
    docHref: '/docs/footnote',
    name: 'citations',
    registryDependencies: [],
    title: 'Multi-Target Citations & BibTeX/CSL',
  },
  {
    category: 'collaboration',
    description:
      'Hibernatable Cloudflare Durable Object DocumentRoom with SQLite storage, debounced D1 projection, signed tokens, and MCP endpoint.',
    docHref: '/docs/sync',
    name: 'collab-do',
    registryDependencies: [
      '@plate/remote-cursor-overlay',
      '@plate/sync-status-indicator',
      '@plate/sync-review',
      '@plate/agent-trace-drawer',
    ],
    title: 'Cloudflare DO Collab & MCP Room',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/context-chips-demo',
    description:
      'Multi-source @ context registry, server-side mention expander with untrusted-data framing, and parameterized command runner.',
    docHref: '/docs/prompt-editor',
    name: 'context-chips',
    registryDependencies: ['@plate/prompt-editor', '@plate/command-bar'],
    title: 'Context Chips & Command Bar',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/records-demo',
    description:
      'Structured table/board/cards contracts, exact-decimal calculated ledger engine, frontmatter query evaluator, and D1/Postgres handler.',
    docHref: '/docs/table',
    name: 'database-block',
    registryDependencies: ['@plate/editor', '@plate-pro/collab-do'],
    title: 'Database Block & Records Engine',
  },
  {
    category: 'publishing',
    demoHref: '/blocks/deck-demo',
    description:
      'Plate AST slide projector, 4 themes, standalone CSP HTML decks, 16:9 Chromium PDF/handouts, and DO presenter sync room.',
    docHref: '/docs/deck',
    name: 'deck',
    registryDependencies: [],
    title: 'Slide Deck Compiler & Presenter Room',
  },
  {
    category: 'governance',
    description:
      'Audience document projection across headings and tabs, clean DOCX/HTML/Markdown export, and counterparty sub-room reconciliation.',
    docHref: '/docs/lock',
    name: 'disclosure',
    registryDependencies: [],
    title: 'Audience Disclosure & Clean Export',
  },
  {
    category: 'publishing',
    description:
      'Agent-ready /llms.txt and .md workspace publisher with Accept negotiation, CSS @page print styles, and Typst/Chromium PDF Worker.',
    docHref: '/docs/static',
    name: 'docs-press',
    registryDependencies: [],
    title: 'Docs Publisher & PDF Press Worker',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/document-tabs-demo',
    description:
      '3-level nested document tabs engine, multi-tab /llms.txt and .md compiler with cross-tab links, and Cloudflare Worker/D1 handler.',
    docHref: '/docs/toc',
    name: 'document-tabs',
    registryDependencies: ['@plate/document-tabs'],
    title: 'Nested Document Tabs Workspace',
  },
  {
    category: 'publishing',
    demoHref: '/blocks/emailpress-demo',
    description:
      'Dual web and Outlook/Gmail/dark-mode email HTML compiler, Resend Batch/Broadcast adapter, subscriber gating, and RFC 8058 unsubscribe.',
    docHref: '/docs/serializing',
    name: 'emailpress',
    registryDependencies: ['@plate/emailpress'],
    title: 'Newsletter & Email Dual-Publisher',
  },
  {
    category: 'collaboration',
    demoHref: '/blocks/discussion-demo',
    description:
      'Wide-screen margin comment and authored-suggestion density controller with fail-closed realtime comment sync.',
    docHref: '/docs/discussion',
    name: 'floating-discussion',
    registryDependencies: [
      '@plate/comment',
      '@plate/discussion',
      '@plate/suggestion',
    ],
    title: 'Floating Discussion & Comment Sync',
  },
  {
    category: 'publishing',
    demoHref: '/blocks/gitsync-demo',
    description:
      'Source-span .md/.mdx diff-minimal patcher, GitHub App and GitLab provider adapters, webhook verifiers, 3-way conflict detector, and Worker/D1 sync handler.',
    docHref: '/docs/markdown',
    name: 'gitsync',
    registryDependencies: [],
    title: 'Git/MDX Sync & Living RFCs',
  },
  {
    category: 'governance',
    demoHref: '/blocks/guardrails-demo',
    description:
      'Evasion-resistant rulepack engine, Vale importer, LanguageTool and grounded LLM adapters with DLP scrubbing, and Check Worker.',
    docHref: '/docs/lint',
    name: 'guardrails',
    registryDependencies: [],
    title: 'Compliance Guardrails & Check Worker',
  },
  {
    category: 'collaboration',
    demoHref: '/blocks/ink-demo',
    description:
      'End-to-end handwriting annotation and server-side AI review loop combining BaseInkPlugin with sync server agents.',
    docHref: '/docs/ink',
    name: 'ink-loop',
    registryDependencies: [
      '@plate/ink',
      '@plate/ink-dock',
      '@plate/suggestion',
      '@plate-pro/collab-do',
    ],
    title: 'Ink-Loop Handwriting Review Room',
  },
  {
    category: 'governance',
    demoHref: '/blocks/playbook-demo',
    description:
      'Versioned legal clause playbook evaluation, stripped-DOCX re-anchoring, redline export with SHA-256 receipts, and Worker API.',
    docHref: '/docs/diff',
    name: 'playbooks',
    registryDependencies: [
      '@plate-pro/change-requests',
      '@plate-pro/disclosure',
    ],
    title: 'Clause Playbooks & Redline Round-Trip',
  },
  {
    category: 'workspace',
    description:
      'Runnable Playwright browser suite covering typing, IME composition, slash menus, tables, two-tab sync, Ink, and mobile viewports.',
    docHref: '/docs/unit-testing',
    name: 'playwright-suite',
    registryDependencies: ['@plate/editor'],
    title: 'Playwright UI & IME Proof Suite',
  },
  {
    category: 'workspace',
    description:
      'Expo + react-native-webview mobile companion with Better Auth Bearer sessions, SQLite offline outbox, DO sync, and native tabs.',
    docHref: '/docs/mobile',
    name: 'potion-mobile',
    registryDependencies: [
      '@plate/mobile-webview-bridge',
      '@plate-pro/collab-do',
    ],
    title: 'Potion Mobile Companion (Expo)',
  },
  {
    category: 'governance',
    demoHref: '/blocks/procedure-demo',
    description:
      'Procedure template compiler with SHA-256 revision pinning, Stop-Step DAG enforcement, field branching, and human+agent run tools.',
    docHref: '/docs/callout',
    name: 'procedures',
    registryDependencies: ['@plate/callout', '@plate/procedure-runner'],
    title: 'Procedures & Workflow Run Engine',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/smart-chip-demo',
    description:
      'Isomorphic smart-chip URL/field engine, GitHub/Linear/HubSpot OAuth connectors with raw-byte webhook HMAC verification, and per-viewer Worker handlers.',
    docHref: '/docs/link',
    name: 'smart-chips',
    registryDependencies: ['@plate/smart-chip'],
    title: 'Live External Smart Chips',
  },
  {
    category: 'workspace',
    demoHref: '/blocks/reference-demo',
    description:
      'Location-only D1 backlink index with epoch guards, cycle-bounded transclusion resolver, and workspace citation drift scanner.',
    docHref: '/docs/reference',
    name: 'sources',
    registryDependencies: [],
    title: 'Backlink Index & Transclusion',
  },
  {
    category: 'collaboration',
    demoHref: '/blocks/synced-block-demo',
    description:
      'Two-way synced-block and Loop component engine, shared-root Plate plugin, D1 hub with CAS revisions, voting, and DO fanout.',
    docHref: '/docs/sync',
    name: 'synced-block',
    registryDependencies: ['@plate/editor', '@plate-pro/collab-do'],
    title: 'Synced Blocks & Loop Components',
  },
  {
    category: 'publishing',
    demoHref: '/blocks/template-demo',
    description:
      'Freeze-time template compiler (if/else clauses, repeating rows, CSV mail-merge) plus D1 Workers for intake forms and sequential signing.',
    docHref: '/docs/field',
    name: 'templates',
    registryDependencies: ['@plate/template'],
    title: 'Locked Templates & Batch Mail-Merge',
  },
];

export const PRO_SKILLS: readonly SkillCatalogItem[] = [
  {
    description:
      '1-command Cloudflare Workers, Durable Objects, D1, R2, and Browser Run deploy with live smoke verification.',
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
      'Unified server security policy kernel: wire-level redaction, multi-root tab and synced-block ACLs, propose-only agent sandboxes, mutation budgets, revision-pinned approvals, and SHA-256 WORM audit chains.',
    name: 'security-kernel',
    registryDependencies: [],
    title: 'Plate Business Security Kernel',
  },
  {
    description:
      'Zero-network Compliance PDF worker: irreversible AST redaction, SSRF-hardened media inlining, offline Chromium/Typst rendering, forensic watermarks, metadata scrub, and signed SHA-256 attestation.',
    name: 'compliance-pdf',
    registryDependencies: ['@plate-business/security-kernel'],
    title: 'Compliance PDF Worker',
  },
  {
    description: `${BUSINESS_CANARY_COUNT} deterministic must-fail security canaries and PlateSecurityProfile CI verifier for plate verify --suite sync-security,ai-sandbox.`,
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

export function getProSliceInstallCommand(slug: string): string {
  return `npx shadcn@latest add @plate-pro/${slug}`;
}

export function getProSliceSyncCommand(slug: string): string {
  return `npx @platejs/cli sync @plate-pro/${slug}`;
}

export function getProSkillSyncCommand(
  apiUrl: string,
  skillName?: string
): string {
  const base = `npx @platejs/cli skills sync --registry ${apiUrl}/skills/pro --token-env PLATE_API_KEY`;

  return skillName ? `${base} --skills ${skillName}` : base;
}

export function getBusinessModuleInstallCommand(slug: string): string {
  return `npx @platejs/cli sync @plate-business/${slug}`;
}

export function getBusinessAllModulesInstallCommand(): string {
  return `npx @platejs/cli sync ${BUSINESS_MODULES.map((item) => `@plate-business/${item.name}`).join(' ')}`;
}

export function getBusinessSkillSyncCommand(apiUrl: string): string {
  return `npx @platejs/cli skills sync --registry ${apiUrl}/skills/business --token-env PLATE_API_KEY`;
}

export function getPlateVerifyCommand(): string {
  return 'PLATE_VERIFY_KEY=$PLATE_API_KEY npx @platejs/cli verify --suite editor,sync-security,ai-sandbox';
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
