import type { NodeJSON } from 'platejs';

export const tabbableValue: readonly NodeJSON[] = [
  {
    type: 'heading',
    level: 2,
    children: [{ text: 'Checkout v2 launch review' }],
  },
  {
    type: 'paragraph',
    children: [{ text: 'Payments team · Canary ready for sign-off.' }],
  },
  {
    type: 'tabbableCard',
    kind: 'approval',
    children: [{ text: '' }],
  },
  {
    type: 'tabbableCard',
    kind: 'rollout',
    phase: 'ready',
    traffic: 10,
    children: [{ text: '' }],
  },
  {
    type: 'paragraph',
    children: [{ text: 'Pre-flight checks (lists and code keep Tab):' }],
  },
  {
    type: 'paragraph',
    indent: 1,
    listType: 'bulleted',
    children: [{ text: 'Verify Stripe webhook retries' }],
  },
  {
    type: 'paragraph',
    indent: 1,
    listType: 'bulleted',
    children: [{ text: 'Confirm Apple Pay fallback' }],
  },
  {
    type: 'paragraph',
    indent: 1,
    listType: 'bulleted',
    children: [{ text: 'Check p99 checkout latency' }],
  },
  {
    type: 'codeBlock',
    language: 'typescript',
    children: [{ text: 'export const flags = {\n  checkoutV2: true,\n};' }],
  },
  {
    type: 'paragraph',
    children: [{ text: 'Vote once every check passes.' }],
  },
  {
    type: 'tabbableCard',
    kind: 'vote',
    ship: 4,
    hold: 1,
    children: [{ text: '' }],
  },
  {
    type: 'paragraph',
    children: [{ text: 'Press Tab here to reach Send review.' }],
  },
];
