import type { EditorDocumentValue } from 'platejs';

import {
  type BibliographyEntry,
  type GroundingCorpus,
  parseBibTeX,
} from '@/registry/components/editor/citations-engine';

export type CitationSourceDocument = Readonly<{
  blocks: ReadonlyArray<Readonly<{ id: string; text: string }>>;
  documentId: string;
  revision: string;
  title: string;
}>;

export type CitationsSectorPreset = Readonly<{
  bibliography: readonly BibliographyEntry[];
  corpus: GroundingCorpus;
  documents: readonly CitationSourceDocument[];
  /** The one drifted claim the verifier can align back to its source span. */
  fixTarget: Readonly<{
    blockId: string;
    replacementText: string;
    targetRef: string;
  }>;
  id: 'academic-paper' | 'ma-diligence';
  label: string;
  value: EditorDocumentValue;
}>;

function citationsPreset({
  bibtex,
  documents,
  ...preset
}: Omit<CitationsSectorPreset, 'bibliography' | 'corpus'> & {
  bibtex: string;
}): CitationsSectorPreset {
  const bibliography = parseBibTeX(bibtex).entries;

  return {
    ...preset,
    bibliography,
    corpus: {
      allowlistedBibKeys: new Set(bibliography.map((entry) => entry.id)),
      allowlistedDocIds: new Set(documents.map((doc) => doc.documentId)),
      bibliography,
      documents: new Map(documents.map((doc) => [doc.documentId, doc])),
    },
    documents,
  };
}

const MERIDIAN_BIBTEX = `
@article{damodaran2025,
  author = {Damodaran, Aswath},
  title = {Enterprise SaaS Valuation Multiples and Retention Economics},
  journal = {Journal of Applied Corporate Finance},
  year = {2025},
  volume = {37},
  number = {1},
  pages = {44--61},
  doi = {10.1111/jacf.12604}
}
@article{reglab2024,
  author = {Magesh, Varun and Surani, Faiz and Dahl, Matthew and Ho, Daniel E.},
  title = {Hallucination-Free? Assessing the Reliability of Leading AI Legal Research Tools},
  journal = {Journal of Empirical Legal Studies},
  year = {2024},
  volume = {22},
  pages = {1--45}
}
@case{in_re_acme_2024,
  title = {In re Acme Cloud Holdings Stockholder Litigation},
  volume = {314},
  reporter = {A.3d},
  pages = {205},
  court = {Del. Ch.},
  year = {2024}
}
`;

const MERIDIAN_DATAROOM: readonly CitationSourceDocument[] = [
  {
    blocks: [
      {
        id: 'blk-arr',
        text: 'Enterprise ARR grew 24% YoY to $48.2M in Q3 2025 across 312 enterprise customers.',
      },
      {
        id: 'blk-nrr',
        text: 'Trailing twelve-month Net Revenue Retention stood at 114% after mid-market contract consolidation.',
      },
      {
        id: 'blk-churn',
        text: 'Annualized gross logo churn across enterprise cohorts was 12% in Q3 2025.',
      },
    ],
    documentId: 'dataroom-s1-2025',
    revision: 'rev-2025-q3-v2',
    title: 'Project Meridian — Audited Q3 2025 S-1 Draft',
  },
  {
    blocks: [
      {
        id: 'blk-escrow',
        text: 'Indemnity escrow is capped at 10% of aggregate consideration ($42.0M) for 18 months post-closing.',
      },
    ],
    documentId: 'dataroom-spa-2025',
    revision: 'rev-spa-v4',
    title: 'Project Meridian — Stock Purchase Agreement §8.2',
  },
];

const MERIDIAN_MEMO: EditorDocumentValue = {
  children: [
    {
      children: [
        { text: 'Project Meridian — Investment Committee Diligence Memo' },
      ],
      citationTarget: {
        caption: 'Executive Investment Summary',
        label: 'sec-summary',
      },
      id: 'memo-h1',
      level: 1,
      type: 'heading',
    },
    {
      children: [
        {
          text: 'Meridian enters Q4 with accelerating enterprise momentum, summarized in ',
        },
        {
          children: [{ text: '' }],
          keys: ['tbl-diligence'],
          type: 'citation',
        },
        {
          text: ' and valued using the retention-adjusted multiple in ',
        },
        {
          children: [{ text: '' }],
          keys: ['eq-ev-ebitda'],
          type: 'citation',
        },
        { text: '.' },
        {
          children: [{ text: '' }],
          ref: '1',
          type: 'footnoteReference',
        },
        {
          text: ' Benchmark multiples follow ',
        },
        {
          children: [{ text: '' }],
          form: 'narrative',
          keys: ['damodaran2025'],
          locator: 'p. 48',
          type: 'citation',
        },
        {
          text: ', while fiduciary disclosure standards follow ',
        },
        {
          children: [{ text: '' }],
          form: 'parenthetical',
          keys: ['in_re_acme_2024', 'reglab2024'],
          type: 'citation',
        },
        { text: '.' },
      ],
      id: 'memo-intro',
      type: 'paragraph',
    },
    {
      children: [{ text: '' }],
      citationTarget: {
        caption: 'Retention-Adjusted Enterprise Value Multiple',
        label: 'eq-ev-ebitda',
      },
      id: 'memo-eq',
      latex:
        '\\text{EV} = \\text{ARR} \\times \\left(6.5 + 12 \\times (\\text{NRR} - 1)\\right)',
      type: 'equation',
    },
    {
      children: [{ text: 'Span-Cited Diligence Matrix' }],
      citationTarget: {
        caption: 'Dataroom Financial & Legal Verification',
        label: 'sec-diligence',
      },
      id: 'memo-h2-matrix',
      level: 2,
      type: 'heading',
    },
    {
      children: [
        {
          text: 'Every quantitative claim below is pinned to an allowlisted dataroom clause.',
        },
        {
          children: [{ text: '' }],
          ref: '2',
          type: 'footnoteReference',
        },
        {
          text: ' Type ',
        },
        { bold: true, text: '[@' },
        {
          text: ' anywhere to insert a cross-reference or BibTeX citation.',
        },
      ],
      id: 'memo-matrix-lead',
      type: 'paragraph',
    },
    {
      children: [
        {
          children: [
            {
              children: [{ children: [{ text: 'Metric' }], type: 'paragraph' }],
              header: true,
              type: 'tableCell',
            },
            {
              children: [
                {
                  children: [{ text: 'Extracted Claim & Source Pin' }],
                  type: 'paragraph',
                },
              ],
              header: true,
              type: 'tableCell',
            },
          ],
          type: 'tableRow',
        },
        {
          children: [
            {
              children: [
                {
                  children: [{ bold: true, text: 'Q3 Enterprise ARR' }],
                  type: 'paragraph',
                },
              ],
              type: 'tableCell',
            },
            {
              children: [
                {
                  children: [
                    { text: 'Enterprise ARR grew 24% YoY to $48.2M ' },
                    {
                      blockId: 'blk-arr',
                      children: [{ text: '' }],
                      label: 'S-1 Draft §2.1',
                      quote:
                        'Enterprise ARR grew 24% YoY to $48.2M in Q3 2025 across 312 enterprise customers.',
                      ref: 'dataroom-s1-2025',
                      revision: 'rev-2025-q3-v2',
                      type: 'reference',
                    },
                  ],
                  id: 'cell-arr',
                  type: 'paragraph',
                },
              ],
              type: 'tableCell',
            },
          ],
          type: 'tableRow',
        },
        {
          children: [
            {
              children: [
                {
                  children: [{ bold: true, text: 'Indemnity Escrow' }],
                  type: 'paragraph',
                },
              ],
              type: 'tableCell',
            },
            {
              children: [
                {
                  children: [
                    { text: 'Escrow capped at 10% ($42.0M) ' },
                    {
                      blockId: 'blk-escrow',
                      children: [{ text: '' }],
                      label: 'SPA §8.2',
                      quote:
                        'Indemnity escrow is capped at 10% of aggregate consideration ($42.0M) for 18 months post-closing.',
                      ref: 'dataroom-spa-2025',
                      revision: 'rev-spa-v4',
                      type: 'reference',
                    },
                  ],
                  id: 'cell-escrow',
                  type: 'paragraph',
                },
              ],
              type: 'tableCell',
            },
          ],
          type: 'tableRow',
        },
        {
          children: [
            {
              children: [
                {
                  children: [{ bold: true, text: 'Enterprise Logo Churn' }],
                  type: 'paragraph',
                },
              ],
              type: 'tableCell',
            },
            {
              children: [
                {
                  children: [
                    { text: 'Annualized logo churn reached 42% in Q3 2025 ' },
                    {
                      blockId: 'blk-churn',
                      children: [{ text: '' }],
                      label: 'S-1 Draft §2.4',
                      quote:
                        'Annualized gross logo churn across enterprise cohorts was 12% in Q3 2025.',
                      ref: 'dataroom-s1-2025',
                      revision: 'rev-2025-q3-v2',
                      type: 'reference',
                    },
                  ],
                  id: 'cell-churn',
                  type: 'paragraph',
                },
              ],
              type: 'tableCell',
            },
          ],
          type: 'tableRow',
        },
      ],
      citationTarget: {
        caption: 'Q3 2025 Dataroom Diligence Matrix',
        label: 'tbl-diligence',
      },
      id: 'memo-tbl-diligence',
      type: 'table',
    },
    {
      children: [
        {
          children: [
            {
              text: 'All Q3 figures reflect audited GAAP revenue schedules uploaded to the Meridian dataroom on 2025-10-15.',
            },
          ],
          type: 'paragraph',
        },
      ],
      ref: '1',
      type: 'footnoteDefinition',
    },
    {
      children: [
        {
          children: [
            {
              text: 'Notice row 3: the draft claims 42% churn while the cited S-1 clause states 12%. The corpus verifier flags the quantitative inversion immediately.',
            },
          ],
          type: 'paragraph',
        },
      ],
      ref: '2',
      type: 'footnoteDefinition',
    },
  ],
};

const SPARSE_ATTENTION_BIBTEX = `
@inproceedings{vaswani2017,
  author = {Vaswani, Ashish and Shazeer, Noam and Parmar, Niki and Uszkoreit, Jakob and Jones, Llion and Gomez, Aidan N. and Kaiser, Lukasz and Polosukhin, Illia},
  title = {Attention Is All You Need},
  booktitle = {Advances in Neural Information Processing Systems},
  year = {2017},
  volume = {30},
  pages = {5998--6008}
}
@inproceedings{dao2022,
  author = {Dao, Tri and Fu, Daniel Y. and Ermon, Stefano and Rudra, Atri and Ré, Christopher},
  title = {FlashAttention: Fast and Memory-Efficient Exact Attention with IO-Awareness},
  booktitle = {Advances in Neural Information Processing Systems},
  year = {2022},
  volume = {35},
  pages = {16344--16359}
}
@article{beltagy2020,
  author = {Beltagy, Iz and Peters, Matthew E. and Cohan, Arman},
  title = {Longformer: The Long-Document Transformer},
  journal = {arXiv preprint arXiv:2004.05150},
  year = {2020}
}
`;

const LAB_LOGS: readonly CitationSourceDocument[] = [
  {
    blocks: [
      {
        id: 'blk-latency',
        text: 'Block-sparse attention reduced p50 decode latency by 48.2% at 128k tokens versus the dense baseline.',
      },
      {
        id: 'blk-quality',
        text: 'Summary ROUGE-L stayed within 0.3 points of the dense baseline (41.7 vs 42.0).',
      },
    ],
    documentId: 'lab-eval-2025',
    revision: 'run-14',
    title: 'Lab Evaluation Log: Long-Context Benchmark, Run 14',
  },
  {
    blocks: [
      {
        id: 'blk-memory',
        text: 'Peak activation memory fell from 61 GB to 23 GB at 128k tokens with a 512-token local window.',
      },
    ],
    documentId: 'ablation-log-2025',
    revision: 'sweep-3',
    title: 'Ablation Log: Window Size Sweep',
  },
];

const cite = (keys: readonly string[], extra?: object) => ({
  children: [{ text: '' }],
  keys,
  type: 'citation',
  ...extra,
});

const pinnedRow = (
  metric: string,
  claim: string,
  pin: Readonly<{ blockId: string; label: string; ref: string }>
) => {
  const doc = LAB_LOGS.find((item) => item.documentId === pin.ref);

  return {
    children: [
      {
        children: [
          { children: [{ bold: true, text: metric }], type: 'paragraph' },
        ],
        type: 'tableCell',
      },
      {
        children: [
          {
            children: [
              { text: claim },
              {
                ...pin,
                children: [{ text: '' }],
                quote: doc?.blocks.find((block) => block.id === pin.blockId)
                  ?.text,
                revision: doc?.revision,
                type: 'reference',
              },
            ],
            type: 'paragraph',
          },
        ],
        type: 'tableCell',
      },
    ],
    type: 'tableRow',
  };
};

const SPARSE_ATTENTION_PAPER: EditorDocumentValue = {
  children: [
    {
      children: [
        { text: 'Sparse Attention Scaling in Long-Context Document Synthesis' },
      ],
      citationTarget: { caption: 'Abstract', label: 'sec-abstract' },
      id: 'paper-h1',
      level: 1,
      type: 'heading',
    },
    {
      children: [
        { text: 'Dense self-attention scales quadratically with length ' },
        cite(['vaswani2017'], { form: 'narrative', locator: 'sec. 3.2' }),
        {
          text: ', so 128k-token synthesis is memory-bound. We pair IO-aware kernels ',
        },
        cite(['dao2022', 'beltagy2020'], { form: 'parenthetical' }),
        { text: ' with a block-sparse pattern that meets the bound in ' },
        cite(['eq-complexity']),
        { text: ' and the results in ' },
        cite(['tbl-experiments']),
        { text: '.' },
        { children: [{ text: '' }], ref: '1', type: 'footnoteReference' },
      ],
      id: 'paper-intro',
      type: 'paragraph',
    },
    {
      children: [{ text: '' }],
      citationTarget: {
        caption: 'Block-Sparse Attention Complexity',
        label: 'eq-complexity',
      },
      id: 'paper-eq',
      latex: 'T_{\\text{attn}}(n) = O(n \\sqrt{n})',
      type: 'equation',
    },
    {
      children: [{ text: 'Span-Cited Experiment Verification' }],
      citationTarget: {
        caption: 'Lab Log Verification',
        label: 'sec-experiments',
      },
      id: 'paper-h2',
      level: 2,
      type: 'heading',
    },
    {
      children: [
        {
          text: 'Every reported result below is pinned to an allowlisted lab log.',
        },
        { children: [{ text: '' }], ref: '2', type: 'footnoteReference' },
        { text: ' Type ' },
        { bold: true, text: '[@' },
        { text: ' anywhere to insert a cross-reference or BibTeX citation.' },
      ],
      id: 'paper-table-lead',
      type: 'paragraph',
    },
    {
      children: [
        {
          children: ['Result', 'Reported Claim & Source Pin'].map((label) => ({
            children: [{ children: [{ text: label }], type: 'paragraph' }],
            header: true,
            type: 'tableCell',
          })),
          type: 'tableRow',
        },
        pinnedRow(
          'Decode Latency',
          'Block-sparse attention cut p50 decode latency by 84.2% at 128k tokens ',
          { blockId: 'blk-latency', label: 'Eval Run 14', ref: 'lab-eval-2025' }
        ),
        pinnedRow(
          'Summary Quality',
          'ROUGE-L within 0.3 points of dense attention (41.7 vs 42.0) ',
          { blockId: 'blk-quality', label: 'Eval Run 14', ref: 'lab-eval-2025' }
        ),
        pinnedRow(
          'Peak Memory',
          'Activation memory fell from 61 GB to 23 GB ',
          {
            blockId: 'blk-memory',
            label: 'Ablation Sweep 3',
            ref: 'ablation-log-2025',
          }
        ),
      ],
      citationTarget: {
        caption: 'Long-Context Experiment Results',
        label: 'tbl-experiments',
      },
      id: 'paper-tbl',
      type: 'table',
    },
    {
      children: [
        {
          children: [
            {
              text: 'All runs use one 7B decoder checkpoint on 8×H100 GPUs; figures are medians over five seeds.',
            },
          ],
          type: 'paragraph',
        },
      ],
      ref: '1',
      type: 'footnoteDefinition',
    },
    {
      children: [
        {
          children: [
            {
              text: 'Notice row 1: the draft claims an 84.2% latency reduction while the cited lab log records 48.2%. The corpus verifier flags the inversion immediately.',
            },
          ],
          type: 'paragraph',
        },
      ],
      ref: '2',
      type: 'footnoteDefinition',
    },
  ],
};

export const CITATIONS_SECTOR_PRESETS: readonly CitationsSectorPreset[] = [
  citationsPreset({
    bibtex: MERIDIAN_BIBTEX,
    documents: MERIDIAN_DATAROOM,
    fixTarget: {
      blockId: 'blk-churn',
      replacementText: 'Annualized logo churn was 12% in Q3 2025 ',
      targetRef: 'dataroom-s1-2025',
    },
    id: 'ma-diligence',
    label: 'M&A Diligence',
    value: MERIDIAN_MEMO,
  }),
  citationsPreset({
    bibtex: SPARSE_ATTENTION_BIBTEX,
    documents: LAB_LOGS,
    fixTarget: {
      blockId: 'blk-latency',
      replacementText:
        'Block-sparse attention cut p50 decode latency by 48.2% at 128k tokens ',
      targetRef: 'lab-eval-2025',
    },
    id: 'academic-paper',
    label: 'Academic Paper',
    value: SPARSE_ATTENTION_PAPER,
  }),
];
