'use client';

import type { EditorDocumentValue } from 'platejs';
import { focusEditor, valueGet, schemaGet } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { applyDiff, compare, type Comparison, prepareDiff } from 'platejs/diff';
import {
  EditorContent,
  EditorRoot,
  overlays,
  useCreateEditor,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { DocumentDiff } from '@/registry/components/editor/diff';

type Revision = Readonly<{ id: number; value: EditorDocumentValue }>;
type Selection = Readonly<{ comparison: Comparison; ids: readonly string[] }>;

const previewPlugins = [...BasicNodesKit, AuthoredPlugin];

// Keyed by stable block id (`#` heading, `**` bold) so diffs match by identity.
const spec: Readonly<Record<string, string>> = {
  title: '## Offline mode for field teams',
  problem: 'Crews lose signal underground and retype every lost report.',
  goals: '### Goals',
  queue: 'Queue edits on the device and replay them in order once online.',
  badge: 'Show a **Pending sync** badge on every document with unsent changes.',
  merge: 'Resolve conflicts with a three-way merge instead of last write wins.',
  nonGoals: '### Non-goals',
  peers: 'Peer-to-peer sync between devices on the same network.',
  history: 'Editing history older than 30 days on the device.',
  rolloutHeading: '### Rollout',
  rollout: 'Beta with 40 crews in March, general availability in May.',
};

const draft = (
  edits: Readonly<Record<string, string | null>>
): EditorDocumentValue => ({
  children: Object.entries(spec).flatMap(([id, source]) => {
    const line = id in edits ? edits[id] : source;
    if (!line) return [];

    const level = /^#+/u.exec(line)?.[0].length ?? 0;
    const children = line
      .slice(level)
      .trim()
      .split('**')
      .map((text, index) => (index % 2 ? { bold: true, text } : { text }));
    return level > 0
      ? [{ children, id, level, type: 'heading' }]
      : [{ children, id, type: 'paragraph' }];
  }),
});

const reviewEdits = {
  badge: 'Show a Pending sync badge on every document with unsent changes.',
  problem: 'Crews lose signal underground and lose unsent edits.',
  rollout: 'Beta with 20 crews in March, general availability in June.',
};

const savedRevisions: readonly Revision[] = [
  draft({
    ...reviewEdits,
    history: null,
    merge: null,
    problem: 'Crews lose signal on site.',
    rollout: 'Beta in March.',
    title: '## Offline mode',
  }),
  draft(reviewEdits),
].map((value, index) => ({ id: index + 1, value }));

// Restoring some changes also leaves out every change that needs one of them.
const withDependents = (
  changes: Comparison['changes'],
  seeds: Comparison['changes']
) => {
  const excluded = new Set(seeds.map(({ id }) => id));

  for (let size = -1; size !== excluded.size;) {
    ({ size } = excluded);
    for (const { id, requiredChangeIds } of changes) {
      if (requiredChangeIds.some((r) => excluded.has(r))) excluded.add(id);
    }
  }

  return excluded;
};

const spansKey = ({ after, before }: Comparison['changes'][number]) =>
  [...before, null, ...after]
    .map((span) => (span ? `${span.root}:${span.from}:${span.to}` : '=>'))
    .join(' ');

function LiveVersionHistoryDiff({
  afterRevision,
  before,
  onSelectionChange,
}: {
  afterRevision: Revision | undefined;
  before: Revision;
  onSelectionChange: (ids: readonly string[], comparison: Comparison) => void;
}) {
  const current = useEditorSelector((inner) => valueGet(inner), {
    dependsOn: 'document',
  });
  return (
    <DocumentDiff
      after={afterRevision?.value ?? current}
      afterLabel={afterRevision ? `Revision ${afterRevision.id}` : 'Current'}
      before={before.value}
      beforeLabel={`Revision ${before.id}`}
      identity="authoritative"
      onSelectionChange={afterRevision ? undefined : onSelectionChange}
      plugins={previewPlugins}
      showInspector
    />
  );
}

export default function VersionHistoryDemo() {
  const editor = useCreateEditor({
    initialValue: draft({}),
    plugins: BasicNodesKit,
  });
  const [revisions, setRevisions] = React.useState(savedRevisions);
  const [beforeId, setBeforeId] = React.useState(2);
  const [afterId, setAfterId] = React.useState('current');
  const [selection, setSelection] = React.useState<Selection | null>(null);
  const [status, setStatus] = React.useState<string | null>(null);
  const schema = schemaGet(editor);
  const before = revisions.find(({ id }) => id === beforeId) ?? revisions[0];
  const after = revisions.find(({ id }) => String(id) === afterId);
  const selected = selection?.ids.length ?? 0;
  const reset = () => {
    setSelection(null);
    setStatus(null);
  };

  const restore = async (
    next: () => EditorDocumentValue | Promise<EditorDocumentValue | string>
  ) => {
    const target = await next();
    if (typeof target === 'string') {
      setStatus(target);
      return;
    }
    const comparison = await compare({
      after: target,
      before: valueGet(editor),
      identity: 'authoritative',
      schema,
    });
    const prepared = prepareDiff({ comparison, editor, schema });
    const outcome =
      prepared.kind === 'ready'
        ? await applyDiff({ diff: prepared.diff, editor })
        : null;
    setStatus(
      outcome?.kind === 'applied'
        ? null
        : outcome?.kind === 'unchanged'
          ? 'Already matches this revision.'
          : 'Could not restore safely. Review the diff and try again.'
    );
    if (outcome?.kind === 'applied' || outcome?.kind === 'unchanged') {
      focusEditor(editor);
    }
  };
  const keepUnselected = async ({ comparison, ids }: Selection) => {
    const picked = new Set(
      comparison.changes.filter(({ id }) => ids.includes(id)).map(spansKey)
    );
    const live = await compare({
      after: valueGet(editor),
      before: before.value,
      identity: 'authoritative',
      schema,
    });
    const matched = live.changes.filter((change) =>
      picked.has(spansKey(change))
    );
    if (matched.length !== picked.size) return 'Selection is out of date.';
    const excluded = withDependents(live.changes, matched);
    const kept = prepareDiff({
      comparison: live,
      groupIds: live.changes.flatMap(({ id }) =>
        excluded.has(id) ? [] : [id]
      ),
      schema,
    });
    return kept.kind === 'ready'
      ? kept.diff.after
      : 'Those changes depend on nearby edits. Select them together.';
  };
  const revisionOptions = revisions.map(({ id }) => (
    <NativeSelectOption key={id} value={String(id)}>
      Revision {id}
    </NativeSelectOption>
  ));

  return (
    <div className="flex flex-col gap-3 p-3">
      <EditorRoot editor={editor} onValueChange={reset}>
        <EditorContent
          stages={[overlays()]}
          aria-label="Editable document"
          className="rounded-md border px-5 py-3 text-sm outline-none"
        />
        <div className="flex flex-wrap items-center gap-2">
          <NativeSelect
            aria-label="Compare from"
            onChange={(event) => {
              setBeforeId(Number(event.target.value));
              reset();
            }}
            size="sm"
            value={String(before.id)}
          >
            {revisionOptions}
          </NativeSelect>
          <span aria-hidden="true" className="text-sm text-muted-foreground">
            →
          </span>
          <NativeSelect
            aria-label="Compare to"
            onChange={(event) => {
              setAfterId(event.target.value);
              reset();
            }}
            size="sm"
            value={after ? String(after.id) : 'current'}
          >
            <NativeSelectOption value="current">Current</NativeSelectOption>
            {revisionOptions}
          </NativeSelect>
          {!after && (
            <Button
              aria-label={`Restore revision ${before.id}`}
              onClick={() => void restore(() => before.value)}
              size="sm"
              variant="outline"
            >
              Restore
            </Button>
          )}
          {!after && selection && (
            <Button
              aria-label={`Restore ${selected} selected ${selected === 1 ? 'change' : 'changes'}`}
              onClick={() => void restore(() => keepUnselected(selection))}
              size="sm"
            >
              Restore selected ({selected})
            </Button>
          )}
          <Button
            className="ml-auto"
            onClick={() =>
              setRevisions((list) => [
                ...list,
                { id: list.length + 1, value: valueGet(editor) },
              ])
            }
            size="sm"
            variant="secondary"
          >
            Save revision
          </Button>
        </div>
        {status && (
          <p
            aria-live="polite"
            className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs"
            role="status"
          >
            {status}
          </p>
        )}
        <LiveVersionHistoryDiff
          afterRevision={after}
          before={before}
          onSelectionChange={(ids, comparison) =>
            setSelection(ids.length > 0 ? { comparison, ids } : null)
          }
        />
      </EditorRoot>
    </div>
  );
}
