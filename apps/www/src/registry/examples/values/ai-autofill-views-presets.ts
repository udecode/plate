import {
  type AutofillProvider,
  createLocalPreviewAutofillProvider,
  type DataSourceDefinition,
  type LinkedViewSpec,
} from 'platejs/database/records';

const PREVIEW_SUMMARIES: Readonly<Record<string, string>> = {
  'enterprise renewal ready after security review sign-off':
    'Security cleared. Ready to send renewal order.',
  'multi-region enterprise launch expansion on cloudflare workers':
    'Expansion active on Workers. Confirm seat tier.',
  'urgent launch migration awaiting sso policy verification':
    'Blocked on SSO policy. Escalate this week.',
};

const PREVIEW_FRENCH: Readonly<Record<string, string>> = {
  'enterprise renewal ready after security review sign-off':
    'Renouvellement prêt après validation sécurité.',
  'multi-region enterprise launch expansion on cloudflare workers':
    'Expansion multi-régions sur Cloudflare Workers.',
  'urgent launch migration awaiting sso policy verification':
    'Migration urgente en attente de validation SSO.',
};

const FALLBACK_AUTOFILL_PROVIDER = createLocalPreviewAutofillProvider();

function parsePromptFields(prompt: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const line of prompt.split('\n')) {
    if (!line.includes(':') || line.startsWith('<<<')) continue;
    const idx = line.indexOf(':');
    if (idx > 0) {
      fields.set(
        line.slice(0, idx).trim().toLowerCase(),
        line.slice(idx + 1).trim()
      );
    }
  }
  return fields;
}

export const AI_VIEWS_PREVIEW_PROVIDER: AutofillProvider = {
  id: 'records-demo-preview',
  async generate(request) {
    const fields = parsePromptFields(request.userPrompt);
    const notes = fields.get('notes') ?? '';
    const stage = fields.get('stage') ?? '';
    const noteKey = notes.trim().toLowerCase();

    let output: string | null = null;
    if (request.column.mode === 'summarize') {
      const exact = PREVIEW_SUMMARIES[noteKey];
      if (exact) {
        output = exact;
      } else if (notes) {
        const lower = `${stage} ${notes}`.toLowerCase();
        const lead =
          lower.includes('risk') ||
          lower.includes('blocked') ||
          lower.includes('urgent') ||
          lower.includes('awaiting')
            ? 'Needs attention'
            : stage || 'On track';
        const snippet = notes.split(/\s+/u).slice(0, 6).join(' ');
        output = `${lead}: ${snippet.replace(/[.,;]+$/u, '')}.`;
      }
    } else if (request.column.mode === 'translate') {
      const exact = PREVIEW_FRENCH[noteKey];
      if (exact) {
        output = exact;
      } else {
        const fallback = await FALLBACK_AUTOFILL_PROVIDER.generate(request);
        output = fallback.output.replace(/^\[[^\]]+\]\s*/u, '');
      }
    }

    if (output !== null) {
      return {
        completionChars: output.length,
        costMicros: 40,
        model: 'records-demo-preview',
        output,
        promptChars: request.systemPrompt.length + request.userPrompt.length,
      };
    }

    return FALLBACK_AUTOFILL_PROVIDER.generate(request);
  },
};

export const INITIAL_AUTOFILL_SOURCES: readonly DataSourceDefinition[] = [
  {
    columns: [
      {
        autoId: { padLength: 3, prefix: 'DEAL', separator: '-', startAt: 1 },
        id: 'deal_id',
        kind: 'auto-id',
        name: 'ID',
      },
      { id: 'account', kind: 'text', name: 'Account' },
      {
        id: 'stage',
        kind: 'select',
        name: 'Stage',
        options: ['At Risk', 'Negotiation', 'Closed Won'],
      },
      { id: 'arr', kind: 'number', name: 'ARR' },
      { id: 'notes', kind: 'text', name: 'Notes' },
      { id: 'hq', kind: 'place', name: 'Place' },
      {
        autofill: {
          autoUpdate: true,
          id: 'ai_summary',
          mode: 'summarize',
          name: 'AI Summary',
          outputType: 'text',
          sourceFields: ['account', 'stage', 'notes'],
        },
        id: 'ai_summary',
        kind: 'ai-autofill',
        name: 'AI Summary',
      },
      {
        autofill: {
          autoUpdate: true,
          id: 'ai_fr',
          mode: 'translate',
          name: 'Translate (FR)',
          outputType: 'text',
          sourceFields: ['notes'],
          targetLanguage: 'French',
        },
        id: 'ai_fr',
        kind: 'ai-autofill',
        name: 'Translate (FR)',
      },
      { id: 'updated', kind: 'date', name: 'Updated' },
    ],
    id: 'deals',
    name: 'Enterprise Deals',
    rows: [
      {
        cells: {
          account: 'Northwind Logistics',
          arr: 148_000,
          deal_id: 'DEAL-001',
          hq: {
            country: 'US',
            kind: 'place',
            label: 'San Francisco, CA',
            lat: 37.7749,
            lng: -122.4194,
            region: 'North America',
          },
          notes: 'Enterprise renewal ready after security review sign-off',
          stage: 'Closed Won',
          updated: '2026-12-04',
        },
        id: 'deal-1',
      },
      {
        cells: {
          account: 'Atelier Lumiere',
          arr: 92_000,
          deal_id: 'DEAL-002',
          hq: {
            country: 'FR',
            kind: 'place',
            label: 'Paris, France',
            lat: 48.8566,
            lng: 2.3522,
            region: 'EMEA',
          },
          notes: 'Urgent launch migration awaiting SSO policy verification',
          stage: 'At Risk',
          updated: '2026-12-03',
        },
        id: 'deal-2',
      },
      {
        cells: {
          account: 'Kuroda Robotics',
          arr: 215_000,
          deal_id: 'DEAL-003',
          hq: {
            country: 'JP',
            kind: 'place',
            label: 'Tokyo, Japan',
            lat: 35.6762,
            lng: 139.6503,
            region: 'APAC',
          },
          notes:
            'Multi-region enterprise launch expansion on Cloudflare Workers',
          stage: 'Negotiation',
          updated: '2026-12-02',
        },
        id: 'deal-3',
      },
    ],
    sequenceStates: {
      deal_id: { nextNumber: 4 },
    },
  },
  {
    columns: [
      {
        autoId: { padLength: 3, prefix: 'OPS', separator: '-', startAt: 1 },
        id: 'ops_id',
        kind: 'auto-id',
        name: 'ID',
      },
      { id: 'account', kind: 'text', name: 'Launch Hub' },
      {
        id: 'stage',
        kind: 'select',
        name: 'Status',
        options: ['At Risk', 'In Flight', 'Live'],
      },
      { id: 'arr', kind: 'number', name: 'Budget' },
      { id: 'notes', kind: 'text', name: 'Notes' },
      { id: 'hq', kind: 'place', name: 'Place' },
      { id: 'updated', kind: 'date', name: 'Updated' },
    ],
    id: 'launches',
    name: 'Regional Launches',
    rows: [
      {
        cells: {
          account: 'London Field Summit',
          arr: 48_000,
          hq: {
            country: 'UK',
            kind: 'place',
            label: 'London, UK',
            lat: 51.5072,
            lng: -0.1276,
            region: 'EMEA',
          },
          notes: 'Customer workshop ready with live self-hosted sync demo',
          ops_id: 'OPS-001',
          stage: 'Live',
          updated: '2026-12-04',
        },
        id: 'ops-1',
      },
      {
        cells: {
          account: 'Berlin Security Lab',
          arr: 64_000,
          hq: {
            country: 'DE',
            kind: 'place',
            label: 'Berlin, Germany',
            lat: 52.52,
            lng: 13.405,
            region: 'EMEA',
          },
          notes: 'Urgent compliance dry run with zero-egress firewall probes',
          ops_id: 'OPS-002',
          stage: 'In Flight',
          updated: '2026-12-01',
        },
        id: 'ops-2',
      },
    ],
    sequenceStates: {
      ops_id: { nextNumber: 3 },
    },
  },
];

export const PRIMARY_LINKED_VIEW_SPEC: LinkedViewSpec = {
  activeTabId: 'deals-table',
  id: 'revenue-linked-view',
  tabs: [
    {
      conditionalColor: [
        {
          color: 'red',
          field: 'stage',
          op: 'eq',
          target: 'row',
          value: 'At Risk',
        },
        {
          color: 'green',
          field: 'stage',
          op: 'eq',
          target: 'cell',
          targetField: 'stage',
          value: 'Closed Won',
        },
        {
          color: 'blue',
          field: 'arr',
          op: 'gte',
          target: 'cell',
          targetField: 'arr',
          value: 150_000,
        },
      ],
      id: 'deals-table',
      name: 'AI Autofill Table',
      sourceIds: ['deals'],
      viewType: 'table',
      visibleColumns: [
        'deal_id',
        'account',
        'stage',
        'arr',
        'notes',
        'ai_summary',
        'ai_fr',
      ],
    },
    {
      conditionalColor: [
        {
          color: 'red',
          field: 'stage',
          op: 'eq',
          target: 'row',
          value: 'At Risk',
        },
      ],
      feed: {
        bodyField: 'notes',
        statusField: 'stage',
        timestampField: 'updated',
        titleField: 'account',
      },
      id: 'all-feed',
      name: 'Multi-Source Feed',
      sourceIds: ['deals', 'launches'],
      viewType: 'feed',
    },
    {
      conditionalColor: [
        {
          color: 'red',
          field: 'stage',
          op: 'eq',
          target: 'row',
          value: 'At Risk',
        },
        {
          color: 'green',
          field: 'stage',
          op: 'eq',
          target: 'row',
          value: 'Closed Won',
        },
      ],
      id: 'global-map',
      map: {
        clusterRadiusPx: 36,
        height: 300,
        labelField: 'account',
        placeField: 'hq',
        width: 760,
      },
      name: 'Global Map',
      sourceIds: ['deals', 'launches'],
      viewType: 'map',
    },
  ],
  title: 'Pipeline & Regional Ops (Linked View)',
};

export const EXECUTIVE_DASHBOARD_VIEW_SPEC: LinkedViewSpec = {
  activeTabId: 'exec-dashboard',
  id: 'exec-dashboard-view',
  tabs: [
    {
      dashboard: {
        widgets: [
          {
            agg: 'sum',
            colSpan: 4,
            id: 'kpi-arr',
            kind: 'kpi',
            sourceId: 'deals',
            title: 'Total Pipeline ARR',
            valueField: 'arr',
          },
          {
            agg: 'count',
            colSpan: 4,
            id: 'kpi-launches',
            kind: 'kpi',
            sourceId: 'launches',
            title: 'Active Regional Hubs',
          },
          {
            agg: 'sum',
            colSpan: 4,
            id: 'kpi-budget',
            kind: 'kpi',
            sourceId: 'launches',
            title: 'Launch Budget',
            valueField: 'arr',
          },
          {
            agg: 'sum',
            colSpan: 6,
            id: 'chart-stage',
            kind: 'bar_chart',
            sourceId: 'deals',
            title: 'ARR by Deal Stage',
            valueField: 'arr',
            xField: 'stage',
          },
          {
            colSpan: 6,
            id: 'map-widget',
            kind: 'map',
            map: {
              clusterRadiusPx: 20,
              height: 220,
              labelField: 'account',
              placeField: 'hq',
              width: 480,
            },
            sourceId: 'deals',
            title: 'Enterprise Deal Footprint',
          },
        ],
      },
      id: 'exec-dashboard',
      name: 'Executive Dashboard',
      sourceIds: ['deals', 'launches'],
      viewType: 'dashboard',
    },
  ],
  title: 'Synchronized Multi-Source Dashboard',
};
