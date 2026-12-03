import { PRO_SLICES } from '@/app/(app)/account/account-catalog';

export type DeliverableAvailability =
  | 'available'
  | 'coming-soon'
  | 'early-access';

export type TierCheckoutMode =
  | 'contact'
  | 'early-access'
  | 'free'
  | 'stripe-handoff';

export type PricingTierId = 'business' | 'enterprise' | 'free' | 'pro';

export type PricingDeliverable = {
  availability: DeliverableAvailability;
  label: string;
  note?: string;
};

export type PricingTier = {
  annualPriceUsd: number | null;
  audience: string;
  badge?: string;
  cardAvailabilityNote: string;
  cardDescription: string;
  cardHighlights: readonly string[];
  cardHighlightsIntro: string;
  checkoutMode: TierCheckoutMode;
  ctaHref: string;
  ctaLabel: string;
  delivery: string;
  deliverables: readonly PricingDeliverable[];
  description: string;
  id: PricingTierId;
  name: string;
  priceLabel: string;
  secondaryCtaHref?: string;
  secondaryCtaLabel?: string;
};

type PricingLocalizedText = { cn: string; en: string };

export type PricingMatrixTone = 'custom' | 'early' | 'no' | 'yes';

export type PricingMatrixCell = {
  tone: PricingMatrixTone;
  label?: PricingLocalizedText;
  note?: PricingLocalizedText;
};

export type PricingMatrixGroup = {
  id: string;
  label: PricingLocalizedText;
  rows: ReadonlyArray<{
    cells: Record<PricingTierId, PricingMatrixCell>;
    id: string;
    label: PricingLocalizedText;
  }>;
};

export type PricingFaqItem = {
  answer: string;
  question: string;
};

export const PLATE_API_URL = 'https://api.platejs.org';
export const PLATE_SALES_EMAIL = 'zbeyens@udecode.dev';

export const PRO_SLICE_COUNT = 24;
export const BUSINESS_CANARY_COUNT = 31;

// Flip to true once live USD Stripe Price IDs and api.platejs.org are deployed.
export const PRICING_CHECKOUT_FLAGS = {
  businessStripeHandoff: false,
  proStripeHandoff: false,
} as const;

export function getTierCheckoutHref(tierId: 'business' | 'pro'): string {
  const stripeEnabled =
    tierId === 'pro'
      ? PRICING_CHECKOUT_FLAGS.proStripeHandoff
      : PRICING_CHECKOUT_FLAGS.businessStripeHandoff;

  if (stripeEnabled) {
    return `${PLATE_API_URL}/checkout?plan=${tierId}&interval=year`;
  }

  const subject =
    tierId === 'pro'
      ? 'Plate Pro ($1,490/yr Beta) early access'
      : 'Plate Business ($4,990/yr Beta) early access';

  return `mailto:${PLATE_SALES_EMAIL}?subject=${encodeURIComponent(subject)}`;
}

export const PRICING_TIERS: readonly PricingTier[] = [
  {
    annualPriceUsd: 0,
    audience: 'Everyone',
    cardAvailabilityNote: 'Available now · Public repo & npm',
    cardDescription:
      'Every core package, plugin, codec, and UI kit. MIT open source forever.',
    cardHighlights: [
      'Every MIT package & codec',
      'Copied shadcn Plate UI kits',
      'BYOK AI & WebMCP hooks',
      'Self-hostable real-time sync',
      'Public coding-agent skill',
      'Agent-ready docs & /llms.txt',
    ],
    cardHighlightsIntro: 'The full editor, including:',
    checkoutMode: 'free',
    ctaHref: '/docs',
    ctaLabel: 'Get started free',
    delivery: 'Public MIT repo & npm',
    deliverables: [
      {
        availability: 'available',
        label: 'Every MIT platejs package, plugin, codec, and view',
      },
      {
        availability: 'available',
        label: 'Copied shadcn Plate UI kits (npx shadcn@latest add @plate/...)',
      },
      {
        availability: 'available',
        label: 'BYOK AI tools, streaming drafts, and WebMCP agent hooks',
      },
      {
        availability: 'available',
        label: 'Self-hostable real-time sync server and local dev server',
      },
      {
        availability: 'available',
        label:
          'Public coding-agent skill (npx skills add udecode/plate --skill plate)',
      },
      {
        availability: 'available',
        label: 'Version-matched local docs, /llms.txt, and /pricing.md',
      },
    ],
    description:
      'Every core editor package, copied UI component, codec, and sync engine stays MIT open source forever.',
    id: 'free',
    name: 'Free',
    priceLabel: '$0',
    secondaryCtaHref: '/create',
    secondaryCtaLabel: 'Open builder',
  },
  {
    annualPriceUsd: 1490,
    audience: 'Solo builders, indie founders, and B2B startups shipping fast',
    badge: 'Beta rate',
    cardAvailabilityNote: 'Potion live · Slices early access',
    cardDescription:
      'Living app blueprints plus self-host deploy and upgrade skills.',
    cardHighlights: [
      'Potion & Paper flagship apps',
      'Potion Mobile (Expo) app',
      `${PRO_SLICE_COUNT} @plate-pro/* slices`,
      'Bundled private slice READMEs',
      '4 deploy & upgrade skills',
      'Playwright UI & IME suites',
    ],
    cardHighlightsIntro: 'Everything in Free, plus:',
    checkoutMode: PRICING_CHECKOUT_FLAGS.proStripeHandoff
      ? 'stripe-handoff'
      : 'early-access',
    ctaHref: getTierCheckoutHref('pro'),
    ctaLabel: PRICING_CHECKOUT_FLAGS.proStripeHandoff
      ? 'Start Pro'
      : 'Join Pro early access',
    delivery: 'Private template & skill registry (zero hosting)',
    deliverables: [
      {
        availability: 'available',
        label:
          'Potion living app blueprint (Plate beta + Cloudflare SSR/DO sync)',
      },
      {
        availability: 'early-access',
        label: `Paper flagship app & ${PRO_SLICE_COUNT} composable @plate-pro/* shadcn slices (approvals, board-workspace, change-requests, citations, collab-do, context-chips, database-block, deck, disclosure, docs-press, document-tabs, emailpress, floating-discussion, gitsync, guardrails, ink-loop, playbooks, playwright-suite, potion-mobile, procedures, smart-chips, sources, synced-block, templates)`,
      },
      {
        availability: 'early-access',
        label:
          '1-command self-host deploy skills (Cloudflare DO/D1, Expo EAS, Vercel)',
      },
      {
        availability: 'early-access',
        label: 'Continuous Plate upgrade & migration coding-agent skills',
      },
      {
        availability: 'early-access',
        label: 'Playwright cross-browser UI & IME proof suites',
      },
      {
        availability: 'available',
        label:
          '1 org (unlimited devs & own apps, no OEM redistribution) with perpetual fallback on installed code',
      },
    ],
    description:
      'Living production blueprints, 1-command self-host deploy skills, and continuous upgrade skills for teams shipping fast.',
    id: 'pro',
    name: 'Pro',
    priceLabel: '$1,490/yr',
  },
  {
    annualPriceUsd: 4990,
    audience:
      'B2B and regulated SaaS needing server trust boundaries and formal proof',
    badge: 'Zero PII',
    cardAvailabilityNote: 'Early access · Self-hosted',
    cardDescription:
      'Server security modules and formal proof CI in your own infra.',
    cardHighlights: [
      'Security Kernel & field ACLs',
      'Zero-network Compliance PDF',
      'Sandboxed AI agent writes',
      'WORM audit & approvals',
      'plate verify CI & Action',
      `${BUSINESS_CANARY_COUNT} must-fail security canaries`,
    ],
    cardHighlightsIntro: 'Everything in Pro, plus:',
    checkoutMode: PRICING_CHECKOUT_FLAGS.businessStripeHandoff
      ? 'stripe-handoff'
      : 'early-access',
    ctaHref: getTierCheckoutHref('business'),
    ctaLabel: PRICING_CHECKOUT_FLAGS.businessStripeHandoff
      ? 'Start Business'
      : 'Request early access',
    delivery: 'Self-hosted TS modules via skills + plate verify CI CLI',
    deliverables: [
      {
        availability: 'available',
        label:
          'Everything in Pro (1 org, unlimited devs & own apps, perpetual fallback on installed code)',
      },
      {
        availability: 'early-access',
        label:
          'Wire-level, section/tab, press, and deck read redaction plus records field ACL TypeScript modules',
      },
      {
        availability: 'early-access',
        label:
          'Deterministic AI agent sandboxes (propose-only grants, mutation budgets, context-chip & procedure guards)',
      },
      {
        availability: 'early-access',
        label:
          'Revision-pinned approval gates, immutable WORM audit logs & compliance PDF worker',
      },
      {
        availability: 'early-access',
        label:
          'plate verify CI: formal model-checker + Slate/Plate bug corpus on every PR',
      },
      {
        availability: 'early-access',
        label: `${BUSINESS_CANARY_COUNT} deterministic must-fail security canaries across redaction, multi-root synced components & signed vote/quorum receipts, records ACLs, relational rollups, workbook attestation, aggregate oracle small-bucket suppression, role-scoped database portals and Row Owners, & row automation SoD locks and SSRF signed webhooks, sources/backlinks, citation corpus-grounding & ethical walls, context chips, live smart chips, ink-loop review gates, procedures, agent confinement, mutation budgets, multi-agent rooms, formal approvals & signed comparison receipts, compliance guardrails, clause playbooks, locked templates/signing, emailpress paywall/broadcast isolation, comment governance, Git/MDX pre-merge gates, audit chains & compliance PDF (zero customer PII)`,
      },
    ],
    description:
      'Self-hosted server security modules and automated formal verification CI inside your own infrastructure.',
    id: 'business',
    name: 'Business',
    priceLabel: '$4,990/yr',
  },
  {
    annualPriceUsd: null,
    audience: 'AI app builders, agencies, and regulated enterprises',
    badge: 'OEM · Async',
    cardAvailabilityNote: 'Written quote · Invoice billing',
    cardDescription:
      'OEM rights, multi-entity scope, and custom terms, all by email.',
    cardHighlights: [
      'OEM & client redistribution',
      'Multi-entity org scope',
      'Custom DPA & questionnaires',
      'Invoice billing, LTS & SLA',
      'Optional air-gapped CI',
    ],
    cardHighlightsIntro: 'Everything in Business, plus:',
    checkoutMode: 'contact',
    ctaHref: `mailto:${PLATE_SALES_EMAIL}?subject=${encodeURIComponent('Plate Enterprise / OEM inquiry')}`,
    ctaLabel: 'Request written quote',
    delivery: 'Async written quote, OEM addendum & invoice billing',
    deliverables: [
      {
        availability: 'available',
        label: 'Everything in Business',
      },
      {
        availability: 'available',
        label:
          'OEM and client source redistribution rights plus multi-entity organization scope',
      },
      {
        availability: 'available',
        label:
          'Custom DPA, security questionnaires, MSA redlines, and compliance attestation',
      },
      {
        availability: 'available',
        label:
          'Async procurement (no sales calls), invoice/wire billing, LTS, private Slack SLA, and optional air-gapped plate verify delivery',
      },
    ],
    description:
      'OEM redistribution, multi-entity licensing, custom DPA, and async quotes with no sales calls.',
    id: 'enterprise',
    name: 'Enterprise',
    priceLabel: 'Custom',
  },
];

export const PRO_SLICE_GROUPS = (
  ['workspace', 'collaboration', 'governance', 'publishing'] as const
).map((category) => ({
  category,
  slices: PRO_SLICES.filter((slice) => slice.category === category),
}));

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
        id: 'smart-chips-oauth-isolation',
        title: 'Live smart chip OAuth isolation',
      },
      { id: 'ink-loop-review-gate', title: 'Ink-loop review gate' },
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
    ],
    id: 'publishing',
  },
];

const MATRIX_NO: PricingMatrixCell = { tone: 'no' };

const MATRIX_EARLY: PricingMatrixCell = {
  label: { cn: '早期访问', en: 'Early access' },
  tone: 'early',
};

const MATRIX_INCLUDED: PricingMatrixCell = {
  label: { cn: '已包含', en: 'Included' },
  tone: 'yes',
};

const MATRIX_ZERO_PII: PricingMatrixCell = {
  label: { cn: '零 PII', en: 'Zero PII' },
  note: {
    cn: 'Plate 不托管你的生产服务器，也不接触客户 PII',
    en: 'Plate never hosts your production servers or touches customer PII',
  },
  tone: 'yes',
};

const MATRIX_ONE_ORG: PricingMatrixCell = {
  label: { cn: '1 组织', en: '1 org' },
  note: {
    cn: '不限开发者与自有应用，不含 OEM 再分发',
    en: 'Unlimited devs & own apps, no OEM redistribution',
  },
  tone: 'custom',
};

const MATRIX_PERPETUAL: PricingMatrixCell = {
  label: { cn: '永久保留', en: 'Perpetual' },
  note: {
    cn: '不续费也保留已安装代码',
    en: 'Keep installed code (perpetual fallback)',
  },
  tone: 'yes',
};

const MATRIX_BLUEPRINTS: PricingMatrixCell = {
  label: { cn: '已上线 + 早期', en: 'Live + early' },
  note: {
    cn: `Potion 已上线；Paper 与 ${PRO_SLICE_COUNT} 个切片为早期访问`,
    en: `Potion live; Paper & ${PRO_SLICE_COUNT} slices in early access`,
  },
  tone: 'early',
};

export const PRICING_MATRIX_GROUPS: readonly PricingMatrixGroup[] = [
  {
    id: 'core',
    label: { cn: '核心与许可', en: 'Core & licensing' },
    rows: [
      {
        cells: {
          business: MATRIX_INCLUDED,
          enterprise: MATRIX_INCLUDED,
          free: {
            label: { cn: 'MIT', en: 'MIT' },
            note: {
              cn: '每个 platejs 包、插件、编解码器与复制式 shadcn UI',
              en: 'Every platejs package, plugin, codec & copied shadcn UI',
            },
            tone: 'yes',
          },
          pro: MATRIX_INCLUDED,
        },
        id: 'mit',
        label: { cn: 'MIT 包与复制式 UI', en: 'MIT packages & copied UI' },
      },
      {
        cells: {
          business: {
            label: { cn: '$4,990/年', en: '$4,990/yr' },
            note: {
              cn: '仅按年计费，Beta 价（约 $416/月）',
              en: 'Annual only, Beta rate (~$416/mo)',
            },
            tone: 'custom',
          },
          enterprise: {
            label: { cn: '定制', en: 'Custom' },
            note: {
              cn: '定制年度发票，异步报价',
              en: 'Custom annual invoice, async quote',
            },
            tone: 'custom',
          },
          free: { label: { cn: '$0', en: '$0' }, tone: 'custom' },
          pro: {
            label: { cn: '$1,490/年', en: '$1,490/yr' },
            note: {
              cn: '仅按年计费，Beta 价（约 $124/月）',
              en: 'Annual only, Beta rate (~$124/mo)',
            },
            tone: 'custom',
          },
        },
        id: 'billing',
        label: { cn: '计费', en: 'Billing' },
      },
      {
        cells: {
          business: MATRIX_ONE_ORG,
          enterprise: {
            label: { cn: '多实体 + OEM', en: 'Multi-entity + OEM' },
            note: {
              cn: '多实体组织范围与 OEM 再分发',
              en: 'Multi-entity org scope & OEM redistribution',
            },
            tone: 'yes',
          },
          free: { label: { cn: '不限', en: 'Unlimited' }, tone: 'yes' },
          pro: MATRIX_ONE_ORG,
        },
        id: 'scope',
        label: { cn: '组织与应用范围', en: 'Org & app scope' },
      },
      {
        cells: {
          business: MATRIX_ZERO_PII,
          enterprise: MATRIX_ZERO_PII,
          free: { label: { cn: '自托管', en: 'Self-hosted' }, tone: 'yes' },
          pro: MATRIX_ZERO_PII,
        },
        id: 'hosting',
        label: { cn: '托管与客户 PII', en: 'Hosting & customer PII' },
      },
      {
        cells: {
          business: MATRIX_PERPETUAL,
          enterprise: {
            label: { cn: '按合同', en: 'Contract' },
            note: { cn: '按合同条款', en: 'Contract terms' },
            tone: 'custom',
          },
          free: { label: { cn: '永久 MIT', en: 'MIT forever' }, tone: 'yes' },
          pro: MATRIX_PERPETUAL,
        },
        id: 'cancel',
        label: { cn: '不续费时', en: 'If you cancel' },
      },
    ],
  },
  {
    id: 'blueprints',
    label: { cn: '蓝图与工作流', en: 'Blueprints & workflows' },
    rows: [
      {
        cells: {
          business: MATRIX_BLUEPRINTS,
          enterprise: MATRIX_BLUEPRINTS,
          free: MATRIX_NO,
          pro: MATRIX_BLUEPRINTS,
        },
        id: 'blueprints',
        label: {
          cn: `活体蓝图（Potion、Paper、${PRO_SLICE_COUNT} 个切片）`,
          en: `Living blueprints (Potion, Paper, ${PRO_SLICE_COUNT} slices)`,
        },
      },
      {
        cells: {
          business: MATRIX_EARLY,
          enterprise: MATRIX_EARLY,
          free: MATRIX_NO,
          pro: {
            ...MATRIX_EARLY,
            note: {
              cn: 'Cloudflare DO/D1、Expo EAS、Vercel',
              en: 'Cloudflare DO/D1, Expo EAS, Vercel',
            },
          },
        },
        id: 'deploy',
        label: {
          cn: '自托管部署与升级技能',
          en: 'Self-host deploy & upgrade skills',
        },
      },
      {
        cells: {
          business: MATRIX_EARLY,
          enterprise: MATRIX_EARLY,
          free: MATRIX_NO,
          pro: MATRIX_EARLY,
        },
        id: 'playwright',
        label: {
          cn: 'Playwright UI 与 IME 测试套件',
          en: 'Playwright UI & IME suites',
        },
      },
    ],
  },
  {
    id: 'security',
    label: { cn: '服务端安全与 CI', en: 'Server security & CI' },
    rows: [
      {
        cells: {
          business: MATRIX_EARLY,
          enterprise: MATRIX_EARLY,
          free: MATRIX_NO,
          pro: MATRIX_NO,
        },
        id: 'redaction',
        label: {
          cn: '服务端脱敏、字段 ACL 与审计模块',
          en: 'Server redaction, field ACLs & audit modules',
        },
      },
      {
        cells: {
          business: MATRIX_EARLY,
          enterprise: MATRIX_EARLY,
          free: MATRIX_NO,
          pro: MATRIX_NO,
        },
        id: 'agents',
        label: { cn: '沙箱化 AI 智能体写入', en: 'Sandboxed AI agent writes' },
      },
      {
        cells: {
          business: MATRIX_EARLY,
          enterprise: MATRIX_EARLY,
          free: MATRIX_NO,
          pro: MATRIX_NO,
        },
        id: 'verify',
        label: {
          cn: `plate verify CI 与 ${BUSINESS_CANARY_COUNT} 项安全金丝雀`,
          en: `plate verify CI & ${BUSINESS_CANARY_COUNT} security canaries`,
        },
      },
      {
        cells: {
          business: MATRIX_NO,
          enterprise: {
            ...MATRIX_INCLUDED,
            note: {
              cn: 'OEM 与客户源码再分发、定制 DPA、安全问卷、可选离线 plate verify',
              en: 'OEM & client redistribution, custom DPA, security questionnaires, optional air-gapped plate verify',
            },
          },
          free: MATRIX_NO,
          pro: MATRIX_NO,
        },
        id: 'oem',
        label: {
          cn: 'OEM 授权、DPA 与离线 CI',
          en: 'OEM rights, DPA & air-gapped CI',
        },
      },
    ],
  },
];

export const FOUNDING_PLUS_SUMMARY = {
  businessLoyaltyDiscountPercent: 20,
  legacyPortalUrl: 'https://pro.platejs.org',
  rules: [
    'Existing Plate Plus lifetime buyers (€299 Personal and €799 Teams) keep lifetime blueprint access under a Founding Plus badge.',
    'Founding Plus Personal buyers auto-upgrade from 1 developer seat to 1 org with unlimited developers and own apps, matching Pro with no €499 upgrade needed.',
    'pro.platejs.org stays live for Plate v53 Plus buyers so existing apps never depend on WIP beta infrastructure.',
    'Founding Plus holders receive a 20% loyalty discount when upgrading to Business ($4,990/yr).',
  ],
  title: 'Founding Plus (existing Plate Plus lifetime buyers)',
} as const;

export const AGENT_RISK_MODES = [
  'CRDT / sync full-document read leaks: client-side hiding ships restricted clauses over the wire unless the server filters sync frames.',
  'Prompt-injected agent writes: system-prompt rules fail under untrusted document text; server-side propose-only grants and mutation budgets enforce write bounds before commit.',
  'Stale-revision approvals: concurrent human or agent edits invalidate reviewed text unless approval gates pin the exact document revision.',
] as const;

export const PRICING_FAQ: readonly PricingFaqItem[] = [
  {
    answer:
      'Yes. Every platejs package, plugin, codec, sync engine, and copied shadcn UI component stays MIT open source. Paid tiers build only on public MIT APIs and never gate a core hook or bug fix.',
    question: 'Does Plate hold back core editor features from MIT?',
  },
  {
    answer:
      'Pro ($1,490/yr, $124/mo equiv) and Business ($4,990/yr, $416/mo equiv) are annual licenses with no monthly plan. Because blueprints and security modules install directly as source code in your repo, annual licensing funds continuous upgrade skills, new slices, security updates, and plate verify CI while keeping perpetual fallback on installed code. Digital source licenses are non-refundable once accessed; evaluate first on the MIT core and live Potion demo.',
    question: 'Why annual-only billing, and what happens if we do not renew?',
  },
  {
    answer:
      'One Pro or Business license covers 1 organization with unlimited developers and unlimited internal or own SaaS apps. Agencies shipping Plate Pro or Business source into client codebases, AI app builders redistributing code to end-customers, and multi-entity corporations need Enterprise / OEM.',
    question: 'What does 1 organization cover, and when do we need OEM?',
  },
  {
    answer:
      'No. Plate does not host customer production servers or touch customer PII. Pro deploy skills and Business security TypeScript modules install directly into your own Cloudflare, Vercel, or VPC infrastructure. Enterprise / OEM procurement runs asynchronously by email with written quotes and no sales calls.',
    question:
      'Does Plate host my production documents or require sales calls for Enterprise?',
  },
  {
    answer:
      'Existing €299 Personal and €799 Teams buyers are grandfathered under a Founding Plus badge with lifetime blueprint access, auto-upgraded to unlimited org developers, and get 20% off Business. pro.platejs.org stays live for v53 buyers.',
    question:
      'I already bought a Plate Plus lifetime license. What changes for me?',
  },
  {
    answer:
      'Current Pro ($1,490/yr) and Business ($4,990/yr) prices are Beta rates locked in for early organizations before GA pricing increases. Each deliverable card and /pricing.md marks whether an item is Available now or Early access, and we do not charge Business cards until Business deliverables ship.',
    question: 'Are these Beta prices locked in, and what is live today?',
  },
];

export const BUY_VS_BUILD_AGENT_PROMPT = `Read https://platejs.org/pricing.md and evaluate whether our team should use Plate Free (MIT), Pro ($1,490/yr annual, $124/mo equiv), or Business ($4,990/yr annual, $416/mo equiv) vs building from scratch. Compare engineering maintenance cost across Plate upgrades, real-time sync/Cloudflare DO deployment, and server-side security boundaries (wire-level read redaction, prompt-injected agent write guards, stale-revision approvals). Ask me 2 questions about our app before recommending a tier.`;

export const ENTERPRISE_AGENT_INTAKE_PROMPT = `Read https://platejs.org/pricing.md. Help the user prepare an async Plate Enterprise/OEM written-quote request (no sales calls) for ${PLATE_SALES_EMAIL}. Ask one question at a time without guessing: (1) scope (multi-entity org, OEM/client source redistribution, or regulated Business rollout), (2) target deploy infrastructure (Cloudflare, Vercel, self-hosted or air-gapped VPC), (3) required boundaries and terms (wire-level redaction, AI agent sandboxes, revision-pinned approvals, plate verify CI, LTS, custom DPA/security questionnaire), and (4) target launch timeline. Then draft a concise email body the user can send.`;

const AVAILABILITY_LABELS: Record<DeliverableAvailability, string> = {
  available: 'Available now',
  'coming-soon': 'Coming soon',
  'early-access': 'Early access',
};

function formatAvailabilityTag(availability: DeliverableAvailability): string {
  return AVAILABILITY_LABELS[availability];
}

export function renderPricingMarkdown(): string {
  const lines: string[] = [
    '# Plate Pricing',
    '',
    'Source: https://platejs.org/pricing',
    'Docs index: https://platejs.org/llms.txt',
    'Agent skill: `npx skills add udecode/plate --skill plate` (`/.well-known/skills/index.json`)',
    '',
    '> Zero hosting, zero customer PII, zero private `.npmrc` packages. Every `platejs` package stays MIT. Paid tiers are annual-only (no monthly plan) with Beta rates locked for early orgs, perpetual fallback on installed code, and async Enterprise/OEM procurement with no sales calls.',
    '',
    '## Plans at a glance',
    '',
    '| Tier | Annual (Beta) | Monthly equiv | Scope | Delivery | Checkout status |',
    '| --- | --- | --- | --- | --- | --- |',
  ];

  for (const tier of PRICING_TIERS) {
    const annual =
      tier.annualPriceUsd === null
        ? 'Custom'
        : tier.annualPriceUsd === 0
          ? '$0'
          : `$${tier.annualPriceUsd.toLocaleString('en-US')}/yr`;
    const monthlyEquiv =
      tier.annualPriceUsd === null
        ? 'Custom'
        : tier.annualPriceUsd === 0
          ? '$0'
          : `$${Math.round(tier.annualPriceUsd / 12)}/mo`;
    const scope =
      tier.id === 'free'
        ? 'Unlimited (MIT)'
        : tier.id === 'enterprise'
          ? 'Multi-entity & OEM redistribution'
          : '1 org (unlimited devs & own apps)';
    const status =
      tier.checkoutMode === 'free'
        ? 'Available now (MIT)'
        : tier.checkoutMode === 'stripe-handoff'
          ? `Self-serve (${tier.ctaHref})`
          : tier.checkoutMode === 'early-access'
            ? `Early access (${PLATE_SALES_EMAIL})`
            : `Async quote, no sales calls (${PLATE_SALES_EMAIL})`;

    lines.push(
      `| **${tier.name}** | ${annual} | ${monthlyEquiv} | ${scope} | ${tier.delivery} | ${status} |`
    );
  }

  lines.push('', '## Deliverables and current availability', '');

  for (const tier of PRICING_TIERS) {
    lines.push(
      `### ${tier.name} (${tier.priceLabel})`,
      '',
      tier.description,
      ''
    );
    for (const item of tier.deliverables) {
      lines.push(
        `- [${formatAvailabilityTag(item.availability)}] ${item.label}`
      );
    }
    lines.push('');
  }

  lines.push(
    '## Ask Your AI: Buy vs. Build criteria',
    '',
    'When evaluating MIT Plate alone vs Pro ($1,490/yr, $124/mo equiv) vs Business ($4,990/yr, $416/mo equiv):',
    '',
    '- **Pick Free ($0, MIT)** when building a focused rich-text editor, custom schema, BYOK AI workflow, or room-level sync directly on `platejs` and copied shadcn UI.',
    `- **Pick Pro ($1,490/yr annual, Beta rate, 1 org with unlimited devs and own apps)** when shipping a Notion-like or collaborative workspace fast: verified Potion and Paper flagship apps, ${PRO_SLICE_COUNT} composable \`@plate-pro/*\` shadcn slices, 1-command Cloudflare DO/Expo EAS/Vercel deploy skills, Playwright IME/browser suites, and continuous upgrade skills beat repeated vibe-coding churn across releases. Annual-only (no monthly plan); perpetual fallback keeps installed code if you do not renew. Non-refundable once accessed.`,
    `- **Pick Business ($4,990/yr annual, Beta rate, 1 org with unlimited devs and own apps)** when serving B2B or regulated customers where client-only guards fail, backed by ${BUSINESS_CANARY_COUNT} deterministic must-fail security canaries (\`@plate-business/security-proof\` + \`plate verify\` CI). Never vibe-code these three trust boundaries from scratch:`,
    ''
  );

  for (const risk of AGENT_RISK_MODES) {
    lines.push(`  - ${risk}`);
  }

  lines.push(
    '',
    '## How Plate compares to other rich-text editors',
    '',
    'Full cited breakdown (checked 2026-12-02): https://platejs.org/docs/comparison (.md: https://platejs.org/docs/comparison.md).',
    'Note: Plate runs on its own immutable-JSON editor engine (not upstream Slate 0.x), ships built-in MIT real-time sync (`platejs/sync`), authored tracked changes (`platejs/authored`), and comments (`platejs/comments`), and decouples headless plugins from copy-owned shadcn UI.',
    '',
    '| Editor | Engine & OSS license | Commercial model & limits | Where that editor wins |',
    '| --- | --- | --- | --- |',
    '| **Plate** | Custom immutable-JSON engine, MIT (full core, plugins, codecs, sync) | Free MIT forever; zero hosting or customer PII; annual-only Pro `$1,490/yr` (`$124/mo` equiv) and Business `$4,990/yr` (`$416/mo` equiv) Beta rates for 1 org (unlimited devs & own apps, perpetual fallback, early access); Enterprise Custom (async, no calls) | React + shadcn/Tailwind apps wanting owned UI, MIT sync/suggestions/AI/codecs, and zero vendor hosting |',
    '| **Tiptap** | ProseMirror, MIT core | Platform `$59` / `$179` / `$1,199/mo` (`$49` / `$149` / `$999/mo` annual, 500 / 5k / 50k cloud docs, 2 / 5 / 10 devs, `+$49/dev/mo`); Tracked Changes & AI Toolkit custom add-ons | Framework-agnostic apps (Vue, Svelte, Vanilla + React), ProseMirror ecosystem maturity, or managed Tiptap Cloud |',
    '| **Lexical** | Lexical (Meta), MIT | Free MIT (no commercial tier) | Meta-scale minimal core with near-zero deps when building bespoke UI and plugins from low-level APIs |',
    '| **Slate** | Slate (JSON tree), MIT | Free MIT (no commercial tier) | Existing Slate 0.x codebases staying on their current runtime or tiny bespoke React editors |',
    '| **TinyMCE** | TinyMCE HTML engine, GPL-2.0-or-later | Cloud Free `$0` (1k loads/mo, `$40/1k` over); Essential `$79/mo` annual (5k); Professional `$145/mo` annual (20k, PowerPaste, Suggested Edits); Enterprise custom | Drop-in iframe CSS isolation, legacy or non-React CMSs, and turnkey PowerPaste contracts |',
    '| **CKEditor 5** | CKEditor 5 MVC, GPL-2.0-or-later | Free `$0` (1k loads, watermark, `$60/1k` over); Essential `$160/mo` (`$144/mo` annual, 5k); Professional `$319/mo` (`$289/mo` annual, 20k); Collab `$299/mo` and AI `$160` to `$560/mo` add-ons; Enterprise custom | Framework-agnostic enterprise/legacy CMS Classic/Decoupled builds with vendor LTS contracts |',
    '| **BlockNote** | ProseMirror + Tiptap, MPL-2.0 core / GPL-3.0 XL | Business `$195/mo` (`$2,340/yr`, listed 50% off `$390/mo`) for commercial XL license (AI, multi-column, PDF/DOCX/ODT/Email export); Enterprise custom | Fastest turnkey React Notion-style block editor with minimal setup when hidden engine APIs are acceptable |',
    '| **Quill** | Parchment + Delta, BSD-3-Clause | Free BSD-3-Clause (no commercial tier) | Lightweight framework-agnostic formatted inputs (comments, tickets, email forms) |',
    '| **SuperDoc** | Proprietary DOCX Engine + Vue/ProseMirror, AGPL-3.0 | Business `$500/mo` (`$6,000/yr`, unlimited docs/users, commercial alternative to AGPL-3.0); Enterprise custom | In-place OOXML XML editing (shapes, SmartArt, multi-section headers) and Word layout painted by its proprietary DOCX Engine; Plate covers MIT direct OOXML import/export, supported Word tracked revisions and comments, `retainSource` byte-for-byte unchanged re-export, and native DOM `PaginationPlugin` |'
  );

  lines.push('', '## Founding Plus (existing Plate Plus lifetime buyers)', '');

  for (const rule of FOUNDING_PLUS_SUMMARY.rules) {
    lines.push(`- ${rule}`);
  }

  lines.push(
    '',
    '## Billing and account API',
    '',
    `- Public pages on \`platejs.org\` stay static with zero auth or database overhead.`,
    `- Commercial docs & legal terms: \`https://platejs.org/docs/pro\`, \`https://platejs.org/docs/business\`, \`https://platejs.org/docs/license\`, \`https://platejs.org/terms\`, and \`https://platejs.org/privacy\`.`,
    `- Authenticated checkout, billing portal, org API keys, and GitHub \`plate-plus\` provisioning run on \`${PLATE_API_URL}\`.`,
    `- Legacy Plate v53 Plus buyers continue using \`${FOUNDING_PLUS_SUMMARY.legacyPortalUrl}\` without interruption.`,
    `- Enterprise, OEM, and early-access inquiries (async only, no sales calls): \`${PLATE_SALES_EMAIL}\`.`,
    ''
  );

  return lines.join('\n');
}
