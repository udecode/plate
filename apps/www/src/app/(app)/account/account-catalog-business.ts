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
