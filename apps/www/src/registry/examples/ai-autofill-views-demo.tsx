'use client';

import { RotateCcwIcon } from 'lucide-react';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import type { DataSourceDefinition } from '@/registry/components/editor/autofill-views-engine';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  DataSourcesProvider,
  LinkedViewKit,
  LinkedViewPlugin,
} from '@/registry/components/editor/records-autofill-views';
import { createLinkedViewNode } from '@/registry/components/editor/records-autofill-views-plugin';
import {
  EXECUTIVE_DASHBOARD_VIEW_SPEC,
  INITIAL_AUTOFILL_SOURCES,
  PRIMARY_LINKED_VIEW_SPEC,
} from '@/registry/examples/values/ai-autofill-views-presets';

const INITIAL_VALUE = [
  {
    children: [{ text: 'Q4 Revenue & Launch Operations' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Both linked views below read the same workspace data sources. Run AI Autofill, edit any note cell to trigger staleness, add a monotonic auto-ID row, or switch to the Multi-Source Feed and Global Map.',
      },
    ],
    type: 'paragraph',
  },
  createLinkedViewNode(PRIMARY_LINKED_VIEW_SPEC),
  createLinkedViewNode(EXECUTIVE_DASHBOARD_VIEW_SPEC),
];

export default function AiAutofillViewsDemo() {
  const [sources, setSources] = React.useState<readonly DataSourceDefinition[]>(
    INITIAL_AUTOFILL_SOURCES
  );

  const editor = useCreateEditor({
    initialValue: INITIAL_VALUE,
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...LinkedViewKit],
  });

  React.useEffect(() => {
    editor.plugin(LinkedViewPlugin).store.set({ sources });
  }, [editor, sources]);

  return (
    <div className="@container w-full" data-slot="ai-autofill-views-demo">
      <div className="mx-auto w-full max-w-6xl p-4">
        <div className="overflow-hidden rounded-lg border border-border bg-background">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-3 py-1.5 text-xs">
            <span className="font-medium text-foreground">
              {sources.length} workspace sources ·{' '}
              {sources.reduce((sum, s) => sum + s.rows.length, 0)} linked
              records
            </span>
            <Button
              className="h-7 gap-1.5 px-2.5 text-xs"
              size="sm"
              type="button"
              variant="ghost"
              onClick={() => setSources(INITIAL_AUTOFILL_SOURCES)}
            >
              <RotateCcwIcon className="size-3.5" />
              Reset workspace
            </Button>
          </div>

          <DataSourcesProvider sources={sources} onSourcesChange={setSources}>
            <EditorRoot editor={editor}>
              <EditorFrame>
                <EditorContainer variant="default">
                  <Editor
                    className="px-8 pt-4 pb-8"
                    placeholder="Write notes alongside live multi-source linked views..."
                    variant="none"
                  />
                </EditorContainer>
              </EditorFrame>
            </EditorRoot>
          </DataSourcesProvider>
        </div>
      </div>
    </div>
  );
}
