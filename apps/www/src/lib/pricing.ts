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
  annualDiscountLabel?: string;
  annualPriceUsd: number | null;
  audience: string;
  badge?: string;
  checkoutMode: TierCheckoutMode;
  ctaHref: string;
  ctaLabel: string;
  delivery: string;
  deliverables: readonly PricingDeliverable[];
  description: string;
  id: PricingTierId;
  monthlyPriceUsd: number | null;
  name: string;
  priceLabel: string;
  secondaryCtaHref?: string;
  secondaryCtaLabel?: string;
};

export type PricingComparisonRow = {
  business: string;
  enterprise: string;
  feature: string;
  free: string;
  pro: string;
};

export type PricingFaqItem = {
  answer: string;
  question: string;
};

export const PLATE_API_URL = 'https://api.platejs.org';
export const PLATE_SALES_EMAIL = 'sales@platejs.org';

const PRO_SLICE_COUNT = 24;
const BUSINESS_CANARY_COUNT = 27;

// Flip to true once live USD Stripe Price IDs and api.platejs.org are deployed.
export const PRICING_CHECKOUT_FLAGS = {
  businessStripeHandoff: false,
  proStripeHandoff: false,
} as const;

export function getTierCheckoutHref(
  tierId: 'business' | 'pro',
  interval: 'month' | 'year'
): string {
  const stripeEnabled =
    tierId === 'pro'
      ? PRICING_CHECKOUT_FLAGS.proStripeHandoff
      : PRICING_CHECKOUT_FLAGS.businessStripeHandoff;

  if (stripeEnabled) {
    return `${PLATE_API_URL}/checkout?plan=${tierId}&interval=${interval}`;
  }

  const subject =
    tierId === 'pro'
      ? `Plate Pro (${interval === 'year' ? '$1,490/yr' : '$149/mo'}) early access`
      : `Plate Business (${interval === 'year' ? '$4,990/yr' : '$499/mo'}) early access`;

  return `mailto:${PLATE_SALES_EMAIL}?subject=${encodeURIComponent(subject)}`;
}

export const PRICING_TIERS: readonly PricingTier[] = [
  {
    annualPriceUsd: 0,
    audience: 'Everyone',
    checkoutMode: 'free',
    ctaHref: '/docs',
    ctaLabel: 'Get started free',
    delivery: 'Public MIT repo & npm',
    deliverables: [
      {
        availability: 'available',
        label: 'Every MIT platejs & plitejs package, plugin, codec, and view',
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
    monthlyPriceUsd: 0,
    name: 'Free',
    priceLabel: '$0',
    secondaryCtaHref: '/create',
    secondaryCtaLabel: 'Open builder',
  },
  {
    annualDiscountLabel: '2 months free',
    annualPriceUsd: 1490,
    audience: 'Solo builders, indie founders, and B2B startups shipping fast',
    badge: 'Most popular',
    checkoutMode: PRICING_CHECKOUT_FLAGS.proStripeHandoff
      ? 'stripe-handoff'
      : 'early-access',
    ctaHref: getTierCheckoutHref('pro', 'month'),
    ctaLabel: PRICING_CHECKOUT_FLAGS.proStripeHandoff
      ? 'Start Pro'
      : 'Join Pro early access',
    delivery: 'Private template & skill registry (zero hosting)',
    deliverables: [
      {
        availability: 'available',
        label:
          'Potion v2 living app blueprint (Plate v2 beta + Cloudflare SSR/DO sync)',
      },
      {
        availability: 'early-access',
        label: `Paper v2 flagship app & ${PRO_SLICE_COUNT} composable @plate-pro/* shadcn slices (approvals, board-workspace, change-requests, citations, collab-do, context-chips, database-block, deck, disclosure, docs-press, document-tabs, emailpress, floating-discussion, gitsync, guardrails, ink-loop, playbooks, playwright-suite, potion-mobile, procedures, smart-chips, sources, synced-block, templates)`,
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
          'Flat per org (unlimited developers) and keep what you installed if you cancel',
      },
    ],
    description:
      'Living production blueprints, 1-command self-host deploy skills, and continuous upgrade skills for teams shipping fast.',
    id: 'pro',
    monthlyPriceUsd: 149,
    name: 'Pro',
    priceLabel: '$149/mo',
  },
  {
    annualDiscountLabel: '2 months free',
    annualPriceUsd: 4990,
    audience:
      'B2B and regulated SaaS needing server trust boundaries and formal proof',
    badge: 'Zero PII',
    checkoutMode: PRICING_CHECKOUT_FLAGS.businessStripeHandoff
      ? 'stripe-handoff'
      : 'early-access',
    ctaHref: getTierCheckoutHref('business', 'month'),
    ctaLabel: PRICING_CHECKOUT_FLAGS.businessStripeHandoff
      ? 'Start Business'
      : 'Request early access',
    delivery: 'Self-hosted TS modules via skills + plate verify CI CLI',
    deliverables: [
      {
        availability: 'available',
        label: 'Everything in Pro (flat per org, unlimited developers)',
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
        label: `${BUSINESS_CANARY_COUNT} deterministic must-fail security canaries across redaction, multi-root synced components & signed vote/quorum receipts, records ACLs, sources/backlinks, citation corpus-grounding & ethical walls, context chips, live smart chips, ink-loop review gates, procedures, agent confinement, mutation budgets, multi-agent rooms, formal approvals & signed comparison receipts, compliance guardrails, clause playbooks, locked templates/signing, emailpress paywall/broadcast isolation, comment governance, Git/MDX pre-merge gates, audit chains & compliance PDF (zero customer PII)`,
      },
    ],
    description:
      'Self-hosted server security modules and automated formal verification CI inside your own infrastructure.',
    id: 'business',
    monthlyPriceUsd: 499,
    name: 'Business',
    priceLabel: '$499/mo',
  },
  {
    annualPriceUsd: null,
    audience: 'AI app builders, agencies, and regulated enterprises',
    checkoutMode: 'contact',
    ctaHref: `mailto:${PLATE_SALES_EMAIL}?subject=${encodeURIComponent('Plate Enterprise / OEM inquiry')}`,
    ctaLabel: 'Contact sales',
    delivery: 'Enterprise contract & custom attestation',
    deliverables: [
      {
        availability: 'available',
        label: 'Everything in Business',
      },
      {
        availability: 'available',
        label:
          'OEM redistribution rights (shipping Plate Pro/Business source to end-clients)',
      },
      {
        availability: 'available',
        label:
          'Custom DPA, security questionnaires, and compliance attestation',
      },
      {
        availability: 'available',
        label: 'Dedicated architecture & procurement terms',
      },
    ],
    description:
      'OEM redistribution rights, custom legal/compliance terms, and dedicated attestation for large rollouts.',
    id: 'enterprise',
    monthlyPriceUsd: null,
    name: 'Enterprise / OEM',
    priceLabel: 'From $2,000/mo',
  },
];

export const PRICING_COMPARISON_ROWS: readonly PricingComparisonRow[] = [
  {
    business: 'Included',
    enterprise: 'Included',
    feature: 'All MIT packages, codecs & copied shadcn UI',
    free: 'Included',
    pro: 'Included',
  },
  {
    business: 'Flat per org (unlimited)',
    enterprise: 'Custom / OEM',
    feature: 'Developer seats',
    free: 'Unlimited',
    pro: 'Flat per org (unlimited)',
  },
  {
    business: 'Zero customer PII',
    enterprise: 'Zero customer PII',
    feature: 'Hosting & customer data',
    free: 'Self-hosted',
    pro: 'Zero customer PII',
  },
  {
    business: 'Included (early access)',
    enterprise: 'Included + OEM rights',
    feature: `Living blueprints (Potion v2, Paper v2, and ${PRO_SLICE_COUNT} @plate-pro/* slices)`,
    free: 'No',
    pro: 'Included (Potion v2 live; slices early access)',
  },
  {
    business: 'Included (early access)',
    enterprise: 'Included',
    feature: '1-command Cloudflare DO/Expo EAS/Vercel deploy & upgrade skills',
    free: 'No',
    pro: 'Included (early access)',
  },
  {
    business: 'Included (early access)',
    enterprise: 'Included',
    feature: 'Self-hosted server redaction, agent sandboxes & audit modules',
    free: 'No',
    pro: 'No',
  },
  {
    business: 'Included (early access)',
    enterprise: 'Included + custom SLA',
    feature: `plate verify CI formal counterexample engine & ${BUSINESS_CANARY_COUNT} security canaries`,
    free: 'No',
    pro: 'No',
  },
  {
    business: 'Keep installed code',
    enterprise: 'Contract terms',
    feature: 'If you cancel subscription',
    free: 'MIT forever',
    pro: 'Keep installed code',
  },
];

export const FOUNDING_PLUS_SUMMARY = {
  businessLoyaltyDiscountPercent: 20,
  legacyPortalUrl: 'https://pro.platejs.org',
  rules: [
    'Existing Plate Plus lifetime buyers (€299 Personal and €799 Teams) keep lifetime blueprint access under a Founding Plus badge.',
    'Founding Plus Personal buyers auto-upgrade from 1 developer seat to unlimited org developers, matching Pro with no €499 upgrade needed.',
    'pro.platejs.org stays live for Plate v53 Plus buyers so existing apps never depend on WIP beta infrastructure.',
    'Founding Plus holders receive a 20% loyalty discount when upgrading to Business ($499/mo).',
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
      'Yes. Every plitejs and platejs package, plugin, codec, sync engine, and copied shadcn UI component stays MIT open source. Paid tiers build only on public MIT APIs and never gate a core hook or bug fix.',
    question: 'Does Plate hold back core editor features from MIT?',
  },
  {
    answer:
      'No. Plate does not host customer production servers or touch customer PII. Pro deploy skills and Business security TypeScript modules install directly into your own Cloudflare, Vercel, or VPC infrastructure.',
    question:
      'Does Plate host my production documents or require private .npmrc packages?',
  },
  {
    answer:
      'You keep every blueprint, component, and module already installed in your codebase forever. Staying subscribed gives you continuous Plate upgrade skills, new blueprints, security module updates, and plate verify CI runs.',
    question: 'What happens to our code if we cancel Pro or Business?',
  },
  {
    answer:
      'Existing €299 Personal and €799 Teams buyers are grandfathered under a Founding Plus badge with lifetime blueprint access, auto-upgraded to unlimited org developers, and get 20% off Business. pro.platejs.org stays live for v53 buyers.',
    question:
      'I already bought a Plate Plus lifetime license. What changes for me?',
  },
  {
    answer:
      'Each deliverable card and /pricing.md marks whether an item is Available now (MIT core, Potion v2 on Plate v2 beta) or Early access (additional Pro blueprints, deploy skills, Business security modules, and plate verify CI). We do not charge recurring Business cards until Business deliverables ship.',
    question: 'Which Pro and Business deliverables are live today?',
  },
];

export const BUY_VS_BUILD_AGENT_PROMPT = `Read https://platejs.org/pricing.md and evaluate whether our team should use Plate Free (MIT), Pro ($149/mo), or Business ($499/mo) vs building from scratch. Compare engineering maintenance cost across Plate upgrades, real-time sync/Cloudflare DO deployment, and server-side security boundaries (wire-level read redaction, prompt-injected agent write guards, stale-revision approvals). Ask me 2 questions about our app before recommending a tier.`;

export const ENTERPRISE_AGENT_INTAKE_PROMPT = `Read https://platejs.org/pricing.md. Help the user prepare a Plate Business early-access or Enterprise/OEM request for ${PLATE_SALES_EMAIL}. Ask one question at a time without guessing: (1) tier interest (Pro, Business, Enterprise/OEM), (2) team size and target deploy target (Cloudflare, Vercel, self-hosted VPC), (3) required trust boundaries (wire-level redaction, AI agent sandboxes, revision-pinned approvals, plate verify CI, OEM redistribution), and (4) target launch timeline. Then draft a concise email body the user can send.`;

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
    '> Zero hosting, zero customer PII, zero private `.npmrc` packages. Every `plitejs` and `platejs` package stays MIT. Paid tiers deliver living blueprints, 1-command self-host deploy skills, self-hosted TypeScript security modules, and `plate verify` CI running against your own infrastructure.',
    '',
    '## Plans at a glance',
    '',
    '| Tier | Monthly | Annual (2 months free) | Seats | Delivery | Checkout status |',
    '| --- | --- | --- | --- | --- | --- |',
  ];

  for (const tier of PRICING_TIERS) {
    const monthly =
      tier.monthlyPriceUsd === null
        ? tier.priceLabel
        : tier.monthlyPriceUsd === 0
          ? '$0'
          : `$${tier.monthlyPriceUsd}/mo`;
    const annual =
      tier.annualPriceUsd === null
        ? 'Custom'
        : tier.annualPriceUsd === 0
          ? '$0'
          : `$${tier.annualPriceUsd.toLocaleString('en-US')}/yr`;
    const seats =
      tier.id === 'free'
        ? 'Unlimited'
        : tier.id === 'enterprise'
          ? 'Custom / OEM'
          : 'Flat per org (unlimited devs)';
    const status =
      tier.checkoutMode === 'free'
        ? 'Available now (MIT)'
        : tier.checkoutMode === 'stripe-handoff'
          ? `Self-serve (${tier.ctaHref})`
          : tier.checkoutMode === 'early-access'
            ? `Early access (${PLATE_SALES_EMAIL})`
            : `Contact (${PLATE_SALES_EMAIL})`;

    lines.push(
      `| **${tier.name}** | ${monthly} | ${annual} | ${seats} | ${tier.delivery} | ${status} |`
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
    'When evaluating MIT Plate alone vs Pro ($149/mo) vs Business ($499/mo):',
    '',
    '- **Pick Free ($0, MIT)** when building a focused rich-text editor, custom schema, BYOK AI workflow, or room-level sync directly on `platejs` and copied shadcn UI.',
    `- **Pick Pro ($149/mo, flat per org)** when shipping a Notion-like or collaborative workspace fast: verified Potion v2 and Paper v2 flagship apps, ${PRO_SLICE_COUNT} composable \`@plate-pro/*\` shadcn slices, 1-command Cloudflare DO/Expo EAS/Vercel deploy skills, Playwright IME/browser suites, and continuous upgrade skills beat repeated vibe-coding churn across releases. Keep everything installed if you cancel.`,
    `- **Pick Business ($499/mo, flat per org)** when serving B2B or regulated customers where client-only guards fail, backed by ${BUSINESS_CANARY_COUNT} deterministic must-fail security canaries (\`@plate-business/security-proof\` + \`plate verify\` CI). Never vibe-code these three trust boundaries from scratch:`,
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
    'Note: Plate v2 runs on its own Plite (`plitejs`) immutable-JSON runtime (not upstream Slate 0.x), ships built-in MIT real-time sync (`platejs/sync`), authored tracked changes (`platejs/authored`), and comments (`platejs/comments`), and decouples headless plugins from copy-owned shadcn UI.',
    '',
    '| Editor | Engine & OSS license | Commercial model & limits | Where that editor wins |',
    '| --- | --- | --- | --- |',
    '| **Plate** | Plite (`plitejs`), MIT (full core, plugins, codecs, sync) | Free MIT forever; zero hosting or customer PII; Pro `$149/mo` (`$1,490/yr`) and Business `$499/mo` (`$4,990/yr`) flat per org (early access) | React + shadcn/Tailwind apps wanting owned UI, MIT sync/suggestions/AI/codecs, and zero vendor hosting |',
    '| **Tiptap** | ProseMirror, MIT core | Platform `$59` / `$179` / `$1,199/mo` (`$49` / `$149` / `$999/mo` annual, 500 / 5k / 50k cloud docs, 2 / 5 / 10 devs, `+$49/dev/mo`); Tracked Changes & AI Toolkit custom add-ons | Framework-agnostic apps (Vue, Svelte, Vanilla + React), ProseMirror ecosystem maturity, or managed Tiptap Cloud |',
    '| **Lexical** | Lexical (Meta), MIT | Free MIT (no commercial tier) | Meta-scale minimal core with near-zero deps when building bespoke UI and plugins from low-level APIs |',
    '| **Slate** | Slate (JSON tree), MIT | Free MIT (no commercial tier) | Existing Slate 0.x codebases staying on their current runtime or tiny bespoke React editors |',
    '| **TinyMCE** | TinyMCE HTML engine, GPL-2.0-or-later | Cloud Free `$0` (1k loads/mo, `$40/1k` over); Essential `$79/mo` annual (5k); Professional `$145/mo` annual (20k, PowerPaste, Suggested Edits); Enterprise custom | Drop-in iframe CSS isolation, legacy or non-React CMSs, and turnkey PowerPaste contracts |',
    '| **CKEditor 5** | CKEditor 5 MVC, GPL-2.0-or-later | Free `$0` (1k loads, watermark, `$60/1k` over); Essential `$160/mo` (`$144/mo` annual, 5k); Professional `$319/mo` (`$289/mo` annual, 20k); Collab `$299/mo` and AI `$160` to `$560/mo` add-ons; Enterprise custom | Framework-agnostic enterprise/legacy CMS Classic/Decoupled builds with vendor LTS contracts |',
    '| **BlockNote** | ProseMirror + Tiptap, MPL-2.0 core / GPL-3.0 XL | Business `$195/mo` (`$2,340/yr`, listed 50% off `$390/mo`) for commercial XL license (AI, multi-column, PDF/DOCX/ODT/Email export); Enterprise custom | Fastest turnkey React Notion-style block editor with minimal setup when hidden engine APIs are acceptable |',
    '| **Quill** | Parchment + Delta, BSD-3-Clause | Free BSD-3-Clause (no commercial tier) | Lightweight framework-agnostic formatted inputs (comments, tickets, email forms) |',
    '| **SuperDoc** | Proprietary DOCX Engine + Vue/ProseMirror, AGPL-3.0 | Business `$500/mo` (`$6,000/yr`, unlimited docs/users, commercial alternative to AGPL-3.0); Enterprise custom | In-place OOXML XML edits that keep shapes, SmartArt, and multi-section headers, plus Word-cloned pagination; Plate covers MIT direct OOXML import/export, supported Word tracked revisions and comments, `retainSource` byte-for-byte export of an unchanged supported package, and `PaginationPlugin` |'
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
    `- Enterprise, OEM, and early-access inquiries: \`${PLATE_SALES_EMAIL}\`.`,
    ''
  );

  return lines.join('\n');
}
