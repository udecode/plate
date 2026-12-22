import type { Descendant } from 'platejs';

const text = (value: string, marks: Record<string, boolean> = {}) => ({
  ...marks,
  text: value,
});
const p = (...children: Descendant[]) => ({ children, type: 'paragraph' });
const h = (value: string, props: object = {}) => ({
  children: [text(value)],
  level: 2,
  type: 'heading',
  ...props,
});
const ref = (targetId: string) => ({
  children: [text('')],
  targetId,
  type: 'crossRef',
});
const field = (instruction: 'NUMPAGES' | 'PAGE', value: string) => ({
  children: [text('')],
  fieldId: `f_${instruction.toLowerCase()}`,
  kind: 'text',
  label: instruction,
  role: 'word',
  type: 'field',
  value,
  wordInstruction: instruction,
});
const caption = (captionKind: string, bookmark: string, value: string) => ({
  bookmark,
  captionKind,
  children: [text(value)],
  type: 'inlineCaption',
});
const table = (rows: string[][], props: object = {}) => ({
  children: rows.map((cells, index) => ({
    children: cells.map((cell) => ({
      children: [p(text(cell))],
      header: index === 0,
      type: 'tableCell',
    })),
    type: 'tableRow',
  })),
  type: 'table',
  ...props,
});
const clause = (lead: string, body: string) =>
  p(text(`${lead} `, { bold: true }), text(body));
const fnRef = (refId: string) => ({
  children: [text('')],
  ref: refId,
  type: 'footnoteReference',
});
const fnDef = (refId: string, body: string) => ({
  children: [p(text(body))],
  ref: refId,
  type: 'footnoteDefinition',
});

export const pageChromeValue = {
  children: [
    h('Cloud Infrastructure Master Services Agreement', { level: 1 }),
    p(text('Acme Infrastructure × Northwind Logistics · Rev. 4')),
    { captionKind: 'all', children: [text('')], type: 'tableOfCaptions' },
    h('1. Platform architecture', { bookmark: 'sec_arch', keepWithNext: true }),
    p(
      text(
        'Acme runs Northwind from a primary region with a warm standby. Traffic fails over as in '
      ),
      ref('fig_failover'),
      text(', and every outage is credited under '),
      ref('tbl_sla'),
      text('.')
    ),
    {
      alt: 'Multi-region failover topology: eu-central-1 primary to eu-west-1 warm standby with 10 second health checks and DNS failover under 60 seconds',
      children: [text('')],
      keepWithNext: true,
      naturalHeight: 120,
      naturalWidth: 640,
      textAlign: 'center',
      type: 'image',
      url: '/images/pagination-failover-topology.svg',
      width: '100%',
    },
    caption('figure', 'fig_failover', 'Multi-region failover topology'),
    p(
      text('1.1 Data residency. ', { bold: true }),
      text(
        'Customer data stays inside the European Economic Area. Backups are encrypted with customer-managed keys'
      ),
      fnRef('1'),
      text(' and retained for 35 days.')
    ),
    clause(
      '1.2 Change windows.',
      'Planned maintenance runs Sundays 02:00 to 05:00 CET with 7 days of written notice. Emergency patches follow the incident process in Section 2.'
    ),
    h('2. Service levels and credits', {
      bookmark: 'sec_sla',
      keepWithNext: true,
    }),
    table(
      [
        ['Monthly availability', 'Service credit', 'P1 response'],
        ['99.95% or higher', 'None', '15 minutes'],
        ['99.90% to 99.95%', '10% of monthly fee', '15 minutes'],
        ['99.50% to 99.90%', '25% of monthly fee', '30 minutes'],
        ['Below 99.50%', '50% of monthly fee + exit right', '30 minutes'],
      ],
      { stickyHeader: true }
    ),
    caption('table', 'tbl_sla', 'SLA service-level credits'),
    clause(
      '2.1 Exclusions.',
      'Credits do not apply to outages caused by Customer configuration, force majeure, or scheduled maintenance announced under Section 1.2.'
    ),
    clause(
      '2.2 Claims.',
      'Customer files credit claims within 30 days. Acme answers within 10 business days with the measured availability and the credit applied.'
    ),
    {
      breakType: 'nextPage',
      children: [text('')],
      lineNumbers: { enabled: true, restart: 'newPage', start: 1, step: 1 },
      orientation: 'landscape',
      type: 'sectionBreak',
    },
    h('Appendix A. Regional capacity schedule', { bookmark: 'app_capacity' }),
    table([
      ['Region', 'vCPU', 'Memory (GiB)', 'Storage (TiB)', 'Committed until'],
      ['eu-central-1', '1,536', '6,144', '420', 'Dec 31, 2028'],
      ['eu-west-1', '768', '3,072', '420', 'Dec 31, 2028'],
    ]),
    p(
      text('A.1 Burst capacity. ', { bold: true }),
      text(
        'Acme reserves 20% burst headroom per region. Bursts beyond 20% for more than 72 hours convert to committed capacity'
      ),
      fnRef('2'),
      text('.')
    ),
    fnDef(
      '1',
      'Customer-managed keys are rotated every 90 days under ISO 27001 Annex A.10.'
    ),
    fnDef(
      '2',
      'Committed burst conversion is billed at the Tier-1 regional vCPU schedule.'
    ),
  ],
  roots: {
    'footer:default': [
      p(
        text('MSA-2026-114 · Page '),
        field('PAGE', '1'),
        text(' of '),
        field('NUMPAGES', '3')
      ),
    ],
    'header:default': [
      p(text('CONFIDENTIAL — ACME INFRASTRUCTURE', { bold: true })),
    ],
  },
};
