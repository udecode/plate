'use client';

import type { EditorDocumentValue, InitialValue, Value } from 'platejs';
import {
  EditorContent,
  EditorRoot,
  overlays,
  useCreateEditor,
  useEditor,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { AlignKit } from '@/registry/components/editor/align';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { MergeView } from '@/registry/components/editor/merge-view';

const demoPlugins = [...BasicMarksKit, ...AlignKit];

const baseDocumentValue: Value = [
  {
    children: [{ text: 'Release checklist for the editor merge update.' }],
    id: 'p-title',
    type: 'paragraph',
  },
  {
    children: [
      { text: 'Shipping status: review pending with the product team.' },
    ],
    id: 'p-status',
    type: 'paragraph',
  },
  {
    children: [
      { text: 'Performance notes: baseline latency stays under budget.' },
    ],
    id: 'p-perf',
    type: 'paragraph',
  },
];

// Live document starts with local human edits to paragraph 1 and paragraph 2
// after the base snapshot was captured.
const initialLiveValue: Value = [
  {
    children: [{ text: 'Release checklist for the Q4 editor merge update.' }],
    id: 'p-title',
    type: 'paragraph',
  },
  {
    children: [
      { text: 'Shipping status: approved by design for staged rollout.' },
    ],
    id: 'p-status',
    type: 'paragraph',
  },
  {
    children: [
      { text: 'Performance notes: baseline latency stays under budget.' },
    ],
    id: 'p-perf',
    type: 'paragraph',
  },
];

// ID-less AI draft (like LLM or Markdown output) edits paragraph 2 (conflicting
// with the live edit) and paragraph 3 (cleanly auto-merged with paragraph 1).
const initialIncomingDraft: InitialValue = [
  {
    children: [{ text: 'Release checklist for the editor merge update.' }],
    type: 'paragraph',
  },
  {
    children: [
      { text: 'Shipping status: ready for beta rollout this Friday.' },
    ],
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'Performance notes: baseline latency stays under 16ms across large docs.',
      },
    ],
    type: 'paragraph',
  },
];

const buildFreshAiDraft = (base: EditorDocumentValue): InitialValue => {
  const blocks = base.children.map((block, index) => {
    const rawChildren = Array.isArray(block.children) ? block.children : [];
    const plainText = rawChildren
      .map((child) =>
        child && typeof child === 'object' && 'text' in child
          ? String(child.text)
          : ''
      )
      .join('');

    if (index === 1) {
      return {
        children: [
          {
            text: `${plainText} (AI review: verified release notes.)`,
          },
        ],
        type: typeof block.type === 'string' ? block.type : 'paragraph',
      };
    }

    if (index === 2) {
      return {
        children: [
          {
            text: 'Performance notes: verified under 16ms across 200-block documents.',
          },
        ],
        type: typeof block.type === 'string' ? block.type : 'paragraph',
      };
    }

    return {
      children: [{ text: plainText }],
      type: typeof block.type === 'string' ? block.type : 'paragraph',
    };
  });

  return blocks;
};

type MergeWorkspaceProps = Readonly<{
  base: EditorDocumentValue;
  current: EditorDocumentValue;
  draftStatus: 'drafting' | 'ready';
  incoming: InitialValue | null;
  onApplied: () => void;
  onRefresh: () => void;
  onReset: () => void;
  onStartDraft: () => void;
}>;

function MergeWorkspace({
  base,
  current,
  draftStatus,
  incoming,
  onApplied,
  onRefresh,
  onReset,
  onStartDraft,
}: MergeWorkspaceProps) {
  const editor = useEditor();

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Edit the live document at any time. Resolve conflicts below and merge
          directly in one undoable step without suggestions.
        </p>
        <div className="flex items-center gap-2">
          <Button
            disabled={draftStatus === 'drafting'}
            onClick={onStartDraft}
            size="sm"
          >
            {draftStatus === 'drafting' ? 'AI drafting…' : 'Start AI draft'}
          </Button>
          <Button onClick={onReset} size="sm" variant="outline">
            Reset
          </Button>
        </div>
      </div>

      <EditorContent
        stages={[overlays()]}
        aria-label="Live document"
        className="min-h-28 rounded-md border p-3 text-sm outline-none"
      />

      <MergeView
        base={base}
        current={current}
        currentLabel="Live document"
        editor={editor}
        incoming={incoming}
        incomingLabel="AI draft"
        onApplied={(outcome) => {
          if (outcome.kind === 'applied') onApplied();
        }}
        onRefresh={onRefresh}
        plugins={demoPlugins}
        status={draftStatus}
      />
    </div>
  );
}

export default function MergeDemo() {
  const baseEditor = useCreateEditor({
    initialValue: baseDocumentValue,
    plugins: demoPlugins,
  });
  const editor = useCreateEditor({
    initialValue: initialLiveValue,
    plugins: demoPlugins,
  });

  const [baseSnapshot, setBaseSnapshot] = React.useState<EditorDocumentValue>(
    () => structuredClone(baseEditor.read.value())
  );
  const [currentSnapshot, setCurrentSnapshot] =
    React.useState<EditorDocumentValue>(() =>
      structuredClone(editor.read.value())
    );
  const [incomingDraft, setIncomingDraft] = React.useState<InitialValue | null>(
    () => initialIncomingDraft
  );
  const [draftStatus, setDraftStatus] = React.useState<'drafting' | 'ready'>(
    'ready'
  );
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    []
  );

  const handleStartDraft = () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);

    const capturedBase = structuredClone(editor.read.value());

    setBaseSnapshot(capturedBase);
    setCurrentSnapshot(capturedBase);
    setIncomingDraft(null);
    setDraftStatus('drafting');

    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setIncomingDraft(buildFreshAiDraft(capturedBase));
      setCurrentSnapshot(structuredClone(editor.read.value()));
      setDraftStatus('ready');
    }, 450);
  };

  const handleReset = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    editor.update({ history: 'skip' }).value.replace({
      children: initialLiveValue,
    });
    setBaseSnapshot(structuredClone(baseEditor.read.value()));
    setCurrentSnapshot(structuredClone(editor.read.value()));
    setIncomingDraft(initialIncomingDraft);
    setDraftStatus('ready');
  };

  const handleRefresh = () => {
    setCurrentSnapshot(structuredClone(editor.read.value()));
  };

  const handleApplied = () => {
    const landed = structuredClone(editor.read.value());

    setBaseSnapshot(landed);
    setCurrentSnapshot(landed);
    setIncomingDraft(landed);
    setDraftStatus('ready');
  };

  return (
    <div className="p-3">
      <EditorRoot
        editor={editor}
        onValueChange={({ value }) => {
          setCurrentSnapshot(value);
        }}
      >
        <MergeWorkspace
          base={baseSnapshot}
          current={currentSnapshot}
          draftStatus={draftStatus}
          incoming={incomingDraft}
          onApplied={handleApplied}
          onRefresh={handleRefresh}
          onReset={handleReset}
          onStartDraft={handleStartDraft}
        />
      </EditorRoot>
    </div>
  );
}
