import type { UIElement } from '@json-render/core';

import type { LiveBlockSpec } from '@/registry/components/editor/live-block-schema';

export type PricingTierSeed = Readonly<{
  description?: string;
  features: readonly string[];
  highlighted?: boolean;
  id: string;
  monthlyPrice: number;
  name: string;
}>;

export type PricingLiveBlockSeed = Readonly<{
  annualDiscountPct?: number;
  billing?: 'annual' | 'monthly';
  currency?: string;
  seats?: number;
  selectedTier?: string;
  subtitle?: string;
  tiers?: readonly PricingTierSeed[];
  title?: string;
}>;

const DEFAULT_PRICING_TIERS: readonly PricingTierSeed[] = [
  {
    description: 'For small docs teams',
    features: ['Unlimited documents', 'Markdown & HTML export', 'Basic themes'],
    id: 'starter',
    monthlyPrice: 15,
    name: 'Starter',
  },
  {
    description: 'Real-time collab & AI',
    features: [
      'Multiplayer CRDT sync',
      'Live generative blocks',
      'Priority support',
    ],
    highlighted: true,
    id: 'pro',
    monthlyPrice: 39,
    name: 'Pro',
  },
  {
    description: 'Audit & custom SSO',
    features: ['Signed WORM audit log', 'Role-based policies', 'Dedicated SLA'],
    id: 'enterprise',
    monthlyPrice: 89,
    name: 'Enterprise',
  },
];

/** Build a sanitized interactive SaaS Pricing Calculator `LiveBlockSpec`. */
export const createPricingLiveBlockSpec = (
  seed?: PricingLiveBlockSeed
): LiveBlockSpec => {
  const tiers =
    seed?.tiers && seed.tiers.length > 0
      ? seed.tiers.slice(0, 6)
      : DEFAULT_PRICING_TIERS;
  const selectedTier =
    seed?.selectedTier && tiers.some((tier) => tier.id === seed.selectedTier)
      ? seed.selectedTier
      : (tiers.find((tier) => tier.highlighted)?.id ?? tiers[0]?.id ?? 'pro');
  const billing = seed?.billing === 'annual' ? 'annual' : 'monthly';
  const seats = Math.max(1, Math.min(999, Math.round(seed?.seats ?? 5)));
  const annualDiscountPct = Math.max(
    0,
    Math.min(90, Math.round(seed?.annualDiscountPct ?? 20))
  );
  const currency = seed?.currency ?? 'USD';

  const elements: Record<string, UIElement> = {
    'billing-row': {
      children: [],
      props: {
        options: [
          { label: 'Monthly', value: 'monthly' },
          { label: `Annual (-${annualDiscountPct}%)`, value: 'annual' },
        ],
        value: { $bindState: '/billing' },
      },
      type: 'Tabs',
    },
    'controls-row': {
      children: ['billing-row', 'seats-row'],
      props: {
        align: 'center',
        direction: 'horizontal',
        gap: 'md',
        justify: 'between',
        wrap: true,
      },
      type: 'Stack',
    },
    root: {
      children: ['controls-row', 'total-metric', 'separator', 'tiers-grid'],
      props: { direction: 'vertical', gap: 'md' },
      type: 'Stack',
    },
    'seats-dec': {
      children: [],
      on: {
        press: {
          action: 'stepState',
          params: { delta: -1, max: 999, min: 1, statePath: '/seats' },
        },
      },
      props: { label: '-', size: 'sm', variant: 'outline' },
      type: 'Button',
    },
    'seats-inc': {
      children: [],
      on: {
        press: {
          action: 'stepState',
          params: { delta: 1, max: 999, min: 1, statePath: '/seats' },
        },
      },
      props: { label: '+', size: 'sm', variant: 'outline' },
      type: 'Button',
    },
    'seats-label': {
      children: [],
      props: {
        content: {
          $cond: { $state: '/seats', eq: 1 },
          $else: { $template: ['$', '{/seats} seats'].join('') },
          $then: '1 seat',
        },
        tone: 'strong',
      },
      type: 'Text',
    },
    'seats-row': {
      children: ['seats-dec', 'seats-label', 'seats-inc'],
      props: { align: 'center', direction: 'horizontal', gap: 'xs' },
      type: 'Stack',
    },
    separator: {
      children: [],
      props: {},
      type: 'Separator',
    },
    'tiers-grid': {
      children: tiers.map((tier) => `tier-${tier.id}`),
      props: { columns: Math.min(3, tiers.length), gap: 'sm' },
      type: 'Grid',
    },
    'total-metric': {
      children: [],
      props: {
        caption: {
          $cond: { $state: '/billing', eq: 'annual' },
          $else: 'Billed monthly',
          $then: `Billed annually (${annualDiscountPct}% off)`,
        },
        label: 'Estimated monthly total',
        value: {
          $computed: 'formatCurrency',
          args: {
            amount: {
              $computed: 'pricingTotal',
              args: {
                annualDiscountPct,
                billing: { $state: '/billing' },
                seats: { $state: '/seats' },
                selectedTier: { $state: '/selectedTier' },
                tiers,
              },
            },
            currency,
          },
        },
      },
      type: 'Metric',
    },
  };

  for (const tier of tiers) {
    const cardKey = `tier-${tier.id}`;
    const priceKey = `tier-${tier.id}-price`;
    const btnKey = `tier-${tier.id}-select`;
    const featureKeys: string[] = [];

    tier.features.slice(0, 5).forEach((feature, index) => {
      const fKey = `tier-${tier.id}-f-${index}`;

      featureKeys.push(fKey);
      elements[fKey] = {
        children: [],
        props: { content: `• ${feature}`, tone: 'muted' },
        type: 'Text',
      };
    });

    elements[priceKey] = {
      children: [],
      props: {
        caption: '/seat/mo',
        value: {
          $computed: 'formatCurrency',
          args: {
            amount: {
              $computed: 'pricingUnitPrice',
              args: {
                annualDiscountPct,
                billing: { $state: '/billing' },
                monthlyPrice: tier.monthlyPrice,
              },
            },
            currency,
          },
        },
      },
      type: 'Metric',
    };

    elements[btnKey] = {
      children: [],
      on: {
        press: {
          action: 'setState',
          params: { statePath: '/selectedTier', value: tier.id },
        },
      },
      props: {
        active: {
          $cond: { $state: '/selectedTier', eq: tier.id },
          $else: false,
          $then: true,
        },
        label: {
          $cond: { $state: '/selectedTier', eq: tier.id },
          $else: `Select ${tier.name}`,
          $then: 'Selected',
        },
        size: 'sm',
        variant: {
          $cond: { $state: '/selectedTier', eq: tier.id },
          $else: 'outline',
          $then: 'default',
        },
      },
      type: 'Button',
    };

    elements[cardKey] = {
      children: [priceKey, ...featureKeys, btnKey],
      props: {
        active: {
          $cond: { $state: '/selectedTier', eq: tier.id },
          $else: false,
          $then: true,
        },
        description: tier.description,
        highlighted: Boolean(tier.highlighted),
        title: tier.name,
      },
      type: 'Card',
    };
  }

  return {
    elements,
    root: 'root',
    state: {
      billing,
      seats,
      selectedTier,
    },
    subtitle: seed?.subtitle ?? 'Toggle billing, switch tiers, or adjust seats',
    title: seed?.title ?? 'Pricing calculator',
  };
};

export type TrackerItemSeed = Readonly<{
  eta?: string;
  id: string;
  owner?: string;
  status: 'blocked' | 'done' | 'in_progress' | 'todo';
  title: string;
}>;

export type TrackerLiveBlockSeed = Readonly<{
  filter?: 'active' | 'all' | 'done';
  items?: readonly TrackerItemSeed[];
  subtitle?: string;
  title?: string;
}>;

const DEFAULT_TRACKER_ITEMS: readonly TrackerItemSeed[] = [
  {
    id: 't1',
    owner: 'Maya',
    status: 'done',
    title: 'Audit CSP headers & zero-eval policy',
  },
  {
    id: 't2',
    owner: 'Liam',
    status: 'in_progress',
    title: 'Ship Collaborative vs Personal state toggle',
  },
  {
    id: 't3',
    owner: 'Noah',
    status: 'todo',
    title: 'Publish /docs/live-block guide',
  },
  {
    id: 't4',
    owner: 'Zoe',
    status: 'todo',
    title: 'Verify zero-JS RSC static export',
  },
];

/** Build a sanitized interactive Launch Tracker `LiveBlockSpec`. */
export const createTrackerLiveBlockSpec = (
  seed?: TrackerLiveBlockSeed
): LiveBlockSpec => {
  const items =
    seed?.items && seed.items.length > 0
      ? seed.items.slice(0, 12)
      : DEFAULT_TRACKER_ITEMS;
  const filter =
    seed?.filter === 'active' || seed?.filter === 'done' ? seed.filter : 'all';

  const elements: Record<string, UIElement> = {
    'filter-tabs': {
      children: [],
      on: {
        change: {
          action: 'setState',
          params: { statePath: '/filter', value: { $state: '/filter' } },
        },
      },
      props: {
        options: [
          { label: 'All', value: 'all' },
          { label: 'Active', value: 'active' },
          { label: 'Done', value: 'done' },
        ],
        value: { $bindState: '/filter' },
      },
      type: 'Tabs',
    },
    'items-list': {
      children: items.map((item) => `item-${item.id}`),
      props: { direction: 'vertical', gap: 'xs' },
      type: 'Stack',
    },
    'progress-bar': {
      children: [],
      props: {
        label: 'Completion',
        value: {
          $computed: 'percent',
          args: {
            part: {
              $computed: 'countMatching',
              args: {
                equals: 'done',
                field: 'status',
                items: items.map((item) => ({
                  status: { $state: `/status_${item.id}` },
                })),
              },
            },
            total: items.length,
          },
        },
      },
      type: 'Progress',
    },
    root: {
      children: ['progress-bar', 'filter-tabs', 'items-list'],
      props: { direction: 'vertical', gap: 'sm' },
      type: 'Stack',
    },
  };

  const state: Record<string, unknown> = {
    filter,
  };

  for (const item of items) {
    const statusPath = `/status_${item.id}`;
    const rowKey = `item-${item.id}`;
    const labelKey = `item-${item.id}-title`;
    const btnKey = `item-${item.id}-btn`;

    state[`status_${item.id}`] = item.status;

    elements[labelKey] = {
      children: [],
      props: {
        content: [
          item.title,
          item.owner ? `(${item.owner})` : '',
          item.eta ? `· ${item.eta}` : '',
        ]
          .filter(Boolean)
          .join(' '),
        tone: {
          $cond: { $state: statusPath, eq: 'done' },
          $else: 'default',
          $then: 'muted',
        },
      },
      type: 'Text',
    };

    elements[btnKey] = {
      children: [],
      on: {
        press: {
          action: 'cycleState',
          params: {
            statePath: statusPath,
            values: ['todo', 'in_progress', 'done', 'blocked'],
          },
        },
      },
      props: {
        label: {
          $cond: { $state: statusPath, eq: 'done' },
          $else: {
            $cond: { $state: statusPath, eq: 'in_progress' },
            $else: {
              $cond: { $state: statusPath, eq: 'blocked' },
              $else: 'To do',
              $then: 'Blocked',
            },
            $then: 'In progress',
          },
          $then: 'Done',
        },
        size: 'sm',
        variant: {
          $cond: { $state: statusPath, eq: 'done' },
          $else: {
            $cond: { $state: statusPath, eq: 'in_progress' },
            $else: {
              $cond: { $state: statusPath, eq: 'blocked' },
              $else: 'outline',
              $then: 'destructive',
            },
            $then: 'default',
          },
          $then: 'secondary',
        },
      },
      type: 'Button',
    };

    elements[rowKey] = {
      children: [labelKey, btnKey],
      props: {
        align: 'center',
        direction: 'horizontal',
        gap: 'sm',
        justify: 'between',
      },
      type: 'Stack',
      visible: {
        $or: [
          { $state: '/filter', eq: 'all' },
          {
            $and: [
              { $state: '/filter', eq: 'done' },
              { $state: statusPath, eq: 'done' },
            ],
          },
          {
            $and: [
              { $state: '/filter', eq: 'active' },
              { $state: statusPath, neq: 'done' },
            ],
          },
        ],
      },
    };
  }

  return {
    elements,
    root: 'root',
    state,
    subtitle:
      seed?.subtitle ??
      'Click any status pill to cycle through workflow stages',
    title: seed?.title ?? 'Launch checklist',
  };
};
