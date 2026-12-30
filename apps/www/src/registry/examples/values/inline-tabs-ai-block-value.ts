import type { NodeJSON } from 'platejs';

type TextPart = string | { code: true; text: string };

const p = (...parts: TextPart[]) => ({
  children: parts.map((part) =>
    typeof part === 'string' ? { text: part } : part
  ),
  type: 'paragraph',
});

const code = (text: string) => ({ code: true as const, text });

const toggleHeading = (level: 2 | 3 | 4, title: string, body: string[]) => ({
  children: [
    { children: [{ text: title }], level, type: 'summary' },
    ...body.map((line) => p(line)),
  ],
  type: 'details',
});

const tab = (title: string, children: Array<ReturnType<typeof p>>) => ({
  children,
  title,
  type: 'inline_tab_item',
});

export const LAUNCH_SPEC_TITLE = 'Checkout API v2 launch spec';

export const inlineTabsAiBlockValue: readonly NodeJSON[] = [
  { children: [{ text: LAUNCH_SPEC_TITLE }], level: 1, type: 'heading' },
  p('Owner: Maya Chen · Target: April 14 · Status: In review'),
  {
    children: [
      tab('Overview', [
        p(
          'Consolidates card, SEPA, and Apple Pay into one idempotent checkout session with unified webhook retries.'
        ),
        p(
          'Replaces three regional payment adapters before Q2 EU expansion and cuts merchant integration code in half.'
        ),
      ]),
      tab('API Spec', [
        p(
          code('POST /v2/checkout/sessions'),
          ' creates a session with currency, line items, and an ',
          code('Idempotency-Key'),
          ' header.'
        ),
        p(
          code('POST /v2/checkout/sessions/:id/capture'),
          ' settles funds and emits ',
          code('checkout.session.completed'),
          ' or ',
          code('checkout.session.expired'),
          '.'
        ),
      ]),
      tab('Rollout', [
        p(
          'Week 1: internal dogfood on Northwind Billing; single-currency EU VAT passed, while carts with three or more currencies still drift by 1 cent.'
        ),
        p(
          'Week 2: 5% EU canary. Roll back if p95 checkout latency exceeds 180 ms.'
        ),
        p(
          'Open risks: partial refunds past 90 days fail on the legacy ledger; webhook retries drop custom metadata above 64 KB.'
        ),
      ]),
    ],
    type: 'inline_tab_group',
  },
  { children: [{ text: 'Rollout risks' }], level: 2, type: 'heading' },
  {
    blockId: 'aib-launch-risks',
    children: [
      p(
        'EU VAT rounding on multi-currency carts is still unresolved before the 5% canary.'
      ),
      p(
        'Partial refunds past 90 days fail on the legacy ledger and require manual support.'
      ),
      p('Webhook retries drop custom metadata when payloads exceed 64 KB.'),
    ],
    contextScope: 'page',
    prompt: 'Summarize the open rollout risks in 3 short points.',
    type: 'ai_block',
  },
  toggleHeading(2, 'Decisions', [
    'Idempotency keys are scoped per merchant account for 24 hours.',
    'Legacy v1 webhooks remain active for 90 days after general availability.',
  ]),
  toggleHeading(2, 'Open questions', [
    'Should failed SEPA debits trigger an automatic card fallback link?',
  ]),
  p(''),
];
