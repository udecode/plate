import {
  BUSINESS_CANARY_COUNT,
  BUSINESS_CANARY_GROUPS,
  BUSINESS_MODULES,
  BUSINESS_SKILLS,
  type BusinessCanaryGroupId,
  getBusinessAllModulesInstallCommand,
  getBusinessSkillSyncCommand,
  getPlateVerifyCommand,
  getProSkillSyncCommand,
  getWhoamiCommand,
  PRO_SKILLS,
  PRO_SLICE_COUNT,
  PRO_SLICES,
} from '@/app/(app)/account/account-catalog';

export {
  BUSINESS_CANARY_COUNT,
  BUSINESS_CANARY_GROUPS,
  type BusinessCanaryGroupId,
  PRO_SLICE_COUNT,
};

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
export const PLATE_SITE_URL = 'https://beta.platejs.org';
export const PLATE_SALES_EMAIL = 'zbeyens@udecode.dev';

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
      'Every core package, plugin, codec, and copied UI kit. MIT forever.',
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
    cardAvailabilityNote: 'Space live · Modules early access',
    cardDescription:
      'Full-stack app templates plus self-host deploy and upgrade skills.',
    cardHighlights: [
      'Plate Space, Paper & Agent',
      'Space Mobile (Expo) app',
      `${PRO_SLICE_COUNT} @plate-pro/* modules`,
      'Bundled module READMEs',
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
          'Plate Space full-stack template (Plate beta + Cloudflare SSR/DO sync)',
      },
      {
        availability: 'early-access',
        label: `Paper flagship app, Plate Agent starter & ${PRO_SLICE_COUNT} @plate-pro/* modules (agent-automations, agent-memory, agent-starter, agent-workspace, approvals, board-workspace, branch-review, change-requests, citations, collab-do, context-chips, database-block, deck, deep-research, disclosure, doc-audio, doc-share, docs-press, document-tabs, e2ee-vault, emailpress, floating-discussion, format-blocks, gitsync, guardrails, ink-loop, live-blocks, mcp-apps, meeting-docs, playbooks, playwright-suite, procedures, smart-chips, sources, space-mobile, synced-block, templates, vault-mcp, workspace-ai, workspace-migrator, workspace-types)`,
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
      'Full-stack templates, 1-command self-host deploy skills, and continuous upgrade skills for teams shipping fast.',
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
      'Append-only audit & approvals',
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
          'Revision-pinned approval gates, append-only audit logs & compliance PDF worker',
      },
      {
        availability: 'early-access',
        label:
          'plate verify CI: formal model-checker + Slate/Plate bug corpus on every PR',
      },
      {
        availability: 'early-access',
        label: `${BUSINESS_CANARY_COUNT} deterministic must-fail security canaries covering wire redaction, field and portal ACLs, AI agent and MCP Apps sandboxing, Live Blocks, revision-pinned approvals, quarantined CSV/XLSX imports, Git pre-merge gates, tamper-evident audit chains, and zero-network Compliance PDF (zero customer PII)`,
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
    cn: `Space 已上线；Paper、Agent 与 ${PRO_SLICE_COUNT} 个模块为早期访问`,
    en: `Space live; Paper, Agent & ${PRO_SLICE_COUNT} modules in early access`,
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
    label: { cn: '模板与工作流', en: 'Templates & workflows' },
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
          cn: `全栈模板（Space、Paper、Agent、${PRO_SLICE_COUNT} 个模块）`,
          en: `Full-stack templates (Space, Paper, Agent, ${PRO_SLICE_COUNT} modules)`,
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
  personalProUpgradeCreditUsd: 299,
  rules: [
    'Existing Plate Plus Personal lifetime buyers (€299) keep lifetime Pro access (templates, @plate-pro/* modules, and Pro skills) for 1 developer seat under a Founding Plus badge, plus a $299 Year-1 credit ($1,191 first year, then $1,490/yr) when upgrading to a Pro org.',
    'Existing Plate Plus Teams lifetime buyers (€799) keep lifetime Pro access and auto-upgrade from 5 seats to 1 org with unlimited developers, matching Pro.',
    'Founding Plus holders manage lifetime access, org GitHub seats, and API keys at platejs.org/account.',
    'All Founding Plus holders preserve legacy client-project rights for Plate Plus templates and components and receive a 20% loyalty discount when upgrading to Business ($4,990/yr).',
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
      'Pro ($1,490/yr, $124/mo equiv, excl. VAT) and Business ($4,990/yr, $416/mo equiv, excl. VAT) are annual licenses with no monthly plan. Because templates and security modules install directly as source code in your repo, annual licensing funds continuous upgrade skills, new modules, security updates, and plate verify CI while keeping perpetual fallback on installed code upon ordinary cancel. You may adapt or port copied source to your own framework, database, or cloud stack; stack mismatch is not grounds for a refund. Digital source licenses are non-refundable once provisioned; evaluate first on the MIT core and live Space demo.',
    question: 'Why annual-only billing, and what happens if we do not renew?',
  },
  {
    answer:
      'One Pro or Business license covers 1 single legal entity with unlimited internal developers and unlimited internal or own SaaS apps (self-serve plate-plus GitHub invites default to 25 active seats as an anti-abuse cap; email zbeyens@udecode.dev to raise your org cap at no extra fee). Agencies shipping Plate Pro or Business source into client codebases, AI app builders redistributing code to end-customers, and multi-entity corporations need Enterprise / OEM.',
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
      'Existing €299 Personal buyers keep lifetime Pro access (templates, @plate-pro/* modules, and Pro skills) for 1 developer seat plus a $299 Year-1 credit ($1,191 first year) to upgrade to a Pro org. Existing €799 Teams buyers keep lifetime Pro access with unlimited org developers. Both preserve legacy client-project rights and get 20% off Business. Manage lifetime access at platejs.org/account.',
    question:
      'I already bought a Plate Plus lifetime license. What changes for me?',
  },
  {
    answer:
      'Current Pro ($1,490/yr, excl. VAT) and Business ($4,990/yr, excl. VAT) prices are introductory Beta rates before GA pricing. Each deliverable card and /pricing.md marks whether an item is Available now or Early access, and we do not charge Business cards until Business deliverables ship. Any future renewal price or Terms change carries at least 30 days advance notice so you can cancel penalty-free before renewal.',
    question: 'What is live today, and how do pricing or catalog updates work?',
  },
];

export const BUY_VS_BUILD_AGENT_PROMPT = `Read ${PLATE_SITE_URL}/pricing.md and evaluate whether our team should use Plate Free (MIT), Pro ($1,490/yr annual, $124/mo equiv), or Business ($4,990/yr annual, $416/mo equiv) vs building from scratch. Compare engineering maintenance cost across Plate upgrades, real-time sync/Cloudflare DO deployment, and server-side security boundaries (wire-level read redaction, prompt-injected agent write guards, stale-revision approvals). Ask me 2 questions about our app before recommending a tier.`;

export const ENTERPRISE_AGENT_INTAKE_PROMPT = `Read ${PLATE_SITE_URL}/pricing.md. Help the user prepare an async Plate Enterprise/OEM written-quote request (no sales calls) for ${PLATE_SALES_EMAIL}. Ask one question at a time without guessing: (1) scope (multi-entity org, OEM/client source redistribution, or regulated Business rollout), (2) target deploy infrastructure (Cloudflare, Vercel, self-hosted or air-gapped VPC), (3) required boundaries and terms (wire-level redaction, AI agent sandboxes, revision-pinned approvals, plate verify CI, LTS, custom DPA/security questionnaire), and (4) target launch timeline. Then draft a concise email body the user can send.`;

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
    `Source: ${PLATE_SITE_URL}/pricing`,
    `Docs index: ${PLATE_SITE_URL}/llms.txt`,
    'Agent skill: `npx skills add udecode/plate --skill plate` (`/.well-known/skills/index.json`)',
    '',
    '> Zero hosting, zero customer PII, zero private `.npmrc` packages. Every `platejs` package stays MIT. Paid tiers are annual-only (no monthly plan, prices exclude applicable VAT and taxes) with introductory Beta rates, perpetual fallback on installed code upon ordinary cancel, and async Enterprise/OEM procurement with no sales calls.',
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
    `- **Pick Pro ($1,490/yr annual, Beta rate, excl. VAT, 1 org with unlimited devs and own apps)** when shipping a Notion-like or collaborative workspace fast: verified Plate Space, Paper, and Plate Agent flagship templates, ${PRO_SLICE_COUNT} \`@plate-pro/*\` modules, 1-command Cloudflare DO/Expo EAS/Vercel deploy skills, Playwright IME/browser suites, and continuous upgrade skills beat repeated vibe-coding churn across releases. Annual-only (no monthly plan); perpetual fallback keeps installed code on ordinary cancel. Non-refundable once provisioned; stack or framework mismatch is not grounds for a refund.`,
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
    `Full cited breakdown (checked 2026-12-06): ${PLATE_SITE_URL}/docs/comparison (.md: ${PLATE_SITE_URL}/docs/comparison.md).`,
    'Note: Plate runs on its own immutable-JSON editor engine (not upstream Slate 0.x), ships built-in MIT real-time sync (`platejs/sync`), authored tracked changes (`platejs/authored`), and comments (`platejs/comments`), and decouples headless plugins from copy-owned shadcn UI.',
    '',
    '| Editor | Engine & OSS license | Commercial model & limits | Where that editor wins |',
    '| --- | --- | --- | --- |',
    '| **Plate** | Custom immutable-JSON engine, MIT (full core, plugins, codecs, sync) | Free MIT forever; zero hosting or customer PII; annual-only Pro `$1,490/yr` (`$124/mo` equiv) and Business `$4,990/yr` (`$416/mo` equiv) Beta rates for 1 org (unlimited devs & own apps, perpetual fallback, early access); Enterprise Custom (async, no calls) | React + shadcn/Tailwind apps wanting owned UI, MIT sync/suggestions/AI/codecs, and zero vendor hosting |',
    '| **Tiptap** | ProseMirror, MIT core | Platform `$59` / `$179` / `$1,199/mo` (`$49` / `$149` / `$999/mo` annual, 500 / 5k / 50k cloud docs, 2 / 5 / 10 devs, `+$49/dev/mo`); Tracked Changes & AI Toolkit custom add-ons | Framework-agnostic apps (Vue, Svelte, Vanilla + React), ProseMirror ecosystem maturity, or managed Tiptap Cloud |',
    '| **Lexical** | Lexical (Meta), MIT | Free MIT (no commercial tier) | Meta-scale minimal core with near-zero deps when building bespoke UI and plugins from low-level APIs |',
    '| **Slate** | Slate (JSON tree), MIT | Free MIT (no commercial tier) | Existing Slate 0.x codebases staying on their current runtime or tiny bespoke React editors |',
    '| **TinyMCE** | TinyMCE HTML engine, GPL-2.0-or-later | Cloud Free `$0` (1k loads/mo, `$40/1k` over); Essential `$79/mo` annual (5k); Professional `$145/mo` annual (20k, PowerPaste, Suggested Edits); Enterprise custom | Drop-in iframe CSS isolation, legacy or non-React CMSs, and single-vendor PowerPaste contracts |',
    '| **CKEditor 5** | CKEditor 5 MVC, GPL-2.0-or-later | Free `$0` (1k loads, watermark, `$60/1k` over); Essential `$160/mo` (`$144/mo` annual, 5k); Professional `$319/mo` (`$289/mo` annual, 20k); Collab `$299/mo` and AI `$160` to `$560/mo` add-ons; Enterprise custom | Framework-agnostic enterprise/legacy CMS Classic/Decoupled builds with vendor LTS contracts |',
    '| **BlockNote** | ProseMirror + Tiptap, MPL-2.0 core / GPL-3.0 XL | Business `$195/mo` (`$2,340/yr`, listed 50% off `$390/mo`) for commercial XL license (AI, multi-column, PDF/DOCX/ODT/Email export); Enterprise custom | Fastest drop-in React Notion-style block editor with minimal setup when hidden engine APIs are acceptable |',
    '| **Quill** | Parchment + Delta, BSD-3-Clause | Free BSD-3-Clause (no commercial tier) | Lightweight framework-agnostic formatted inputs (comments, tickets, email forms) |',
    '| **SuperDoc** | Proprietary DOCX Engine + Vue/ProseMirror, AGPL-3.0 | Business `$500/mo` (`$6,000/yr`, unlimited docs/users, commercial alternative to AGPL-3.0); Enterprise custom | In-place OOXML XML editing (shapes, SmartArt, multi-section headers) and Word layout painted by its proprietary DOCX Engine; Plate covers MIT direct OOXML import/export, supported Word tracked revisions and comments, `retainSource` byte-for-byte unchanged re-export, and native DOM `PaginationPlugin` |'
  );

  lines.push('', '## Founding Plus (existing Plate Plus lifetime buyers)', '');

  for (const rule of FOUNDING_PLUS_SUMMARY.rules) {
    lines.push(`- ${rule}`);
  }

  lines.push(
    '',
    '## Skills, modules & verification commands',
    '',
    `- **Pro skills (${PRO_SKILLS.length}):** ${PRO_SKILLS.map((skill) => `\`${skill.name}\``).join(', ')}`,
    `  - Sync Pro skills: \`${getProSkillSyncCommand(PLATE_API_URL)}\``,
    `- **Business modules (${BUSINESS_MODULES.length}) & skill (${BUSINESS_SKILLS.length}):** ${BUSINESS_MODULES.map((mod) => `\`@plate-business/${mod.name}\``).join(', ')}; ${BUSINESS_SKILLS.map((skill) => `\`${skill.name}\``).join(', ')}`,
    `  - Install Business modules: \`${getBusinessAllModulesInstallCommand()}\``,
    `  - Sync Business skill: \`${getBusinessSkillSyncCommand(PLATE_API_URL)}\``,
    `  - Run \`plate verify\` CI (${BUSINESS_CANARY_COUNT} canaries): \`${getPlateVerifyCommand()}\``,
    `- **Verify an org API key (` +
      '`pk_plate_*`' +
      `):** \`${getWhoamiCommand(PLATE_API_URL)}\``,
    '',
    '## Billing and account API',
    '',
    `- Public pages on \`platejs.org\` stay static with zero auth or database overhead.`,
    `- Commercial docs & legal terms: \`${PLATE_SITE_URL}/docs/pro\`, \`${PLATE_SITE_URL}/docs/business\`, \`${PLATE_SITE_URL}/docs/license\`, \`${PLATE_SITE_URL}/terms\`, and \`${PLATE_SITE_URL}/privacy\`.`,
    `- Authenticated checkout, billing portal, scoped org API keys (\`skills:read\`, \`verify:run\`), \`GET /whoami\`, and GitHub \`plate-plus\` provisioning run on \`${PLATE_API_URL}\`.`,
    `- Founding Plus holders manage lifetime access and API keys at \`${PLATE_SITE_URL}/account\`.`,
    `- Enterprise, OEM, and early-access inquiries (async only, no sales calls): \`${PLATE_SALES_EMAIL}\`.`,
    ''
  );

  return lines.join('\n');
}
