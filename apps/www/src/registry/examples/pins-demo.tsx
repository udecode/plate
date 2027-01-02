'use client';

import { BookOpenIcon, PanelRightIcon, PencilIcon } from 'lucide-react';
import { resolveWindow } from 'platejs/dom';
import { EditorRoot, useCreateEditor, useEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  type DocumentPin,
  jumpToPin,
  loadStoredPins,
  parsePinParam,
  PinsDrawer,
  PinsPlugin,
  PinToolbarButton,
  pinQuoteFromText,
  replaceDocumentPins,
  saveStoredPins,
  useDocumentPins,
} from '@/registry/components/editor/pins';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { Toolbar } from '@/registry/components/editor/toolbar';

import {
  AGENT_REVIEW_CLAUSES,
  INITIAL_PINS_DEMO_VALUE,
  PINS_DEMO_STORAGE_KEY,
  SEEDED_DEMO_PINS,
} from './values/pins-value';

function PinsDemoShell({
  drawerOpen,
  onToggleDrawer,
  onToggleReadOnly,
  readOnly,
}: Readonly<{
  drawerOpen: boolean;
  onToggleDrawer: () => void;
  onToggleReadOnly: () => void;
  readOnly: boolean;
}>) {
  const editor = useEditor();
  const { pins } = useDocumentPins();
  const [agentRunCount, setAgentRunCount] = React.useState(0);

  // Hydrate client-saved pins post-mount (avoids SSR mismatch) and resolve `?pin=<id>`.
  React.useEffect(() => {
    const stored = loadStoredPins(PINS_DEMO_STORAGE_KEY, []);

    if (stored.length > 0) {
      replaceDocumentPins(editor, stored, { notifyOwner: false });
    }

    const ownerWindow = resolveWindow(editor);
    const targetId = ownerWindow
      ? parsePinParam(ownerWindow.location.search)
      : null;

    if (!targetId) return undefined;

    const frame = ownerWindow?.requestAnimationFrame(() => {
      jumpToPin(editor, targetId);
    });

    return () => {
      if (frame !== undefined) ownerWindow?.cancelAnimationFrame(frame);
    };
  }, [editor]);

  const handleRunAiReview = () => {
    let firstCreatedId: string | null = null;

    for (const clause of AGENT_REVIEW_CLAUSES) {
      const created = pinQuoteFromText(editor, {
        color: clause.color,
        exact: clause.exact,
        id: clause.id,
        label: clause.label,
        note: clause.note,
        prefix: clause.prefix,
        source: 'agent',
        suffix: clause.suffix,
      });

      if (created && !firstCreatedId) {
        firstCreatedId = created.id;
      }
    }

    setAgentRunCount((count) => count + 1);
    if (firstCreatedId) {
      jumpToPin(editor, firstCreatedId);
    } else if (AGENT_REVIEW_CLAUSES[0]) {
      jumpToPin(editor, AGENT_REVIEW_CLAUSES[0].id);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-background shadow-xs">
      <Toolbar
        className="flex items-center gap-1.5 border-b bg-muted/30 px-2.5 py-1.5"
        data-slot="pins-toolbar"
      >
        <Button
          aria-pressed={readOnly}
          className="h-7 shrink-0 gap-1.5 px-2 text-xs sm:px-2.5"
          data-slot="mode-toggle"
          size="sm"
          type="button"
          variant="secondary"
          onClick={onToggleReadOnly}
        >
          {readOnly ? (
            <>
              <BookOpenIcon className="size-3.5" />
              Reading
            </>
          ) : (
            <>
              <PencilIcon className="size-3.5" />
              Editing
            </>
          )}
        </Button>

        <div
          aria-hidden="true"
          className="mx-0.5 h-4 w-px shrink-0 bg-border"
        />

        <PinToolbarButton className="shrink-0" />

        <Button
          className="h-7 shrink-0 gap-1.5 px-2 text-xs sm:px-2.5"
          data-slot="run-ai-review"
          size="sm"
          type="button"
          variant="outline"
          onClick={handleRunAiReview}
        >
          <PlateAiIcon className="size-3.5 text-blue-600 dark:text-blue-400" />
          {agentRunCount > 0 ? (
            <>
              <span className="hidden sm:inline">Jump to AI citations</span>
              <span className="sm:hidden">AI citations</span>
            </>
          ) : (
            'Run AI review'
          )}
        </Button>

        <div className="ms-auto flex shrink-0 items-center gap-1">
          <Button
            aria-expanded={drawerOpen}
            aria-label={`Pins (${pins.length})`}
            className="h-7 shrink-0 gap-1.5 px-2 text-xs sm:px-2.5"
            data-slot="toggle-pins-drawer"
            size="sm"
            type="button"
            variant={drawerOpen ? 'secondary' : 'ghost'}
            onClick={onToggleDrawer}
          >
            <PanelRightIcon className="size-3.5" />
            <span className="hidden sm:inline">Pins ({pins.length})</span>
          </Button>
        </div>
      </Toolbar>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <EditorFrame className="min-h-0 flex-1 [&_h1]:mb-3 [&_h1]:text-xl [&_h1]:font-semibold [&_h2]:mt-5 [&_h2]:mb-1.5 [&_h2]:text-sm [&_h2]:font-semibold">
          <EditorContainer className="min-h-0 flex-1">
            <Editor
              aria-label="Agreement document with out-of-band pins"
              className="mx-auto max-w-2xl px-6 pt-5 pb-12 text-sm leading-relaxed"
              placeholder="Select any phrase to pin a quote without mutating the document..."
              variant="none"
            />
          </EditorContainer>
        </EditorFrame>

        {drawerOpen && (
          <PinsDrawer className="h-64 shrink-0 md:h-auto md:w-80" />
        )}
      </div>
    </div>
  );
}

export default function PinsDemo() {
  const [readOnly, setReadOnly] = React.useState(true);
  const [drawerOpen, setDrawerOpen] = React.useState(true);

  const handlePinsChange = React.useCallback(
    (nextPins: readonly DocumentPin[]) => {
      saveStoredPins(PINS_DEMO_STORAGE_KEY, nextPins);
    },
    []
  );

  const handleSelectPin = React.useCallback(() => {
    setDrawerOpen(true);
  }, []);

  const editor = useCreateEditor({
    initialValue: INITIAL_PINS_DEMO_VALUE,
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      PinsPlugin.configure({
        initialState: {
          initialPins: SEEDED_DEMO_PINS,
          onPinsChange: handlePinsChange,
          onSelectPin: handleSelectPin,
        },
      }),
    ],
  });

  return (
    <div
      className="mx-auto flex h-[min(760px,calc(100vh-3rem))] w-full max-w-5xl flex-col p-3 sm:p-4"
      data-slot="pins-demo"
    >
      <EditorRoot editor={editor} readOnly={readOnly}>
        <PinsDemoShell
          drawerOpen={drawerOpen}
          readOnly={readOnly}
          onToggleDrawer={() => setDrawerOpen((prev) => !prev)}
          onToggleReadOnly={() => setReadOnly((prev) => !prev)}
        />
      </EditorRoot>
    </div>
  );
}
