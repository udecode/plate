import {
  ListTodoIcon,
  type LucideIcon,
  SlidersHorizontalIcon,
} from 'lucide-react';

import {
  LIVE_BLOCK_TYPE,
  type LiveBlockSpec,
} from '@/registry/components/editor/live-block-schema';
import {
  createPricingLiveBlockSpec,
  createTrackerLiveBlockSpec,
} from '@/registry/examples/values/live-block-presets';

export const STREAM_DRAFT: LiveBlockSpec = {
  elements: {
    root: {
      children: [],
      props: { direction: 'vertical', gap: 'md' },
      type: 'Stack',
    },
  },
  root: 'root',
  state: { budget: 24_000, channels: 3 },
  subtitle: 'Drafting…',
  title: 'Launch budget',
};

// What a model streams back: one RFC 6902 patch per JSONL line.
export const STREAM_LINES = [
  '{"op":"add","path":"/elements/kpis","value":{"type":"Grid","props":{"columns":2,"gap":"sm"},"children":[]}}',
  '{"op":"add","path":"/elements/root/children/0","value":"kpis"}',
  '{"op":"add","path":"/elements/budget","value":{"type":"Metric","props":{"label":"Paid budget","value":{"$computed":"formatCurrency","args":{"amount":{"$state":"/budget"}}},"caption":"Q4"},"children":[]}}',
  '{"op":"add","path":"/elements/kpis/children/0","value":"budget"}',
  '{"op":"add","path":"/elements/reach","value":{"type":"Metric","props":{"label":"Channels","value":{"$state":"/channels"},"caption":"live"},"children":[]}}',
  '{"op":"add","path":"/elements/kpis/children/1","value":"reach"}',
  '{"op":"add","path":"/elements/controls","value":{"type":"Stack","props":{"direction":"horizontal","gap":"xs","wrap":true},"children":[]}}',
  '{"op":"add","path":"/elements/root/children/1","value":"controls"}',
  '{"op":"add","path":"/elements/less","value":{"type":"Button","props":{"label":"− $1k","size":"sm"},"on":{"press":{"action":"stepState","params":{"statePath":"/budget","delta":-1000,"min":0,"max":90000}}},"children":[]}}',
  '{"op":"add","path":"/elements/more","value":{"type":"Button","props":{"label":"+ $1k","size":"sm"},"on":{"press":{"action":"stepState","params":{"statePath":"/budget","delta":1000,"min":0,"max":90000}}},"children":[]}}',
  '{"op":"add","path":"/elements/channel","value":{"type":"Button","props":{"label":"Add channel","size":"sm","variant":"secondary"},"on":{"press":{"action":"stepState","params":{"statePath":"/channels","delta":1,"min":1,"max":8}}},"children":[]}}',
  '{"op":"add","path":"/elements/controls/children/0","value":"less"}',
  '{"op":"add","path":"/elements/controls/children/1","value":"more"}',
  '{"op":"add","path":"/elements/controls/children/2","value":"channel"}',
  '{"op":"replace","path":"/subtitle","value":"Generated live · adjust spend before sign-off"}',
];

const SHARED_PRICING_SEED = {
  seats: 25,
  selectedTier: 'team',
  tiers: [
    {
      description: 'For small docs teams',
      features: [
        'Unlimited documents',
        'Markdown & HTML export',
        'Basic themes',
      ],
      id: 'starter',
      monthlyPrice: 12,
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
      id: 'team',
      monthlyPrice: 29,
      name: 'Team',
    },
    {
      description: 'Audit & custom SSO',
      features: [
        'Signed WORM audit log',
        'Role-based policies',
        'Dedicated SLA',
      ],
      id: 'enterprise',
      monthlyPrice: 79,
      name: 'Enterprise',
    },
  ],
} as const;

export const LIVE_BLOCKS_INITIAL_VALUE = [
  {
    children: [{ text: 'Q4 Pricing & Launch Brief' }],
    id: 'brief-title',
    level: 1,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Team moves to seat-based billing on November 18. Pressure-test a few quotes with the calculator, then work the checklist down before we announce. Every change here syncs to the team.',
      },
    ],
    id: 'brief-intro',
    type: 'paragraph',
  },
  {
    children: [{ text: '' }],
    id: 'pricing',
    spec: createPricingLiveBlockSpec(SHARED_PRICING_SEED),
    stateMode: 'document',
    stateVersion: 1,
    title: 'Pricing calculator',
    type: LIVE_BLOCK_TYPE,
  },
  {
    children: [{ text: 'Ship list for launch week, owners in parentheses.' }],
    id: 'brief-checklist',
    type: 'paragraph',
  },
  {
    children: [{ text: '' }],
    id: 'checklist',
    spec: createTrackerLiveBlockSpec(),
    stateMode: 'document',
    stateVersion: 1,
    title: 'Launch checklist',
    type: LIVE_BLOCK_TYPE,
  },
  { children: [{ text: '' }], id: 'brief-end', type: 'paragraph' },
];

export const LIVE_BLOCK_PRESETS: ReadonlyArray<{
  create: () => LiveBlockSpec;
  description: string;
  icon: LucideIcon;
  label: string;
}> = [
  {
    create: () => createPricingLiveBlockSpec(SHARED_PRICING_SEED),
    description: 'Tiers, billing toggle and seat math',
    icon: SlidersHorizontalIcon,
    label: 'Pricing calculator',
  },
  {
    create: createTrackerLiveBlockSpec,
    description: 'Status pills with live completion',
    icon: ListTodoIcon,
    label: 'Launch checklist',
  },
];
