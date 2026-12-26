import type { EditorDocumentValue } from 'platejs';
import {
  type BibliographyEntry,
  type GroundingCorpus,
  parseBibTeX,
} from 'platejs/labs/citations';

export type CitationSourceDocument = Readonly<{
  blocks: ReadonlyArray<
    Readonly<{ id: string; metric: string; section: string; text: string }>
  >;
  documentId: string;
  revision: string;
  title: string;
}>;

export type CitationsSectorPreset = Readonly<{
  bibliography: readonly BibliographyEntry[];
  corpus: GroundingCorpus;
  documents: readonly CitationSourceDocument[];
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
@article{kaplan1995,
  author = {Kaplan, Steven N. and Ruback, Richard S.},
  title = {The Valuation of Cash Flow Forecasts: An Empirical Analysis},
  journal = {The Journal of Finance},
  year = {1995},
  volume = {50},
  number = {4},
  pages = {1059--1093},
  doi = {10.1111/j.1540-6261.1995.tb04050.x}
}
@article{magesh2025,
  author = {Magesh, Varun and Surani, Faiz and Dahl, Matthew and Suzgun, Mirac and Manning, Christopher D. and Ho, Daniel E.},
  title = {Hallucination-Free? Assessing the Reliability of Leading AI Legal Research Tools},
  journal = {Journal of Empirical Legal Studies},
  year = {2025},
  volume = {22},
  number = {2},
  pages = {216--242},
  doi = {10.1111/jels.12413}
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
        metric: 'Q3 Enterprise ARR',
        section: '§2.1',
        text: 'Enterprise ARR grew 24% YoY to $48.2M in Q3 2025 across 312 enterprise customers.',
      },
      {
        id: 'blk-nrr',
        metric: 'Net Revenue Retention',
        section: '§2.2',
        text: 'Trailing twelve-month Net Revenue Retention stood at 114% after mid-market contract consolidation.',
      },
      {
        id: 'blk-churn',
        metric: 'Enterprise Logo Churn',
        section: '§2.4',
        text: 'Annualized gross logo churn across enterprise cohorts was 12% in Q3 2025.',
      },
    ],
    documentId: 'dataroom-s1-2025',
    revision: 'rev-2025-q3-v2',
    title: 'Audited Q3 2025 S-1 Draft',
  },
  {
    blocks: [
      {
        id: 'blk-escrow',
        metric: 'Indemnity Escrow',
        section: '§8.2',
        text: 'Indemnity escrow is capped at 10% of aggregate consideration ($42.0M) for 18 months post-closing.',
      },
    ],
    documentId: 'dataroom-spa-2025',
    revision: 'rev-spa-v4',
    title: 'Stock Purchase Agreement',
  },
];

const headerRow = (labels: readonly string[]) => ({
  children: labels.map((label) => ({
    children: [{ children: [{ text: label }], type: 'paragraph' }],
    header: true,
    type: 'tableCell',
  })),
  type: 'tableRow',
});

const pinnedRow = (
  documents: readonly CitationSourceDocument[],
  claim: string,
  pin: Readonly<{ alias: string; blockId: string; ref: string }>
) => {
  const doc = documents.find((item) => item.documentId === pin.ref);
  const block = doc?.blocks.find((item) => item.id === pin.blockId);

  return {
    children: [
      {
        children: [
          {
            children: [{ bold: true, text: block?.metric ?? '' }],
            type: 'paragraph',
          },
        ],
        type: 'tableCell',
      },
      {
        children: [
          {
            children: [
              { text: `${claim} ` },
              {
                ...pin,
                children: [{ text: '' }],
                quote: block?.text,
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

const MERIDIAN_MEMO: EditorDocumentValue = {
  children: [
    {
      children: [{ text: 'Project Meridian: Investment Committee Memo' }],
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
          keys: ['kaplan1995'],
          locator: 'p. 1068',
          type: 'citation',
        },
        {
          text: ', while fiduciary disclosure standards follow ',
        },
        {
          children: [{ text: '' }],
          form: 'narrative',
          keys: ['in_re_acme_2024'],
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
      children: [{ text: 'Key Diligence Findings' }],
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
          text: 'Q3 figures are drawn from the audited S-1 draft and the purchase agreement, cross-checked under AI-assisted review controls ',
        },
        {
          children: [{ text: '' }],
          form: 'parenthetical',
          keys: ['magesh2025'],
          type: 'citation',
        },
        { text: '.' },
        {
          children: [{ text: '' }],
          ref: '2',
          type: 'footnoteReference',
        },
      ],
      id: 'memo-matrix-lead',
      type: 'paragraph',
    },
    {
      children: [
        headerRow(['Metric', 'Finding']),
        pinnedRow(MERIDIAN_DATAROOM, 'Logo churn reached 42% in Q3 2025', {
          alias: 'S-1 Draft §2.4',
          blockId: 'blk-churn',
          ref: 'dataroom-s1-2025',
        }),
        pinnedRow(MERIDIAN_DATAROOM, 'ARR grew 24% YoY to $48.2M', {
          alias: 'S-1 Draft §2.1',
          blockId: 'blk-arr',
          ref: 'dataroom-s1-2025',
        }),
        pinnedRow(MERIDIAN_DATAROOM, 'Escrow capped at 10% ($42.0M)', {
          alias: 'SPA §8.2',
          blockId: 'blk-escrow',
          ref: 'dataroom-spa-2025',
        }),
      ],
      citationTarget: {
        caption: 'Q3 2025 Key Diligence Findings',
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
              text: 'Enterprise cohorts exclude pilot agreements under $25k ACV; churn is measured on an annualized gross logo basis per S-1 §2.4.',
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
        metric: 'Decode Latency',
        section: 'Run 14',
        text: 'Block-sparse attention reduced p50 decode latency by 48.2% at 128k tokens versus the dense baseline.',
      },
      {
        id: 'blk-quality',
        metric: 'Summary Quality',
        section: 'Run 14',
        text: 'Summary ROUGE-L stayed within 0.3 points of the dense baseline (41.7 vs 42.0).',
      },
    ],
    documentId: 'lab-eval-2025',
    revision: 'run-14',
    title: 'Long-Context Evaluation Log',
  },
  {
    blocks: [
      {
        id: 'blk-memory',
        metric: 'Peak Memory',
        section: 'Sweep 3',
        text: 'Peak activation memory fell from 61 GB to 23 GB at 128k tokens with a 512-token local window.',
      },
    ],
    documentId: 'ablation-log-2025',
    revision: 'sweep-3',
    title: 'Window Size Ablation Log',
  },
];

const cite = (keys: readonly string[], extra?: object) => ({
  children: [{ text: '' }],
  keys,
  type: 'citation',
  ...extra,
});

const SPARSE_ATTENTION_PAPER: EditorDocumentValue = {
  children: [
    {
      children: [{ text: 'Sparse Attention for Long-Context Synthesis' }],
      citationTarget: { caption: 'Abstract', label: 'sec-abstract' },
      id: 'paper-h1',
      level: 1,
      type: 'heading',
    },
    {
      children: [
        { text: 'Dense self-attention scales quadratically with length ' },
        cite(['vaswani2017'], { form: 'parenthetical', locator: 'sec. 4' }),
        {
          text: ', so 128k synthesis is memory-bound. We pair sparse windows and IO-aware kernels ',
        },
        cite(['beltagy2020', 'dao2022'], { form: 'parenthetical' }),
        { text: ' with the block-sparse bound in ' },
        cite(['eq-complexity']),
        { text: ' and report results in ' },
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
      children: [{ text: 'Results' }],
      citationTarget: {
        caption: 'Long-Context Benchmark Results',
        label: 'sec-experiments',
      },
      id: 'paper-h2',
      level: 2,
      type: 'heading',
    },
    {
      children: [
        {
          text: 'All measurements come from the 128k-token benchmark suite and window-size ablation.',
        },
        { children: [{ text: '' }], ref: '2', type: 'footnoteReference' },
      ],
      id: 'paper-table-lead',
      type: 'paragraph',
    },
    {
      children: [
        headerRow(['Metric', 'Result']),
        pinnedRow(LAB_LOGS, 'Latency fell 84.2% at 128k tokens', {
          alias: 'Eval Run 14',
          blockId: 'blk-latency',
          ref: 'lab-eval-2025',
        }),
        pinnedRow(LAB_LOGS, 'ROUGE-L held at 41.7 vs 42.0 dense', {
          alias: 'Eval Run 14',
          blockId: 'blk-quality',
          ref: 'lab-eval-2025',
        }),
        pinnedRow(LAB_LOGS, 'Memory fell from 61 GB to 23 GB', {
          alias: 'Ablation Sweep 3',
          blockId: 'blk-memory',
          ref: 'ablation-log-2025',
        }),
      ],
      citationTarget: {
        caption: 'Long-Context Benchmark Results',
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
              text: 'Decode latency and activation memory reflect single-stream batch-1 inference at 128k context with FP8 KV cache.',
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
    id: 'ma-diligence',
    label: 'M&A Diligence',
    value: MERIDIAN_MEMO,
  }),
  citationsPreset({
    bibtex: SPARSE_ATTENTION_BIBTEX,
    documents: LAB_LOGS,
    id: 'academic-paper',
    label: 'Academic Paper',
    value: SPARSE_ATTENTION_PAPER,
  }),
];
