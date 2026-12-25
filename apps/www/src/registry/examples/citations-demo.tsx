'use client';

import { cn } from 'cn';
import { BookOpenCheck, Columns2, ShieldCheck } from 'lucide-react';
import { BaseBoldPlugin, BaseItalicPlugin, BaseLinkPlugin } from 'platejs';
import type { GroundingFinding } from 'platejs/citations';
import { EquationPlugin } from 'platejs/math';
import { EditorRoot, useCreateEditor, nodeView } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import {
  BibliographyPanel,
  CitationKit,
  CitationWorkspaceProvider,
  DiligenceGroundingAlert,
  DiligenceGroundingPanel,
  TufteSidenoteLayout,
} from '@/registry/components/editor/citation';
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

import { SectorPresetPicker, useSectorPreset } from './sector-preset-picker';
import {
  CITATIONS_SECTOR_PRESETS,
  type CitationsSectorPreset,
} from './values/citations-presets';

function ToolbarToggle({
  children,
  className,
  onPressedChange,
  pressed,
}: {
  children: React.ReactNode;
  className?: string;
  onPressedChange: (pressed: boolean) => void;
  pressed: boolean;
}) {
  return (
    <Button
      aria-pressed={pressed}
      className={cn(
        'h-7 w-26 text-xs',
        pressed
          ? 'bg-secondary text-foreground hover:bg-secondary/80'
          : 'text-muted-foreground hover:bg-muted/60',
        className
      )}
      onClick={() => onPressedChange(!pressed)}
      size="sm"
      type="button"
      variant="ghost"
    >
      {children}
    </Button>
  );
}

function CitationsWorkbench({
  onPresetChange,
  preset,
}: {
  onPresetChange: (id: CitationsSectorPreset['id']) => void;
  preset: CitationsSectorPreset;
}) {
  const [sidenotesOpen, setSidenotesOpen] = React.useState(true);
  const [verifierOpen, setVerifierOpen] = React.useState(true);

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
      EquationPlugin,
      nodeView({
        component: EquationElement,
        hydrate: 'eager',
        type: EquationPlugin.key,
      }),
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

  const describeFinding = React.useCallback(
    (finding: GroundingFinding) => {
      const doc = preset.documents.find(
        (item) => item.documentId === finding.targetRef
      );
      const block = doc?.blocks.find((item) => item.id === finding.blockId);

      return doc && block
        ? { subtitle: `${doc.title} · ${block.section}`, title: block.metric }
        : { title: doc?.title ?? finding.targetRef };
    },
    [preset.documents]
  );

  return (
    <EditorRoot editor={editor}>
      <ReferenceWorkspaceProvider store={refWorkspaceStore}>
        <CitationWorkspaceProvider
          corpus={preset.corpus}
          defaultBibliography={preset.bibliography}
          describeFinding={describeFinding}
        >
          <div className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto p-4">
            <Toolbar className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background/95 px-3 py-1.5">
              <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                <BookOpenCheck className="size-4 text-muted-foreground" />
                <SectorPresetPicker
                  options={CITATIONS_SECTOR_PRESETS}
                  value={preset.id}
                  onValueChange={onPresetChange}
                />
              </div>
              <div className="flex items-center gap-1 max-lg:hidden">
                <ToolbarToggle
                  className={verifierOpen ? 'max-xl:hidden' : undefined}
                  onPressedChange={setSidenotesOpen}
                  pressed={sidenotesOpen}
                >
                  <Columns2 className="size-3.5" />
                  Sidenotes
                </ToolbarToggle>
                <ToolbarToggle
                  onPressedChange={setVerifierOpen}
                  pressed={verifierOpen}
                >
                  <ShieldCheck className="size-3.5" />
                  Verifier
                </ToolbarToggle>
              </div>
            </Toolbar>

            <div
              className={cn(
                'grid gap-4',
                verifierOpen && 'lg:grid-cols-[minmax(0,1fr)_304px]'
              )}
            >
              <div className="min-w-0 space-y-4">
                <DiligenceGroundingAlert
                  className={verifierOpen ? 'lg:hidden' : undefined}
                />
                <EditorFrame className="h-auto max-h-none rounded-lg border border-border bg-card">
                  <EditorContainer className="p-4 sm:p-5">
                    <TufteSidenoteLayout
                      breakpoint={verifierOpen ? 'xl' : 'lg'}
                      enabled={sidenotesOpen}
                    >
                      <Editor
                        className="[&_h1]:mt-0 [&_h1]:text-2xl [&_h1]:leading-tight sm:[&_h1]:text-[1.75rem] [&_h2]:mt-4 [&_h2]:text-xl [&_tr>*:first-child]:w-[34%]"
                        placeholder="Write a memo, type [@ for cross-refs/citations or [^ for sidenotes..."
                        variant="none"
                      />
                    </TufteSidenoteLayout>
                  </EditorContainer>
                </EditorFrame>

                <BibliographyPanel />
              </div>

              {verifierOpen && (
                <DiligenceGroundingPanel className="self-start max-lg:hidden lg:sticky lg:top-4" />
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
