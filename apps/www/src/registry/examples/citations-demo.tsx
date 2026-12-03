'use client';

import { BookOpenCheck, Check, Columns2 } from 'lucide-react';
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
import type { GroundingFinding } from '@/registry/components/editor/citations-engine';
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
import {
  SectorPresetPicker,
  useSectorPreset,
} from '@/registry/examples/sector-preset-picker';
import {
  CITATIONS_SECTOR_PRESETS,
  type CitationsSectorPreset,
} from '@/registry/examples/values/citations-presets';

function CitationsWorkbench({
  onPresetChange,
  preset,
}: {
  onPresetChange: (id: CitationsSectorPreset['id']) => void;
  preset: CitationsSectorPreset;
}) {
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
        preset.documents.map((d) => ({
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
    [preset.documents]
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
    initialValue: preset.value,
    plugins,
  });

  const handleSelectSource = React.useCallback(
    (finding: GroundingFinding) => {
      const doc = preset.documents.find(
        (d) => d.documentId === finding.targetRef
      );
      const blk = doc?.blocks.find((b) => b.id === finding.blockId);
      setActiveSource({
        blockText:
          blk?.text ??
          finding.pinnedQuote ??
          'Source document is outside the allowlisted corpus.',
        docTitle: doc?.title ?? finding.targetRef,
        finding,
      });
    },
    [preset.documents]
  );

  const { fixTarget } = preset;
  const canFixFinding = (finding: GroundingFinding) =>
    finding.targetRef === fixTarget.targetRef &&
    finding.blockId === fixTarget.blockId;

  const handleAlignFinding = (finding: GroundingFinding) => {
    if (!canFixFinding(finding)) return;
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
      tx.text.insert(fixTarget.replacementText, {
        at: {
          anchor: { offset: 0, path: textPath },
          focus: { offset: leafLen, path: textPath },
        },
      });
    });
  };

  return (
    <EditorRoot editor={editor}>
      <ReferenceWorkspaceProvider store={refWorkspaceStore}>
        <CitationWorkspaceProvider
          corpus={preset.corpus}
          defaultBibliography={preset.bibliography}
          onSelectSource={handleSelectSource}
        >
          <div className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto p-4">
            <Toolbar className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background/95 px-3 py-1.5">
              <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                <BookOpenCheck className="size-4 text-primary" />
                <SectorPresetPicker
                  options={CITATIONS_SECTOR_PRESETS}
                  value={preset.id}
                  onValueChange={onPresetChange}
                />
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
                    canFixFinding={canFixFinding}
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

export default function CitationsDemo() {
  const [presetId, setPresetId] = useSectorPreset(
    CITATIONS_SECTOR_PRESETS,
    'ma-diligence'
  );
  const preset =
    CITATIONS_SECTOR_PRESETS.find((item) => item.id === presetId) ??
    CITATIONS_SECTOR_PRESETS[0];

  return (
    <CitationsWorkbench
      key={preset.id}
      preset={preset}
      onPresetChange={setPresetId}
    />
  );
}
