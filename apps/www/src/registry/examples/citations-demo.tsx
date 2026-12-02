'use client';

import { BookOpenCheck, Check, Columns2 } from 'lucide-react';
import type { EditorDocumentValue } from 'platejs';
import { BaseBoldPlugin, BaseItalicPlugin, BaseLinkPlugin } from 'platejs';
import { EquationPlugin } from 'platejs/math/react';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import {
  BibliographyPanel,
  CitationKit,
  CitationWorkspaceProvider,
  DiligenceGroundingPanel,
  TufteSidenoteLayout,
} from '@/registry/components/editor/citation';
import {
  type BibliographyEntry,
  type GroundingCorpus,
  type GroundingFinding,
  parseBibTeX,
} from '@/registry/components/editor/citations-engine';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FootnoteKit } from '@/registry/components/editor/footnote';
import { EquationElement } from '@/registry/components/editor/math';
import {
  ReferenceKit,
  ReferenceWorkspaceProvider,
  createReferenceWorkspaceStore,
} from '@/registry/components/editor/reference';
import { TableKit } from '@/registry/components/editor/table';
import { Toolbar } from '@/registry/components/editor/toolbar';

const INITIAL_BIBTEX = `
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

const INITIAL_BIBLIOGRAPHY: readonly BibliographyEntry[] =
  parseBibTeX(INITIAL_BIBTEX).entries;

const DATAROOM_DOCS = [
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
] as const;

const GROUNDING_CORPUS: GroundingCorpus = {
  allowlistedBibKeys: new Set(INITIAL_BIBLIOGRAPHY.map((e) => e.id)),
  allowlistedDocIds: new Set(DATAROOM_DOCS.map((d) => d.documentId)),
  bibliography: INITIAL_BIBLIOGRAPHY,
  documents: new Map(
    DATAROOM_DOCS.map((d) => [
      d.documentId,
      {
        blocks: d.blocks,
        documentId: d.documentId,
        revision: d.revision,
        title: d.title,
      },
    ])
  ),
};

const INITIAL_MEMO_VALUE: EditorDocumentValue = {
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

export default function CitationsDemo() {
  const [tufteEnabled, setTufteEnabled] = React.useState(true);
  const [drawerOpen, setDrawerOpen] = React.useState(true);
  const [activeSource, setActiveSource] = React.useState<{
    blockText: string;
    docTitle: string;
    finding: GroundingFinding;
  } | null>(null);

  const refWorkspaceStore = React.useMemo(
    () =>
      createReferenceWorkspaceStore(
        DATAROOM_DOCS.map((d) => ({
          document: {
            children: d.blocks.map((b) => ({
              children: [{ text: b.text }],
              id: b.id,
              type: 'paragraph',
            })),
          },
          id: d.documentId,
          revision: d.revision,
          title: d.title,
        }))
      ),
    []
  );

  const plugins = React.useMemo(
    () => [
      ...BasicBlocksKit,
      BaseBoldPlugin,
      BaseItalicPlugin,
      BaseLinkPlugin,
      EquationPlugin.configure({ component: EquationElement }),
      ...TableKit,
      ...FootnoteKit,
      ...ReferenceKit,
      ...CitationKit,
    ],
    []
  );

  const editor = useCreateEditor({
    initialValue: INITIAL_MEMO_VALUE,
    plugins,
  });

  const handleSelectSource = React.useCallback((finding: GroundingFinding) => {
    const doc = DATAROOM_DOCS.find((d) => d.documentId === finding.targetRef);
    const blk = doc?.blocks.find((b) => b.id === finding.blockId);
    setActiveSource({
      blockText:
        blk?.text ??
        finding.pinnedQuote ??
        'Source document is outside the allowlisted dataroom.',
      docTitle: doc?.title ?? finding.targetRef,
      finding,
    });
  }, []);

  const handleAlignFinding = React.useCallback(
    (finding: GroundingFinding) => {
      if (
        finding.targetRef !== 'dataroom-s1-2025' ||
        finding.blockId !== 'blk-churn'
      ) {
        return;
      }
      editor.update((tx) => {
        const blockPath = finding.path.slice(0, -1);
        const textPath = [...blockPath, 0];
        const leaf = editor.read.nodes.get(textPath)?.[0];
        const leafLen =
          leaf &&
          typeof leaf === 'object' &&
          'text' in leaf &&
          typeof leaf.text === 'string'
            ? leaf.text.length
            : 0;
        tx.text.insert('Annualized logo churn was 12% in Q3 2025 ', {
          at: {
            anchor: { offset: 0, path: textPath },
            focus: { offset: leafLen, path: textPath },
          },
        });
      });
    },
    [editor]
  );

  return (
    <EditorRoot editor={editor}>
      <ReferenceWorkspaceProvider store={refWorkspaceStore}>
        <CitationWorkspaceProvider
          corpus={GROUNDING_CORPUS}
          defaultBibliography={INITIAL_BIBLIOGRAPHY}
          onSelectSource={handleSelectSource}
        >
          <div className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto p-4">
            <Toolbar className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background/95 px-3 py-1.5">
              <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                <BookOpenCheck className="size-4 text-primary" />
                <span>Citations, Sidenotes & Corpus Grounding</span>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  className="h-7 px-2.5 text-xs"
                  onClick={() => setTufteEnabled((v) => !v)}
                  size="sm"
                  type="button"
                  variant={tufteEnabled ? 'default' : 'outline'}
                >
                  <Columns2 className="mr-1.5 size-3.5" />
                  {tufteEnabled ? 'Tufte sidenotes' : 'Bottom footnotes'}
                </Button>
                <Button
                  className="h-7 px-2.5 text-xs"
                  onClick={() => setDrawerOpen((v) => !v)}
                  size="sm"
                  type="button"
                  variant={drawerOpen ? 'secondary' : 'outline'}
                >
                  <Check className="mr-1.5 size-3.5" />
                  {drawerOpen ? 'Hide verifier' : 'Corpus verifier'}
                </Button>
              </div>
            </Toolbar>

            <div
              className={
                drawerOpen
                  ? 'grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]'
                  : 'grid gap-4'
              }
            >
              <div className="min-w-0 space-y-4">
                <EditorFrame className="rounded-lg border border-border bg-card">
                  <EditorContainer className="min-h-[420px] p-6">
                    <TufteSidenoteLayout enabled={tufteEnabled}>
                      <Editor
                        className="px-0 py-0"
                        placeholder="Write a memo, type [@ for cross-refs/citations or [^ for sidenotes..."
                        variant="none"
                      />
                    </TufteSidenoteLayout>
                  </EditorContainer>
                </EditorFrame>

                <BibliographyPanel />
              </div>

              {drawerOpen && (
                <div className="space-y-4">
                  <DiligenceGroundingPanel
                    canFixFinding={(finding) =>
                      finding.targetRef === 'dataroom-s1-2025' &&
                      finding.blockId === 'blk-churn'
                    }
                    onFixFinding={handleAlignFinding}
                  />
                  {activeSource && (
                    <section
                      className="rounded-lg border border-border bg-card p-4 text-xs"
                      data-slot="source-span-inspector"
                    >
                      <div className="font-semibold text-foreground">
                        {activeSource.docTitle}
                      </div>
                      <p className="mt-2 rounded bg-amber-500/10 p-2.5 leading-relaxed text-foreground">
                        “{activeSource.blockText}”
                      </p>
                    </section>
                  )}
                </div>
              )}
            </div>
          </div>
        </CitationWorkspaceProvider>
      </ReferenceWorkspaceProvider>
    </EditorRoot>
  );
}
