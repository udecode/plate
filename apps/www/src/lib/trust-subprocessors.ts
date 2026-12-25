export type TrustSubprocessor = {
  region: string;
  role: string;
  surface: string;
  vendor: string;
};

export const TRUST_SUBPROCESSORS: readonly TrustSubprocessor[] = [
  {
    region: 'US & EEA (DPF / SCCs)',
    role: 'Where card checkout is enabled: PCI DSS Level 1 card processing, EU VAT calculation, PDF invoices, and Billing Portal.',
    surface: 'api.platejs.org / Billing',
    vendor: 'Stripe',
  },
  {
    region: 'Global edge / US (DPF / SCCs)',
    role: 'Workers, D1, R2, Durable Objects, Turnstile bot protection, CDN, and cookieless Web Analytics.',
    surface: 'api.platejs.org, platejs.org analytics & hosted demos',
    vendor: 'Cloudflare',
  },
  {
    region: 'US & global edge (DPF / SCCs)',
    role: 'Hosting for platejs.org and AI Gateway routing for hosted interactive demos.',
    surface: 'platejs.org & hosted demos',
    vendor: 'Vercel',
  },
  {
    region: 'US (DPF / SCCs)',
    role: 'OAuth sign-in and private plate-plus organization repository delivery.',
    surface: 'api.platejs.org & plate-plus',
    vendor: 'GitHub',
  },
  {
    region: 'US (DPF / SCCs)',
    role: 'Optional OAuth sign-in, Gemini model inference, and Google Fonts for hosted interactive demos.',
    surface: 'api.platejs.org & hosted demos',
    vendor: 'Google',
  },
  {
    region: 'US (DPF / SCCs)',
    role: 'Optional model inference routed through Vercel AI Gateway for hosted interactive demos.',
    surface: 'Hosted demos only',
    vendor: 'OpenAI',
  },
  {
    region: 'US / EU (SCCs)',
    role: 'Redis-based rate limiting for hosted interactive demos.',
    surface: 'Hosted demos only',
    vendor: 'Upstash',
  },
  {
    region: 'Global CDN (EU / US)',
    role: 'Static CDN delivery for emoji and editor demo assets on hosted interactive demos.',
    surface: 'Hosted demos only',
    vendor: 'jsDelivr',
  },
];

export const TRUST_SUBPROCESSOR_CONNECTORS_NOTE =
  'Optional web-search connectors on agent.platejs.org (such as Tavily, Exa, Brave, or Firecrawl), when enabled on a hosted demo, receive only the search query submitted during that run. Installed Plate runtime code never calls back. Only source installs and online plate verify runs contact api.platejs.org, and neither sends your customer documents to UDECODE SRL.';
