import {
  BUSINESS_CANARY_COUNT,
  BUSINESS_CANARY_GROUPS,
  BUSINESS_MODULE_COUNT,
  BUSINESS_MODULES,
  BUSINESS_SKILLS,
  BUSINESS_VERIFY_SUITE_COUNT,
  type BusinessCanaryGroupId,
  getBusinessAllModulesInstallCommand,
  getBusinessSkillSyncCommand,
  getPlateVerifyCommand,
  getProSkillSyncCommand,
  getWhoamiCommand,
  PRO_SKILL_COUNT,
  PRO_SKILLS,
  PRO_SLICE_COUNT,
  PRO_SLICES,
  type ProSliceOutcome,
} from '../app/(app)/account/account-catalog.ts';

export {
  BUSINESS_CANARY_COUNT,
  BUSINESS_CANARY_GROUPS,
  BUSINESS_MODULE_COUNT,
  BUSINESS_VERIFY_SUITE_COUNT,
  type BusinessCanaryGroupId,
  PRO_SKILL_COUNT,
  PRO_SLICE_COUNT,
  type ProSliceOutcome,
};

export type DeliverableAvailability = 'available' | 'early-preview';

export type PricingLocale = 'cn' | 'en';

export type TierCheckoutMode = 'contact' | 'free' | 'stripe-handoff';

export type PricingTierId = 'business' | 'enterprise' | 'free' | 'pro';

export type PricingDeliverable = {
  availability: DeliverableAvailability;
  label: string;
};

export type PricingTier = {
  annualPriceUsd: number | null;
  badge?: string;
  cardDescription: string;
  cardHighlights: readonly string[];
  cardHighlightsIntro: string;
  cardPreviewHighlight?: string;
  checkoutMode: TierCheckoutMode;
  ctaHref: string;
  ctaLabel: string;
  delivery: string;
  deliverables: readonly PricingDeliverable[];
  description: string;
  id: PricingTierId;
  name: string;
  priceLabel: string;
};

type PricingLocalizedText = { cn: string; en: string };

export type PricingMatrixTone = 'custom' | 'no' | 'yes';

export type PricingMatrixCell = {
  tone: PricingMatrixTone;
  label?: PricingLocalizedText;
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

export const PLATE_V54_BETA_NOTICE: PricingLocalizedText = {
  cn: 'Pro 与 Business 当前基于 platejs@54 beta 构建。在 54.0.0 GA 发布前可能存在小幅破坏性变更，可通过 plate-upgrade 技能跟进升级。',
  en: 'Pro and Business currently build on platejs@54 beta. Minor breaking changes are possible until 54.0.0 GA; keep customized apps current with the plate-upgrade skill.',
};

export const SPACE_NATIVE_PREVIEW_SCOPE = {
  buyerOwned: {
    cn: [
      'Bundle ID 与应用标识符配置',
      'Apple、Google 与 Windows 代码签名及公证',
      'EAS projectId 配置与 App Store / Google Play 提审',
      'electron-updater 发布源与更新托管',
    ],
    en: [
      'Bundle IDs and app identifiers',
      'Apple, Google, and Windows code signing and notarization',
      'EAS projectId configuration and App Store / Google Play submission',
      'electron-updater release feed hosting',
    ],
  },
  includedToday: {
    cn: [
      '移动端（apps/mobile，Expo SDK 58）：离线 SQLite 存储、Better Auth OAuth/邮箱登录、Face ID 锁定、实时 Durable Object 同步、内置离线 Plate WebView 编辑器、+ 区块插入面板、带面包屑与无拖拽 Move to 面板的嵌套子页面树、平板分屏视图、移动端 Ask AI、原生评论与修订建议抽屉，以及原生格式工具栏（粗体、斜体、下划线、代码、H1/H2、无序列表、待办列表、引用、链接、撤销/重做、触感反馈）。',
      '桌面端（apps/desktop，Electron 45.7）：封装已部署 Space 网页端的轻量壳应用，提供原生菜单、多窗口支持、自定义 macOS 标题栏、@electron/fuses 安全加固配置与 space:// 深度链接。',
    ],
    en: [
      'Mobile (apps/mobile, Expo SDK 58): offline SQLite storage, Better Auth OAuth/email sign-in, Face ID lock, live Durable Object sync, bundled offline Plate WebView editor, + block-insert sheet, nested subpage tree with breadcrumbs and drag-free Move to sheet, tablet split-view, mobile Ask AI, native Comments & Suggestions drawer, and native formatting toolbar (bold, italic, underline, code, H1/H2, bulleted list, to-do list, quote, link, undo/redo, haptics).',
      'Desktop (apps/desktop, Electron 45.7): thin wrapper around your deployed Space web app with native menus, multi-window support, custom macOS titlebar, @electron/fuses, and space:// deep links.',
    ],
  },
  inProgress: {
    cn: [
      '移动端离线冲突解决界面、操作/CRDT 级离线合并，以及媒体上传与系统分享接收',
      '桌面端离线本地优先持久化、移动端数据库/看板视图、原生拖拽页面排序（当前已提供无拖拽 Move to 面板），以及 Expo SDK 58 之外的自定义原生后台同步或语音模块',
    ],
    en: [
      'Mobile offline conflict resolution UI, op/CRDT offline merge, and native media upload and share intake',
      'Desktop offline local-first persistence, mobile Databases/Board view, native drag-and-drop page reordering (drag-free Move to sheet ships today), and custom native background sync or speech modules outside Expo SDK 58',
    ],
  },
} as const;
export const PLATE_API_URL = 'https://api.platejs.org';
export const PLATE_SITE_URL = 'https://beta.platejs.org';
export const PLATE_SALES_EMAIL = 'zbeyens@udecode.dev';
export const PLATE_VERIFY_DEMO_REPO_URL =
  'https://github.com/udecode/plate-verify-demo';
export const PLATE_VERIFY_DEMO_PR_URL = `${PLATE_VERIFY_DEMO_REPO_URL}/pull/1`;

// Flip to true once live USD Stripe Price IDs and api.platejs.org are deployed.
export const PRICING_CHECKOUT_FLAGS = {
  businessStripeHandoff: false,
  proStripeHandoff: false,
} as const;

const TIER_BADGES: Partial<Record<PricingTierId, PricingLocalizedText>> = {
  business: { cn: 'CI 验证', en: 'CI verified' },
  pro: { cn: '推荐', en: 'Popular' },
};

const TIER_CTA_LABELS: Record<
  PricingTierId,
  Record<'contact' | 'stripe', PricingLocalizedText>
> = {
  business: {
    contact: { cn: '获取 Business', en: 'Get Business' },
    stripe: { cn: '开通 Business', en: 'Start Business' },
  },
  enterprise: {
    contact: { cn: '申请书面报价', en: 'Request written quote' },
    stripe: { cn: '申请书面报价', en: 'Request written quote' },
  },
  free: {
    contact: { cn: '免费开始', en: 'Get started free' },
    stripe: { cn: '免费开始', en: 'Get started free' },
  },
  pro: {
    contact: { cn: '获取 Pro', en: 'Get Pro' },
    stripe: { cn: '开通 Pro', en: 'Start Pro' },
  },
};

const CHECKOUT_DISCLOSURES: Record<
  TierCheckoutMode,
  Record<'full' | 'short', PricingLocalizedText>
> = {
  contact: {
    full: {
      cn: '邮件下单 · 可选 15 分钟创始人配置通话',
      en: 'Email checkout · optional 15-min founder setup call',
    },
    short: { cn: '邮件下单', en: 'Email checkout' },
  },
  free: {
    full: { cn: '无需结账', en: 'No checkout' },
    short: { cn: '无需结账', en: 'No checkout' },
  },
  'stripe-handoff': {
    full: {
      cn: '自助银行卡结账 · 可选 15 分钟创始人配置通话',
      en: 'Self-serve card checkout · optional 15-min founder setup call',
    },
    short: { cn: '自助银行卡结账', en: 'Self-serve card checkout' },
  },
};

export function getTierBadge(
  tierId: PricingTierId,
  locale: PricingLocale = 'en'
): string | undefined {
  return TIER_BADGES[tierId]?.[locale];
}

export function getTierCtaLabel(
  tierId: PricingTierId,
  locale: PricingLocale = 'en'
): string {
  const isStripe =
    (tierId === 'pro' && PRICING_CHECKOUT_FLAGS.proStripeHandoff) ||
    (tierId === 'business' && PRICING_CHECKOUT_FLAGS.businessStripeHandoff);

  return TIER_CTA_LABELS[tierId][isStripe ? 'stripe' : 'contact'][locale];
}

export function getCheckoutDisclosure(
  mode: TierCheckoutMode,
  locale: PricingLocale = 'en',
  style: 'full' | 'short' = 'short'
): string {
  return CHECKOUT_DISCLOSURES[mode][style][locale];
}

export const PRICING_ATTRIBUTION_SOURCES = [
  'space',
  'paper',
  'agent',
  'blocks',
  'docs',
  'home',
] as const;

export type PricingAttributionSource =
  (typeof PRICING_ATTRIBUTION_SOURCES)[number];

const PRICING_ATTRIBUTION_SOURCE_SET: ReadonlySet<string> = new Set(
  PRICING_ATTRIBUTION_SOURCES
);

const PRICING_HASH_TO_TIER = new Map<string, PricingTierId>([
  ['business', 'business'],
  ['business-deliverables', 'business'],
  ['business-invoice', 'business'],
  ['enterprise', 'enterprise'],
  ['free', 'free'],
  ['pro', 'pro'],
  ['pro-deliverables', 'pro'],
]);

export function resolveSelectedPricingTier(input: {
  hash?: string | null;
  tierParam?: string | null;
}): PricingTierId {
  const normalizedTier = input.tierParam?.trim().toLowerCase();
  if (
    normalizedTier &&
    PRICING_TIERS.some((tier) => tier.id === normalizedTier)
  ) {
    return normalizedTier as PricingTierId;
  }

  const normalizedHash = input.hash?.trim().replace(/^#/u, '').toLowerCase();
  const hashTier = normalizedHash
    ? PRICING_HASH_TO_TIER.get(normalizedHash)
    : undefined;
  if (hashTier) {
    return hashTier;
  }

  return 'pro';
}

export function parsePricingAttributionSource(
  value: string | null | undefined
): PricingAttributionSource | undefined {
  const normalized = value?.trim().toLowerCase();

  if (!normalized || !PRICING_ATTRIBUTION_SOURCE_SET.has(normalized)) {
    return undefined;
  }

  return normalized as PricingAttributionSource;
}

const PLAN_EMAIL_DETAILS: Record<'business' | 'pro', string> = {
  business: 'Plate Business ($4,990/yr, annual)',
  pro: 'Plate Pro ($1,490/yr, annual)',
};

export function buildTierCheckoutHref(
  tierId: 'business' | 'pro',
  stripeEnabled: boolean,
  from?: PricingAttributionSource
): string {
  const source = parsePricingAttributionSource(from);

  if (stripeEnabled) {
    const fromSuffix = source ? `&from=${source}` : '';

    return `${PLATE_API_URL}/checkout?plan=${tierId}&interval=year${fromSuffix}`;
  }

  const baseSubject =
    tierId === 'pro' ? 'Plate Pro ($1,490/yr)' : 'Plate Business ($4,990/yr)';
  const subject = source ? `${baseSubject} (via ${source})` : baseSubject;
  const bodyLines = [
    'Hi Plate team,',
    '',
    `We'd like to purchase ${PLAN_EMAIL_DETAILS[tierId]}.`,
    '',
    'Company legal name: ',
    'Billing email: ',
    'GitHub org (or account): ',
    'VAT / Tax ID (optional): ',
    ...(source ? [`Source: ${source}`] : []),
  ];

  return `mailto:${PLATE_SALES_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(`${bodyLines.join('\n')}\n`)}`;
}

export function getTierCheckoutHref(
  tierId: 'business' | 'pro',
  from?: PricingAttributionSource
): string {
  const stripeEnabled =
    tierId === 'pro'
      ? PRICING_CHECKOUT_FLAGS.proStripeHandoff
      : PRICING_CHECKOUT_FLAGS.businessStripeHandoff;

  return buildTierCheckoutHref(tierId, stripeEnabled, from);
}

export function getFounderSetupCallHref(): string {
  const subject = 'Plate 15-min founder setup call';
  const bodyLines = [
    'Hi Ziad,',
    '',
    "We'd like to book a 15-min founder setup call for our Plate org.",
    '',
    'Stack (Next.js / TanStack Start / Cloudflare / Vercel): ',
    'First pack, template, or CI workflow we want to wire: ',
    'Two times that work (with timezone): ',
  ];

  return `mailto:${PLATE_SALES_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(`${bodyLines.join('\n')}\n`)}`;
}

export function getEnterpriseInquiryHref(
  from?: PricingAttributionSource
): string {
  const source = parsePricingAttributionSource(from);
  const subject = source
    ? `Plate Enterprise / OEM inquiry (via ${source})`
    : 'Plate Enterprise / OEM inquiry';
  const bodyLines = [
    'Hi Plate team,',
    '',
    "We'd like a written quote for Plate Enterprise / OEM.",
    '',
    'Company legal name: ',
    'Scope (OEM redistribution, multi-entity org, custom DPA/MSA): ',
    'Target deploy infra (Cloudflare, Vercel, self-hosted/air-gapped): ',
    'Target timeline: ',
    ...(source ? [`Source: ${source}`] : []),
  ];

  return `mailto:${PLATE_SALES_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(`${bodyLines.join('\n')}\n`)}`;
}

export const PRICING_TIERS: readonly PricingTier[] = [
  {
    annualPriceUsd: 0,
    cardDescription: 'Full rich-text editor, plugins, and copied UI kits.',
    cardHighlights: [
      'All platejs packages & codecs',
      'Copied shadcn Plate UI kits',
      'BYOK AI & WebMCP hooks',
      'Self-hostable real-time sync',
      'Coding-agent skill & /llms.txt',
    ],
    cardHighlightsIntro: 'Includes:',
    checkoutMode: 'free',
    ctaHref: '/docs',
    ctaLabel: getTierCtaLabel('free', 'en'),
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
  },
  {
    annualPriceUsd: 1490,
    badge: getTierBadge('pro', 'en'),
    cardDescription: `Three web app templates, ${PRO_SLICE_COUNT} source packs, and deploy skills.`,
    cardHighlights: [
      'Space, Paper & Agent (web)',
      `${PRO_SLICE_COUNT} @plate-pro/* source packs`,
      `${PRO_SKILL_COUNT} deploy & upgrade skills`,
      'Playwright UI & IME suites',
      'Offline sync for Expo apps',
    ],
    cardHighlightsIntro: 'Everything in Free, plus:',
    cardPreviewHighlight: 'Desktop & mobile',
    checkoutMode: PRICING_CHECKOUT_FLAGS.proStripeHandoff
      ? 'stripe-handoff'
      : 'contact',
    ctaHref: getTierCheckoutHref('pro'),
    ctaLabel: getTierCtaLabel('pro', 'en'),
    delivery: 'Self-hosted templates, packs & skills via private registry',
    deliverables: [
      {
        availability: 'available',
        label:
          'Clone three web app templates: Plate Space (TanStack Start on Cloudflare Workers, D1, and Durable Object sync), Paper, and Plate Agent',
      },
      {
        availability: 'available',
        label: `${PRO_SLICE_COUNT} copy-owned @plate-pro/* packs grouped by domain (${PRO_SLICES.map((slice) => slice.name).join(', ')})`,
      },
      {
        availability: 'available',
        label:
          'Add offline sync to an existing Expo app with @plate-pro/mobile-sync, a standalone headless SDK for react-native-webview',
      },
      {
        availability: 'available',
        label: `${PRO_SKILL_COUNT} self-host deploy and upgrade skills: plate-deploy-cloudflare (18 pack-aligned Worker scripts), plate-deploy-vercel, plate-deploy-expo (wires @plate-pro/mobile-sync into your own Expo app with buyer-owned EAS credentials and signing), and plate-upgrade (3-way sync upgrades)`,
      },
      {
        availability: 'available',
        label:
          '16 runnable Playwright cross-browser UI & IME proof suites (18 shipped files including helper and guide)',
      },
      {
        availability: 'early-preview',
        label:
          'Plate Space desktop (apps/desktop, Electron 45.7) and mobile (apps/mobile, Expo SDK 58) companions in the Space monorepo, included in Pro (scope below)',
      },
      {
        availability: 'available',
        label:
          '1 org (unlimited devs & own apps, no OEM redistribution) with perpetual fallback on installed code',
      },
    ],
    description: `Three web app templates (Plate Space, Paper, and Plate Agent), ${PRO_SLICE_COUNT} source packs, and ${PRO_SKILL_COUNT} deploy and upgrade skills, plus Space desktop and mobile companions in Early preview.`,
    id: 'pro',
    name: 'Pro',
    priceLabel: '$1,490/yr',
  },
  {
    annualPriceUsd: 4990,
    badge: getTierBadge('business', 'en'),
    cardDescription:
      'Security packs, Compliance PDF, and breach-probe CI on your infra.',
    cardHighlights: [
      `${BUSINESS_MODULE_COUNT} @plate-business/* packs`,
      'plate verify CI & SARIF alerts',
      'Zero-network Compliance PDF',
      'Prepaid annual invoice & PO',
      'Hardening skill & security updates',
      `${BUSINESS_CANARY_COUNT} available security checks`,
    ],
    cardHighlightsIntro: 'Everything in Pro, plus:',
    checkoutMode: PRICING_CHECKOUT_FLAGS.businessStripeHandoff
      ? 'stripe-handoff'
      : 'contact',
    ctaHref: getTierCheckoutHref('business'),
    ctaLabel: getTierCtaLabel('business', 'en'),
    delivery: 'Self-hosted TS packs via skills, plate verify CI & prepaid PO',
    deliverables: [
      {
        availability: 'available',
        label:
          'Everything in Pro (1 org, unlimited devs & own apps, perpetual fallback on installed code)',
      },
      {
        availability: 'available',
        label: `${BUSINESS_MODULE_COUNT} composable @plate-business/* TypeScript packs for your own apps (security-kernel, agent-security, compliance-pdf, and optional records-security) plus ongoing updates and the plate-security-hardening skill`,
      },
      {
        availability: 'available',
        label:
          'Wire-level, scoped-lens, section/tab, and zero-network Compliance PDF/raster redaction with signed Ed25519/HMAC attestations',
      },
      {
        availability: 'available',
        label:
          'Deterministic AI agent sandboxes (propose-only grants, mutation budgets, context-chip, automation, and deep-research egress guards) plus optional records field ACLs',
      },
      {
        availability: 'available',
        label:
          'Revision-pinned approval gates, append-only WORM audit logs with signed tamper-evident evidence export, SIEM sinks & IP/CIDR allowlists',
      },
      {
        availability: 'available',
        label: `plate verify CI running property-based editor fuzzing, adversarial breach probes, and shrunk counterexamples across ${BUSINESS_VERIFY_SUITE_COUNT} suites (editor, sync-security, ai-sandbox, auto-enabled records-security, and opt-in browser-editor and browser-ime) with SARIF 2.1.0 and --emit-test regression generation`,
      },
      {
        availability: 'available',
        label: `${BUSINESS_CANARY_COUNT} available security checks across ${BUSINESS_MODULE_COUNT} packs (plate verify reports exact executed vs skipped suites and probes on every run; zero customer PII)`,
      },
      {
        availability: 'available',
        label: PRICING_CHECKOUT_FLAGS.businessStripeHandoff
          ? 'Self-serve card checkout or prepaid annual invoice & Purchase Order (PO) at $4,990/yr under standard click-through Terms (async default, optional 15-min diligence call; access starts when payment clears)'
          : 'Email checkout or prepaid annual invoice & Purchase Order (PO) at $4,990/yr under standard click-through Terms (async default, optional 15-min diligence call; access starts when payment clears)',
      },
    ],
    description:
      'Self-hosted server security packs, Compliance PDF, prepaid annual PO invoicing, and property-based editor fuzzing, adversarial breach probes, and shrunk counterexample CI inside your own infrastructure.',
    id: 'business',
    name: 'Business',
    priceLabel: '$4,990/yr',
  },
  {
    annualPriceUsd: null,
    cardDescription:
      'For agencies, platforms shipping Plate, and multi-entity orgs.',
    cardHighlights: [
      'OEM & client redistribution',
      'Multi-entity org scope',
      'MSA, DPA & questionnaires',
      'Net-30 / wire, LTS & SLA',
      'Optional air-gapped CI',
    ],
    cardHighlightsIntro: 'Everything in Business, plus:',
    checkoutMode: 'contact',
    ctaHref: getEnterpriseInquiryHref(),
    ctaLabel: getTierCtaLabel('enterprise', 'en'),
    delivery: 'Async written quote, OEM addendum & Net-30/wire billing',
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
          'Custom MSA redlines, custom DPA, security questionnaires, and compliance attestation',
      },
      {
        availability: 'available',
        label:
          'Async procurement default (optional 15-min diligence call), Net-30 invoice/wire terms, LTS, private Slack SLA, and optional air-gapped plate verify delivery',
      },
    ],
    description:
      'OEM redistribution, multi-entity licensing, custom DPA, and async quotes by default (optional 15-min diligence call).',
    id: 'enterprise',
    name: 'Enterprise',
    priceLabel: 'Custom',
  },
];

export function getDocsTier(id: 'business' | 'free' | 'pro') {
  const tier = PRICING_TIERS.find((item) => item.id === id);
  if (!tier || tier.annualPriceUsd === null) {
    throw new Error(`Missing annual price for ${id}`);
  }

  return {
    badge: tier.badge,
    checkout: getCheckoutDisclosure(tier.checkoutMode, 'en', 'full'),
    monthly: Math.round(tier.annualPriceUsd / 12),
    name: id === 'free' ? 'Free (MIT)' : `Plate ${tier.name}`,
    price: tier.priceLabel,
  };
}

export const DOCS_TIERS = [
  {
    ...getDocsTier('free'),
    href: '/docs/installation',
    includes: 'Editor, plugins, UI kits, AI, collaboration, and DOCX.',
  },
  {
    ...getDocsTier('pro'),
    href: '/docs/pro',
    includes: `3 web app templates (Plate Space, Paper, Plate Agent), ${PRO_SLICE_COUNT} source packs, and ${PRO_SKILL_COUNT} deploy and upgrade skills.`,
  },
  {
    ...getDocsTier('business'),
    href: '/docs/business',
    includes: `Everything in Pro plus ${BUSINESS_MODULE_COUNT} standalone \`@plate-business/*\` packs, prepaid PO invoicing, and ${BUSINESS_CANARY_COUNT} available security checks in \`plate verify\` CI.`,
  },
] as const;

export const DOCS_TIER_SCOPE =
  '1 org, unlimited internal developers and own apps · Keep installed code · platejs@54 beta';

export const DOCS_TIER_ACTIONS = {
  business: [
    {
      href: '/pricing?from=docs&tier=business#business',
      label: 'Get Plate Business',
    },
    {
      href: '/pricing?from=docs&tier=business#business-invoice',
      label: 'Invoice & PO',
    },
  ],
  pro: [
    { href: '/pricing?from=docs&tier=pro#pro', label: 'Get Plate Pro' },
    { href: '/docs/pro/installation', label: 'Setup & install' },
  ],
} as const;

export type ProOutcomeBucketId = 'agents' | 'collab' | 'publishing';

export const PRO_OUTCOME_BUCKETS: ReadonlyArray<{
  description: PricingLocalizedText;
  id: ProOutcomeBucketId;
  slices: ReadonlyArray<(typeof PRO_SLICES)[number]['name']>;
  title: PricingLocalizedText;
}> = [
  {
    description: {
      cn: '实时协作房间、分享链接、同步块与带白板视图的关\u2060系\u2060数\u2060据\u2060库。',
      en: 'Real-time rooms, share links, synced blocks, and relational databases with boards.',
    },
    id: 'collab',
    slices: [
      'collab-do',
      'doc-share',
      'workspace-graph',
      'database-block',
      'board-workspace',
      'connectors',
      'vault-git',
    ],
    title: {
      cn: '协作、同步与数据库',
      en: 'Collab, sync & databases',
    },
  },
  {
    description: {
      cn: '带记忆与自动化的智能体运行时、深度研究、实时区块与 MCP Apps。',
      en: 'Agent runtime with memory and automations, deep research, live blocks, and MCP apps.',
    },
    id: 'agents',
    slices: [
      'agent-runtime',
      'agent-starter',
      'workspace-ai',
      'deep-research',
      'live-blocks',
      'mcp-apps',
    ],
    title: {
      cn: 'AI 智能体与工作流',
      en: 'AI agents & workflows',
    },
  },
  {
    description: {
      cn: '文档出版、幻灯片与语音；审批与法务红线；Expo 离线同步与浏览器验证。',
      en: 'Docs press, decks, and voice. Approvals and legal redlines. Expo offline sync and Playwright browser suites.',
    },
    id: 'publishing',
    slices: [
      'docs-press',
      'deck',
      'doc-voice',
      'governance',
      'legal-redlines',
      'mobile-sync',
      'playwright-suite',
    ],
    title: {
      cn: '发布、治理与 Expo SDK',
      en: 'Publishing, governance & Expo SDK',
    },
  },
];

export const PRO_SLICE_OUTCOMES: ReadonlyArray<{
  id: ProSliceOutcome;
  label: PricingLocalizedText;
  tabLabel: PricingLocalizedText;
}> = [
  {
    id: 'collab',
    label: { cn: '实时协作与分享', en: 'Realtime collab & sharing' },
    tabLabel: { cn: '协作与分享', en: 'Collab & sharing' },
  },
  {
    id: 'agents',
    label: { cn: 'AI 智能体与自动化', en: 'AI agents & automation' },
    tabLabel: { cn: 'AI 智能体', en: 'AI agents' },
  },
  {
    id: 'data',
    label: { cn: '数据库与白板', en: 'Databases & boards' },
    tabLabel: { cn: '数据库与白板', en: 'Databases & boards' },
  },
  {
    id: 'publishing',
    label: { cn: '发布与语音', en: 'Publishing & voice' },
    tabLabel: { cn: '发布与语音', en: 'Publishing & voice' },
  },
  {
    id: 'governance',
    label: { cn: '治理与法务红线', en: 'Governance & legal redlines' },
    tabLabel: { cn: '治理与法务', en: 'Governance & legal' },
  },
  {
    id: 'platform',
    label: {
      cn: '本地优先知识库、连接器与移动同步 SDK',
      en: 'Local-first vault, connectors & mobile sync SDK',
    },
    tabLabel: { cn: '知识库与移动 SDK', en: 'Vault & mobile SDK' },
  },
  {
    id: 'verification',
    label: { cn: '验证', en: 'Verification' },
    tabLabel: { cn: '验证', en: 'Verification' },
  },
];

export const PRO_SLICE_OUTCOME_GROUPS = PRO_SLICE_OUTCOMES.map((outcome) => ({
  ...outcome,
  slices: PRO_SLICES.filter((slice) => slice.outcome === outcome.id),
}));

const MATRIX_NO: PricingMatrixCell = { tone: 'no' };

const MATRIX_INCLUDED: PricingMatrixCell = {
  label: { cn: '已包含', en: 'Included' },
  tone: 'yes',
};

const MATRIX_SELF_HOSTED: PricingMatrixCell = {
  label: { cn: '自托管', en: 'Self-hosted' },
  tone: 'custom',
};

const MATRIX_ONE_ORG: PricingMatrixCell = {
  label: {
    cn: '1 组织 · 不限开发者与应用',
    en: '1 org · unlimited devs & apps',
  },
  tone: 'custom',
};

const MATRIX_KEEP_CODE: PricingMatrixCell = {
  label: { cn: '保留已安装代码', en: 'Keep installed code' },
  tone: 'custom',
};

const MATRIX_NUM = (value: string): PricingMatrixCell => ({
  label: { cn: value, en: value },
  tone: 'yes',
});

export const PRICING_MATRIX_GROUPS: readonly PricingMatrixGroup[] = [
  {
    id: 'core',
    label: { cn: '核心与许可', en: 'Core & licensing' },
    rows: [
      {
        cells: {
          business: MATRIX_INCLUDED,
          enterprise: MATRIX_INCLUDED,
          free: MATRIX_INCLUDED,
          pro: MATRIX_INCLUDED,
        },
        id: 'mit',
        label: { cn: 'MIT 包与复制式 UI', en: 'MIT packages & copied UI' },
      },
      {
        cells: {
          business: {
            label: { cn: '按年（约 $416/月）', en: 'Annual (~$416/mo)' },
            tone: 'custom',
          },
          enterprise: {
            label: { cn: 'Net-30 / 电汇发票', en: 'Net-30 / wire' },
            tone: 'custom',
          },
          free: { label: { cn: '免费', en: 'Free' }, tone: 'custom' },
          pro: {
            label: { cn: '按年（约 $124/月）', en: 'Annual (~$124/mo)' },
            tone: 'custom',
          },
        },
        id: 'billing',
        label: { cn: '计费', en: 'Billing' },
      },
      {
        cells: {
          business: {
            label: { cn: '预付年付发票 + PO', en: 'Prepaid invoice & PO' },
            tone: 'yes',
          },
          enterprise: {
            label: { cn: 'Net-30 / 电汇 / PO', en: 'Net-30 / wire / PO' },
            tone: 'yes',
          },
          free: MATRIX_NO,
          pro: MATRIX_NO,
        },
        id: 'invoice-po',
        label: { cn: '年度发票与采购单（PO）', en: 'Annual invoice & PO' },
      },
      {
        cells: {
          business: MATRIX_ONE_ORG,
          enterprise: {
            label: { cn: '多实体 + OEM', en: 'Multi-entity + OEM' },
            tone: 'custom',
          },
          free: { label: { cn: '不限', en: 'Unlimited' }, tone: 'custom' },
          pro: MATRIX_ONE_ORG,
        },
        id: 'scope',
        label: { cn: '组织与应用范围', en: 'Org & app scope' },
      },
      {
        cells: {
          business: MATRIX_SELF_HOSTED,
          enterprise: MATRIX_SELF_HOSTED,
          free: MATRIX_SELF_HOSTED,
          pro: MATRIX_SELF_HOSTED,
        },
        id: 'hosting',
        label: { cn: '托管与客户 PII', en: 'Hosting & customer PII' },
      },
      {
        cells: {
          business: MATRIX_KEEP_CODE,
          enterprise: {
            label: { cn: '按合同条款', en: 'Contract terms' },
            tone: 'custom',
          },
          free: {
            label: { cn: '永久 MIT', en: 'MIT forever' },
            tone: 'custom',
          },
          pro: MATRIX_KEEP_CODE,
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
          business: MATRIX_NUM(`3 + ${PRO_SLICE_COUNT}`),
          enterprise: MATRIX_NUM(`3 + ${PRO_SLICE_COUNT}`),
          free: MATRIX_NO,
          pro: MATRIX_NUM(`3 + ${PRO_SLICE_COUNT}`),
        },
        id: 'blueprints',
        label: {
          cn: '旗舰 Web 应用与源码模块',
          en: 'Flagship web apps & source packs',
        },
      },
      {
        cells: {
          business: MATRIX_NUM(String(PRO_SKILL_COUNT)),
          enterprise: MATRIX_NUM(String(PRO_SKILL_COUNT)),
          free: MATRIX_NO,
          pro: MATRIX_NUM(String(PRO_SKILL_COUNT)),
        },
        id: 'deploy',
        label: {
          cn: '自托管部署与升级技能',
          en: 'Self-host deploy & upgrade skills',
        },
      },
      {
        cells: {
          business: MATRIX_NUM('16'),
          enterprise: MATRIX_NUM('16'),
          free: MATRIX_NO,
          pro: MATRIX_NUM('16'),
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
          business: {
            label: {
              cn: `${BUSINESS_MODULE_COUNT} 个独立包 + 更新`,
              en: `${BUSINESS_MODULE_COUNT} standalone packs`,
            },
            tone: 'yes',
          },
          enterprise: {
            label: {
              cn: `${BUSINESS_MODULE_COUNT} 个独立包 + 更新`,
              en: `${BUSINESS_MODULE_COUNT} standalone packs`,
            },
            tone: 'yes',
          },
          free: MATRIX_NO,
          pro: {
            label: { cn: '内置于模板', en: 'Built into templates' },
            tone: 'custom',
          },
        },
        id: 'redaction',
        label: {
          cn: '服务端安全模块',
          en: 'Server security packs',
        },
      },
      {
        cells: {
          business: MATRIX_INCLUDED,
          enterprise: MATRIX_INCLUDED,
          free: MATRIX_NO,
          pro: {
            label: { cn: '内置于模板', en: 'Built into templates' },
            tone: 'custom',
          },
        },
        id: 'agents',
        label: { cn: '沙箱化 AI 智能体写入', en: 'Sandboxed AI agent writes' },
      },
      {
        cells: {
          business: {
            label: {
              cn: `${BUSINESS_CANARY_COUNT} 项可选检查`,
              en: `${BUSINESS_CANARY_COUNT} available checks`,
            },
            tone: 'yes',
          },
          enterprise: {
            label: {
              cn: `${BUSINESS_CANARY_COUNT} 项可选检查`,
              en: `${BUSINESS_CANARY_COUNT} available checks`,
            },
            tone: 'yes',
          },
          free: MATRIX_NO,
          pro: MATRIX_NO,
        },
        id: 'verify',
        label: {
          cn: 'plate verify CI 防泄漏测试',
          en: 'plate verify CI breach probes',
        },
      },
      {
        cells: {
          business: MATRIX_NO,
          enterprise: MATRIX_INCLUDED,
          free: MATRIX_NO,
          pro: MATRIX_NO,
        },
        id: 'oem',
        label: {
          cn: 'OEM、定制 MSA/DPA 与离线 CI',
          en: 'OEM, custom MSA/DPA & air-gapped CI',
        },
      },
    ],
  },
];

export const FOUNDING_PLUS_SUMMARY = {
  businessLoyaltyDiscountPercent: 20,
  personalProUpgradeCreditUsd: 299,
  rules: [
    'Personal (€299). Lifetime Pro access (templates, @plate-pro/* packs, and Pro skills) for 1 developer seat, plus a $299 Year-1 credit ($1,191 first year, then $1,490/yr) to upgrade to a Pro org.',
    'Teams (€799). Lifetime Pro access, auto-upgraded from 5 seats to 1 org with unlimited developers.',
    'Legacy rights & loyalty. Client-project rights for Plate Plus templates and components stay intact, plus 20% off Business ($4,990/yr).',
    `Self-serve portal. Manage lifetime access, org GitHub seats, and API keys at ${PLATE_SITE_URL}/account.`,
  ],
  title: 'Founding Plus',
} as const;

export const AGENT_RISK_MODES = [
  'CRDT / sync full-document read leaks. Client-side hiding ships restricted clauses over the wire unless the server filters sync frames.',
  'Prompt-injected agent writes. System-prompt rules fail under untrusted document text; server-side propose-only grants and mutation budgets enforce write bounds before commit.',
  'Stale-revision approvals. Concurrent human or agent edits invalidate reviewed text unless approval gates pin the exact document revision.',
] as const;

export const PRICING_FAQ: readonly PricingFaqItem[] = [
  {
    answer:
      'No. Every platejs package, plugin, codec, sync engine, and copied shadcn UI component stays MIT open source. Paid tiers build only on public MIT APIs and never gate a core hook or bug fix.',
    question: 'Does Plate hold back core editor features from MIT?',
  },
  {
    answer:
      'Templates and security packs install directly as source code in your repo, so Pro and Business are annual-only to fund upgrade skills, new packs, security updates, and plate verify CI. If you cancel normally or choose not to renew, the code already in your repos stays licensed for production, for good. Only updates, new downloads, plate-plus GitHub access, and plate verify CI stop.',
    question: 'Why annual-only billing, and what happens if we do not renew?',
  },
  {
    answer:
      'One Pro or Business license covers a single legal entity with unlimited internal developers and unlimited internal or own SaaS apps. Self-serve plate-plus GitHub invites default to 25 active seats as an anti-abuse cap; email zbeyens@udecode.dev to raise your org cap at no extra fee. Agencies shipping Plate Pro or Business source into client codebases, AI app builders redistributing code to end customers, and multi-entity corporations need Enterprise / OEM.',
    question: 'What does 1 organization cover, and when do we need OEM?',
  },
  {
    answer:
      'No. Plate does not host customer production servers or touch customer PII. Pro deploy skills and Business security TypeScript packs install directly into your own Cloudflare, Vercel, or VPC infrastructure. Checkout and Enterprise / OEM procurement run asynchronously by default (no required sales calls), with an optional 15-min diligence call for Business and Enterprise buyers. See /security for the printable Security & Procurement Sheet.',
    question:
      'Does Plate host my production documents or require sales calls for Enterprise?',
  },
  {
    answer:
      'Existing €299 Personal buyers keep lifetime Pro access (templates, @plate-pro/* packs, and Pro skills) for 1 developer seat plus a $299 Year-1 credit ($1,191 first year) to upgrade to a Pro org. Existing €799 Teams buyers keep lifetime Pro access with unlimited org developers. Both preserve legacy client-project rights and get 20% off Business.',
    question:
      'I already bought a Plate Plus lifetime license. What changes for me?',
  },
  {
    answer:
      "Everything on this page ships today except items marked Early preview. Active licenses include updates and new packs in your plan. Pro and Business build on the platejs@54 beta: minor breaking changes are possible until 54.0.0 GA, and plate-upgrade merges them. New prices or terms apply only at renewal, after at least 30 days' notice, and you can cancel penalty-free before then. Security tooling supports your controls; it is not certification or a HIPAA BAA.",
    question: 'What ships today, and how do pricing or catalog updates work?',
  },
];

export const BUY_VS_BUILD_AGENT_PROMPT = `Read ${PLATE_SITE_URL}/pricing.md and evaluate whether our team should use Plate Free (MIT), Pro ($1,490/yr annual, $124/mo equiv), or Business ($4,990/yr annual, $416/mo equiv) vs building from scratch. Compare engineering maintenance cost across Plate upgrades, real-time sync/Cloudflare DO deployment, and server-side security boundaries (wire-level read redaction, prompt-injected agent write guards, stale-revision approvals). Ask me 2 questions about our app before recommending a tier.`;

export const PRO_MANAGER_BRIEF: PricingLocalizedText = {
  cn: [
    'Plate Pro（$1,490/年，折合约 $124/月，不含税）：采购审批摘要',
    '',
    '- 授权范围：1 个单一法人组织，不限内部开发者与不限内部或自有 SaaS 应用（客户项目或 OEM 再分发需 Enterprise）。',
    '- 计费与回退：按年计费（无月付方案；一经开通不予退款，但提供 14 天文档支持技术栈保障）。正常取消后保留已安装源码的永久使用权，且违约享有 30 天书面通知与整改期。',
    `- 交付内容：Plate Space、Paper 与 Plate Agent 三款 Web 应用模板（Space 含早期预览版桌面端与移动端）、${PRO_SLICE_COUNT} 个自有源码 @plate-pro/* 领域包、${PRO_SKILL_COUNT} 个部署与升级技能（Cloudflare、Vercel、Expo 与三路 plate-upgrade），以及 16 套 Playwright 测试套件。`,
    '- 安全与托管：自托管于自有基础设施（Cloudflare Workers/D1/DO、Vercel 或 VPC）。Plate 不接收任何客户 PII，LLM 密钥与应用签名均由买方自管。',
    `- 管理者便捷采购：仅使用 Google 账号的管理者或财务负责人可直接在 ${PLATE_SITE_URL}/cn/account 发起结账并按 GitHub 用户名邀请开发者，无需个人 GitHub 账号。`,
    `- 参考链接：定价 ${PLATE_SITE_URL}/cn/pricing · 在线演示 https://space.platejs.org / https://paper.platejs.org / https://agent.platejs.org · 商业许可 ${PLATE_SITE_URL}/docs/license · 安全架构 ${PLATE_SITE_URL}/security`,
  ].join('\n'),
  en: [
    'Plate Pro ($1,490/yr, ~$124/mo equiv, excl. VAT): Purchase Brief',
    '',
    '- Scope: 1 organization (single legal entity), unlimited internal developers, and unlimited internal or own SaaS apps (OEM or client redistribution requires Enterprise).',
    '- Billing & fallback: Annual license (no monthly plan; non-refundable once provisioned, except under the 14-day documented supported-stack guarantee). Perpetual fallback rights on installed source code on ordinary cancel, with a 30-day written notice-and-cure period for license breaches.',
    `- Included: Plate Space, Paper, and Plate Agent web templates (plus Space desktop and mobile in Early preview), ${PRO_SLICE_COUNT} copy-owned @plate-pro/* domain packs, ${PRO_SKILL_COUNT} deploy and upgrade skills (Cloudflare, Vercel, Expo, and 3-way plate-upgrade), and 16 Playwright suites.`,
    '- Security & hosting: Self-hosted on our own infrastructure (Cloudflare Workers/D1/DO, Vercel, or VPC). Plate receives no customer PII, and we keep our own LLM keys and app signing.',
    `- Manager checkout: A Google-only manager or finance lead can start checkout in ${PLATE_SITE_URL}/account and invite developers by GitHub username without needing a personal GitHub account.`,
    `- Links: Pricing ${PLATE_SITE_URL}/pricing | Live demos https://space.platejs.org, https://paper.platejs.org, https://agent.platejs.org | License ${PLATE_SITE_URL}/docs/license | Security ${PLATE_SITE_URL}/security`,
  ].join('\n'),
};

export const ENTERPRISE_AGENT_INTAKE_PROMPT = `Read ${PLATE_SITE_URL}/pricing.md. Help the user prepare an async Plate Enterprise/OEM written-quote request (async default, optional 15-min diligence call) for ${PLATE_SALES_EMAIL}. Ask one question at a time without guessing: (1) current editor setup and what pain, risk, or deadline is driving the move, (2) scope (multi-entity org, OEM/client source redistribution, or regulated Business rollout), (3) target deploy infrastructure (Cloudflare, Vercel, self-hosted or air-gapped VPC), (4) required boundaries and terms (wire-level redaction, AI agent sandboxes, revision-pinned approvals, plate verify CI, LTS, custom DPA/security questionnaire), and (5) target launch timeline. Then draft a concise email body the user can send.`;

const AVAILABILITY_LABELS: Record<DeliverableAvailability, string> = {
  available: 'Available now',
  'early-preview': 'Early preview',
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
    '> Self-hosted, with zero customer PII sent to Plate and no private `.npmrc` packages. Every `platejs` package stays MIT. Paid tiers are annual-only (no monthly plan, prices exclude applicable VAT and taxes) with perpetual fallback on installed code upon ordinary cancel, a 30-day written notice-and-cure period for material breaches, a 14-day documented supported-stack guarantee, and async procurement by default (optional 15-min diligence call for Business and Enterprise).',
    '',
    `> **v54 beta notice:** ${PLATE_V54_BETA_NOTICE.en}`,
    '',
    '## Plans at a glance',
    '',
    '| Tier | Annual | Monthly equiv | Scope | Delivery | Checkout |',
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
          : tier.id === 'enterprise'
            ? `Async default; optional 15-min diligence call (${PLATE_SALES_EMAIL})`
            : `Email checkout (${PLATE_SALES_EMAIL})`;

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
    if (tier.id === 'pro') {
      lines.push(
        '  - Plate Space desktop & mobile (`Early preview`) scope:',
        '    - **Included today:**',
        ...SPACE_NATIVE_PREVIEW_SCOPE.includedToday.en.map(
          (detail) => `      - ${detail}`
        ),
        '    - **In progress (not yet native):**',
        ...SPACE_NATIVE_PREVIEW_SCOPE.inProgress.en.map(
          (detail) => `      - ${detail}`
        ),
        '    - **Buyer-owned:**',
        ...SPACE_NATIVE_PREVIEW_SCOPE.buyerOwned.en.map(
          (detail) => `      - ${detail}`
        ),
        `  - ${PRO_SLICE_COUNT} \`@plate-pro/*\` modules by buyer outcome:`
      );
      for (const group of PRO_SLICE_OUTCOME_GROUPS) {
        lines.push(
          `    - **${group.label.en}:** ${group.slices.map((slice) => `\`${slice.name}\``).join(', ')}`
        );
      }
    }
    lines.push('');
  }

  const businessCheckout = getCheckoutDisclosure(
    PRICING_CHECKOUT_FLAGS.businessStripeHandoff ? 'stripe-handoff' : 'contact'
  );
  lines.push(
    '## Ask Your AI: Buy vs. Build criteria',
    '',
    'When evaluating MIT Plate alone vs Pro ($1,490/yr, $124/mo equiv) vs Business ($4,990/yr, $416/mo equiv):',
    '',
    '- **Pick Free ($0, MIT)** when building a focused rich-text editor, custom schema, BYOK AI workflow, or room-level sync directly on `platejs` and copied shadcn UI.',
    '- **Pick Pro ($1,490/yr annual, 1 org with unlimited devs and own apps)** when shipping a collaborative workspace fast.',
    `  - **Included:** Plate Space, Paper, and Plate Agent web templates, Space desktop and mobile companions in Early preview, ${PRO_SLICE_COUNT} \`@plate-pro/*\` modules, and Playwright IME/browser suites.`,
    `  - **Skills:** ${PRO_SKILL_COUNT} deploy and upgrade skills for Cloudflare Workers/DO, Vercel, Expo (\`plate-deploy-expo\`, with buyer-owned EAS credentials and signing), and \`plate-upgrade\`.`,
    '  - **Terms:** Annual-only, excl. VAT, no monthly plan. Perpetual fallback on installed code upon ordinary cancel, and a 30-day written notice-and-cure period. Built on `platejs@54` beta until 54.0.0 GA.',
    '  - **Refunds:** Non-refundable once provisioned, except under our 14-day documented supported-stack guarantee and the 7-day technical non-delivery remedy.',
    '  - **Documented stack:** `platejs@54`, `React >=19.2`, `Tailwind v4`, `Node 22+`, `Next.js 16` or `TanStack Start`, `Cloudflare Workers / D1 / DO` or `Vercel`, and `Expo SDK 58` for Space mobile.',
    '- **Pick Business ($4,990/yr annual, 1 org with unlimited devs and own apps)** when serving B2B or regulated customers where client-only guards fail.',
    '  - **Added to Pro:** Pro templates ship baseline security wired into Space, Paper, and Agent. Business adds standalone `@plate-business/*` packs and updates for your own apps, including `compliance-pdf` and `records-security`, plus the `plate-security-hardening` skill.',
    `  - **CI proof:** \`plate verify\` runs property-based editor fuzzing, adversarial breach probes, and shrunk counterexamples, with ${BUSINESS_CANARY_COUNT} available security checks across ${BUSINESS_MODULE_COUNT} packs. See the full check table at ${PLATE_SITE_URL}/docs/business/verify#complete-37-check-coverage-table and the live failing PR at ${PLATE_VERIFY_DEMO_PR_URL}.`,
    `  - **Billing:** ${businessCheckout} or prepaid annual invoice & PO under standard click-through Terms.`,
    '  - **Scope:** Security tooling supports your internal security controls and testing. It does not certify compliance or create a HIPAA BAA.',
    '  - **Do not hand-roll these three trust boundaries:**'
  );

  for (const risk of AGENT_RISK_MODES) {
    lines.push(`    - ${risk}`);
  }

  lines.push(
    '',
    '## How Plate compares to other rich-text editors',
    '',
    `**Scope:** ${PLATE_SITE_URL}/compare (Markdown: ${PLATE_SITE_URL}/compare.md) covers architecture, trade-offs, and migration for 7 head-to-head editors: Tiptap, Lexical, ProseMirror, Slate, BlockNote, Quill, and CKEditor 5. This table covers licenses and prices for those 7, plus TinyMCE and SuperDoc as pricing references. Prices checked 2026-12-17.`,
    '',
    'Plate runs on its own immutable-JSON editor engine (not upstream Slate 0.x), ships built-in MIT real-time sync (`platejs/sync`), authored tracked changes (`platejs/authored`), and comments (`platejs/comments`), and decouples headless plugins from copy-owned shadcn UI. Trade-offs: the runtime is younger than ProseMirror or Lexical, the UI layer is React-focused, and Plate has no SOC 2 badge because it never hosts customer production data. In return you get an MIT core, self-hosted deployment, and perpetual fallback on cancel.',
    '',
    '| Editor | Engine & OSS license | Commercial model & limits | Where that editor wins |',
    '| --- | --- | --- | --- |',
    '| **Plate** | Custom immutable-JSON engine, MIT (full core, plugins, codecs, sync) | Free MIT forever; self-hosted, zero customer PII; annual-only Pro `$1,490/yr` (`$124/mo` equiv) and Business `$4,990/yr` (`$416/mo` equiv) for 1 org (unlimited devs & own apps, perpetual fallback, 30-day cure, 14-day supported-stack guarantee); Enterprise Custom (async default, optional 15-min call) | React + shadcn/Tailwind apps wanting owned UI, MIT sync/tracked changes/AI/codecs, unlimited own apps, and self-hosted deployment |',
    '| **Tiptap** | ProseMirror, MIT core | Tracked Changes & AI Toolkit are custom-priced add-ons on every plan (MIT in Plate); Start `$588/yr` (`$49/mo` annual, `$59/mo` monthly, 500 cloud docs, 2 devs), Team `$1,788/yr` (5k docs, 5 devs), Business `$11,988/yr` (50k docs, 10 devs); extra dev `$39/dev/mo` annual (`$49/mo` monthly) | Framework-agnostic apps (Vue, Svelte, Vanilla + React), ProseMirror ecosystem maturity, or managed Tiptap Cloud |',
    '| **Lexical** | Lexical (Meta), MIT (`@lexical/yjs`, `@lexical/markdown`) | Free MIT (no commercial tier) | Meta-scale minimal core with `@lexical/markdown` and `@lexical/yjs` when building bespoke UI, sync server, pagination, DOCX, and workspace layers from scratch |',
    '| **ProseMirror** | ProseMirror (schema and steps), MIT | Free MIT (no commercial tier) | Direct control of schema constraints, step mappings, and DOM behavior, or apps with existing ProseMirror plugins and schemas |',
    '| **Slate** | Slate (JSON tree), MIT | Free MIT (no commercial tier) | Existing Slate 0.x codebases staying on their current runtime or tiny bespoke React editors |',
    '| **TinyMCE** | TinyMCE HTML engine, GPL-2.0-or-later | Cloud Free `$0` (1k loads/mo, `$40/1k` over); Essential `$79/mo` annual (5k); Professional `$145/mo` annual (20k, PowerPaste, Suggested Edits); Enterprise custom | Drop-in iframe CSS isolation, legacy or non-React CMSs, and single-vendor PowerPaste contracts |',
    '| **CKEditor 5** | CKEditor 5 MVC, GPL-2.0-or-later | Free `$0` (1k loads, watermark, `$60/1k` over); Essential `$160/mo` (`$144/mo` annual, 5k); Professional `$319/mo` (`$289/mo` annual, 20k); Collab `$299/mo` and AI `$160` to `$560/mo` add-ons; Enterprise custom | Framework-agnostic enterprise/legacy CMS Classic/Decoupled builds with vendor LTS contracts |',
    '| **BlockNote** | ProseMirror + Tiptap, MPL-2.0 core / GPL-3.0 XL | Business `$2,340/yr` (`$195/mo` annual, listed 50% off `$390/mo`) limited to **1 application per commercial license** for XL (AI, multi-column, PDF/DOCX/ODT/Email export; all MIT in Plate, unlimited own apps in Pro); Enterprise custom | Fastest drop-in React Notion-style block editor with minimal setup when hidden engine APIs and a 1-app XL cap are acceptable |',
    '| **Quill** | Parchment + Delta, BSD-3-Clause | Free BSD-3-Clause (no commercial tier) | Lightweight framework-agnostic formatted inputs (comments, tickets, email forms) |',
    '| **SuperDoc** | Proprietary DOCX Engine + Vue/ProseMirror, AGPL-3.0 | Business `$500/mo` (`$6,000/yr`, unlimited docs/users, 1 licensed product, commercial alternative to AGPL-3.0); Enterprise custom | In-place OOXML XML editing (shapes, SmartArt, multi-section headers) and Word layout painted by its proprietary DOCX Engine; Plate covers MIT direct OOXML import/export, supported Word tracked revisions and comments, `retainSource` byte-for-byte unchanged re-export, and native DOM `PaginationPlugin` |',
    '',
    '**Sync stack trade-off (`Tiptap/Lexical + Liveblocks` vs Plate):** Liveblocks is a hosted sync backend paired with editors such as Tiptap or Lexical, not a rich-text editor. Its tiers step from `$0` Free (500 active rooms) to `$300/yr` Pro (`$25/mo` annual, 1k rooms) to `$6,000/yr` Team (`$500/mo` annual, a 20x jump for >1k rooms or annual SOC 2, plus metered overages from `$0.002/collab min`), with self-hosting reserved for Enterprise. Plate ships MIT `platejs/sync` with zero room or minute metering, paired with flat self-hosted Pro (`$1,490/yr` for 1 org, unlimited devs and own apps).'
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
    `- **Business packs (${BUSINESS_MODULES.length}) & skill (${BUSINESS_SKILLS.length}):** ${BUSINESS_MODULES.map((mod) => `\`@plate-business/${mod.name}\``).join(', ')}; ${BUSINESS_SKILLS.map((skill) => `\`${skill.name}\``).join(', ')}`,
    `  - Install Business packs: \`${getBusinessAllModulesInstallCommand()}\``,
    `  - Sync Business skill: \`${getBusinessSkillSyncCommand(PLATE_API_URL)}\``,
    `  - Run \`plate verify\` CI (${BUSINESS_CANARY_COUNT} available security checks across ${BUSINESS_MODULES.length} packs): \`${getPlateVerifyCommand()}\``,
    `  - Complete 37-check coverage table: ${PLATE_SITE_URL}/docs/business/verify#complete-37-check-coverage-table`,
    `  - Live Red PR & SARIF proof repo (zero API key required): ${PLATE_VERIFY_DEMO_PR_URL}`,
    `  - Printable Security & Procurement Sheet (self-hosted boundary, subprocessors, API key hashing, DPA, SOC 2 scope): ${PLATE_SITE_URL}/security`,
    `- **Verify an org API key (` +
      '`pk_plate_*`' +
      `):** \`${getWhoamiCommand(PLATE_API_URL)}\``,
    '',
    '## Billing and account API',
    '',
    `- Public pages on \`${PLATE_SITE_URL}\` stay static with zero auth or database overhead.`,
    `- Commercial docs, security & legal terms: \`${PLATE_SITE_URL}/docs/pro\`, \`${PLATE_SITE_URL}/docs/business\`, \`${PLATE_SITE_URL}/security\`, \`${PLATE_SITE_URL}/docs/license\`, \`${PLATE_SITE_URL}/terms\`, and \`${PLATE_SITE_URL}/privacy\`.`,
    PRICING_CHECKOUT_FLAGS.proStripeHandoff ||
      PRICING_CHECKOUT_FLAGS.businessStripeHandoff
      ? `- Authenticated checkout, billing portal, scoped org API keys (\`skills:read\`, \`verify:run\`), \`GET /whoami\`, and GitHub \`plate-plus\` provisioning run on \`${PLATE_API_URL}\`.`
      : `- Billing portal, scoped org API keys (\`skills:read\`, \`verify:run\`), \`GET /whoami\`, and GitHub \`plate-plus\` provisioning run on \`${PLATE_API_URL}\` (email checkout via \`${PLATE_SALES_EMAIL}\` until self-serve Stripe checkout is enabled).`,
    `- Founding Plus holders manage lifetime access and API keys at \`${PLATE_SITE_URL}/account\`.`,
    `- A Google-only manager or finance lead can start checkout in \`${PLATE_SITE_URL}/account\` and invite developers by GitHub username without needing a personal GitHub account.`,
    `- Prepaid annual invoice & PO at \`$4,990/yr\` (Business, standard click-through Terms, async default with optional 15-min diligence call; access starts when payment clears): \`${PLATE_SITE_URL}/pricing#business-invoice\`.`,
    `- Enterprise and OEM inquiries (Net-30/wire, custom MSA/DPA, OEM, multi-entity; async default, optional 15-min diligence call): \`${PLATE_SALES_EMAIL}\`.`,
    ''
  );

  return lines.join('\n');
}
