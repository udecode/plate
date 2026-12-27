export type SkillCatalogItem = {
  description: string;
  name: string;
  tier: 'business' | 'pro';
  title: string;
  docHref?: string;
  summary?: string;
};

export type BusinessModuleItem = {
  description: string;
  docHref: string;
  files: readonly string[];
  infra: string;
  name: string;
  registryDependencies: readonly string[];
  summary: string;
  title: string;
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
        id: 'network-cidr-perimeter',
        title:
          'IPv4/IPv6 CIDR network allowlists & trusted proxy IP extraction',
      },
    ],
    id: 'read-isolation',
  },
  {
    canaries: [
      { id: 'agent-confinement', title: 'Propose-only agent confinement' },
      { id: 'mutation-budgets', title: 'Agent mutation budgets' },
      { id: 'multi-agent-room', title: 'Multi-agent room isolation' },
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
        id: 'live-blocks-security',
        title: 'Live Blocks admission, projections & receipts',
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
        id: 'signed-comparison-receipts',
        title: 'Signed comparison receipts',
      },
      {
        id: 'row-automation-policy',
        title: 'Row automations & approval locks',
      },
      {
        id: 'session-lifecycle-governance',
        title:
          'Session jti revocation, actor force sign-out watermarks, idle & lifetime caps',
      },
    ],
    id: 'approvals',
  },
  {
    canaries: [
      { id: 'comment-governance', title: 'Comment governance' },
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
        id: 'enrichment-firewall-and-linked-view-redaction',
        title: 'AI Autofill column scoping, spend caps & redacted linked views',
      },
      {
        id: 'doc-share-commenter-fence-link-expiry-and-export-gate',
        title:
          'Role-scoped share links, suggest-only commenters & export blocks',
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
      {
        id: 'legal-hold-retention-lock',
        title:
          'Legal hold purge & compaction locks, distinct-releaser SoD & evidence export',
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

export const BUSINESS_MODULES = [
  {
    description:
      'Self-hosted security policy kernel (~0.9 MB TypeScript, zero third-party sync dependencies). Enforces wire-level, scoped-lens, and raster redaction, share-link and comment gates, revision-pinned approvals, immutable audit chains with evidence export, SIEM streaming (JSONL, Datadog, Splunk HEC, OCSF), IPv4/IPv6 CIDR allowlists, and SSRF/webhook guards. Optional for Space and Paper, which work without it. To harden them, this is the only Business pack to add.',
    docHref: '/docs/business/security-kernel',
    files: [
      'src/server/plate-security/security-kernel/index.ts',
      'src/server/plate-security/security-kernel/*.ts',
      'src/server/plate-security/security-kernel/README.md',
    ],
    infra: 'Self-hosted Cloudflare Workers / Node.js / VPC sync server',
    name: 'security-kernel',
    registryDependencies: [],
    summary:
      'Wire redaction, approvals, audit chain, SIEM streaming, and CIDR allowlists',
    title: 'Security Kernel (Core)',
  },
  {
    description:
      'Extends @plate-business/security-kernel with deterministic AI agent policies: propose-only edit confinement, per-run mutation budgets, multi-agent room isolation, context-chip and memory poisoning guards, approval-gated automations, Deep Research egress/DLP firewalls, and strict MCP Apps CSP sandboxes. Optional for Plate Agent, which pairs security-kernel with agent-security.',
    docHref: '/docs/business/agent-security',
    files: [
      'src/server/plate-security/agent-security/index.ts',
      'src/server/plate-security/agent-security/*.ts',
      'src/server/plate-security/agent-security/README.md',
    ],
    infra: 'Self-hosted Cloudflare Workers / Node.js / VPC sync server',
    name: 'agent-security',
    registryDependencies: ['@plate-business/security-kernel'],
    summary:
      'Propose-only agents, mutation budgets, memory, automations, and MCP Apps policy',
    title: 'Agent Security Pack',
  },
  {
    description:
      'Extends @plate-business/security-kernel for structured databases and tables: enforces row and field-level ACLs, role-scoped portals and Row Owners, small-group suppression on aggregate rollups, approval-locked row automations, quarantined CSV/XLSX imports with redacted exports, AI Autofill spend/column firewalls, and locked supertag schemas.',
    docHref: '/docs/business/records-security',
    files: [
      'src/server/plate-security/records-security/index.ts',
      'src/server/plate-security/records-security/*.ts',
      'src/server/plate-security/records-security/README.md',
    ],
    infra: 'Self-hosted Cloudflare Workers / Node.js / VPC sync server',
    name: 'records-security',
    registryDependencies: ['@plate-business/security-kernel'],
    summary:
      'Row & field ACLs, role-scoped portals, and quarantined CSV/XLSX imports',
    title: 'Records Security Pack',
  },
  {
    description:
      'Zero-network Compliance PDF export worker built on @plate-business/security-kernel. Performs irreversible redaction, SSRF-safe media inlining, offline Chromium or Typst PDF/A rendering, forensic watermarks, metadata scrubbing, and signed SHA-256 attestations with zero outbound egress.',
    docHref: '/docs/business/compliance-pdf',
    files: [
      'src/server/plate-security/compliance-pdf/index.ts',
      'src/server/plate-security/compliance-pdf/*.ts',
      'src/server/plate-security/compliance-pdf/README.md',
    ],
    infra: 'Self-hosted Cloudflare Worker / Playwright / Typst (zero egress)',
    name: 'compliance-pdf',
    registryDependencies: ['@plate-business/security-kernel'],
    summary:
      'Zero-network redacted PDF export with watermarks and signed SHA-256 attestation',
    title: 'Compliance PDF Worker',
  },
] as const satisfies readonly BusinessModuleItem[];

export type BusinessModuleName = (typeof BUSINESS_MODULES)[number]['name'];

export const BUSINESS_MODULE_COUNT = BUSINESS_MODULES.length;

export const BUSINESS_VERIFY_SUITES = [
  'editor',
  'sync-security',
  'ai-sandbox',
  'records-security',
  'browser-editor',
  'browser-ime',
] as const;

export type BusinessVerifySuiteName = (typeof BUSINESS_VERIFY_SUITES)[number];

export const BUSINESS_VERIFY_SUITE_COUNT = BUSINESS_VERIFY_SUITES.length;

export const BUSINESS_SKILLS = [
  {
    description: `Audit and harden self-hosted Plate sync servers, agent sandboxes, ACL boundaries, and Compliance PDF exports against ${BUSINESS_CANARY_COUNT} available security checks in plate verify CI.`,
    docHref: '/docs/business',
    name: 'plate-security-hardening',
    summary: `Audit sync servers, agent sandboxes, ACLs, and PDF exports against ${BUSINESS_CANARY_COUNT} checks`,
    tier: 'business',
    title: 'Plate Security Hardening',
  },
] as const satisfies readonly SkillCatalogItem[];

export type BusinessSkillName = (typeof BUSINESS_SKILLS)[number]['name'];
