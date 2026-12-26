'use client';

import { cn } from 'cn';
import { CheckIcon, PenLineIcon, Undo2Icon } from 'lucide-react';
import { hasPlugin } from 'platejs';
import { computeAIDraftDiff } from 'platejs/ai';
import {
  AuthoredPlugin,
  authoredChanges,
  authoredSetView,
  authoredView,
} from 'platejs/authored';
import {
  type Editor,
  useEditorHistory,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  type Outcome,
  PATCH_MODE_LABELS,
  type WorkspaceEntityLabel,
  plural,
} from '@/registry/components/editor/workspace-ai-drawer-model';
import {
  PATCH_DIFF_TONE,
  PATCH_TEXT,
  type PatchPreviewSegment,
  parsePatchPreviewBlocks,
  patchAfter,
  patchBefore,
  patchTarget,
  sanitizePatchPreview,
} from '@/registry/components/editor/workspace-ai-formatting';

function withStableKeys<T>(
  items: readonly T[],
  labelOf: (item: T) => string
): ReadonlyArray<{ id: string; item: T }> {
  const seen = new Map<string, number>();

  return items.map((item) => {
    const base = labelOf(item);
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);

    return { id: `${base}#${count}`, item };
  });
}

function PatchPreviewInline({
  segments,
}: {
  segments: readonly PatchPreviewSegment[];
}) {
  const keyed = withStableKeys(
    segments,
    (segment) => `${segment.bold ? 'b' : 'p'}:${segment.text}`
  );

  return (
    <>
      {keyed.map(({ id, item: segment }) =>
        segment.bold ? (
          <strong className="font-semibold" key={id}>
            {segment.text}
          </strong>
        ) : (
          <React.Fragment key={id}>{segment.text}</React.Fragment>
        )
      )}
    </>
  );
}

export function PatchPreview({
  after,
  before,
  diff,
}: {
  after: string;
  before: string;
  diff: boolean;
}) {
  const cleanBefore = React.useMemo(
    () => (before ? sanitizePatchPreview(before) : ''),
    [before]
  );
  const cleanAfter = React.useMemo(
    () => (after ? sanitizePatchPreview(after) : ''),
    [after]
  );
  const segments = React.useMemo(
    () =>
      diff && cleanBefore && cleanAfter
        ? computeAIDraftDiff(cleanBefore, cleanAfter).segments
        : null,
    [cleanAfter, cleanBefore, diff]
  );
  const formattedBlocks = React.useMemo(
    () =>
      !segments && after
        ? withStableKeys(parsePatchPreviewBlocks(after), (block) =>
            block.kind === 'paragraph'
              ? `p:${block.segments.map((s) => s.text).join('')}`
              : `${block.kind}:${block.items.map((item) => item.map((s) => s.text).join('')).join('|')}`
          )
        : null,
    [after, segments]
  );

  if (segments) {
    return (
      <p
        className={cn(PATCH_TEXT, 'line-clamp-8 bg-muted/40')}
        data-slot="workspace-ai-patch-diff"
      >
        {segments.map((segment, index) => (
          <span
            className={PATCH_DIFF_TONE[segment.kind]}
            data-ai-diff={segment.kind}
            key={index}
          >
            {segment.text}
          </span>
        ))}
      </p>
    );
  }
  if (!cleanAfter) {
    return cleanBefore ? (
      diff ? (
        <p
          className={cn(
            PATCH_TEXT,
            'line-clamp-4 bg-muted/40',
            PATCH_DIFF_TONE.delete
          )}
          data-slot="workspace-ai-patch-before"
        >
          {cleanBefore}
        </p>
      ) : (
        <p
          className="px-2 text-xs text-muted-foreground italic"
          data-slot="workspace-ai-patch-removed"
        >
          Removed block
        </p>
      )
    ) : null;
  }

  return (
    <div
      className={cn(
        PATCH_TEXT,
        'max-h-32 space-y-1 overflow-hidden whitespace-normal',
        diff
          ? 'bg-emerald-500/10 text-emerald-800 dark:bg-emerald-400/10 dark:text-emerald-200'
          : 'bg-muted/40 text-foreground'
      )}
      data-slot="workspace-ai-patch-after"
    >
      {formattedBlocks?.map(({ id, item: block }) =>
        block.kind === 'paragraph' ? (
          <p key={id}>
            <PatchPreviewInline segments={block.segments} />
          </p>
        ) : block.kind === 'bullet' ? (
          <ul className="list-disc space-y-0.5 ps-4" key={id}>
            {withStableKeys(block.items, (entry) =>
              entry.map((s) => s.text).join('')
            ).map(({ id: itemId, item }) => (
              <li key={itemId}>
                <PatchPreviewInline segments={item} />
              </li>
            ))}
          </ul>
        ) : (
          <ol className="list-decimal space-y-0.5 ps-4" key={id}>
            {withStableKeys(block.items, (entry) =>
              entry.map((s) => s.text).join('')
            ).map(({ id: itemId, item }) => (
              <li key={itemId}>
                <PatchPreviewInline segments={item} />
              </li>
            ))}
          </ol>
        )
      )}
    </div>
  );
}

export function ShowChangesButton({
  onToggle,
  pressed,
}: {
  onToggle: () => void;
  pressed: boolean;
}) {
  return (
    <Button
      aria-pressed={pressed}
      className="extend-touch-target h-10 min-h-10 rounded-md border border-border/80 bg-muted/60 px-3 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground aria-pressed:border-border aria-pressed:bg-secondary aria-pressed:text-foreground md:h-6 md:min-h-0 md:px-2 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:px-3"
      data-workspace-ai-show-changes=""
      onClick={onToggle}
      onMouseDown={(event) => event.preventDefault()}
      size="xs"
      type="button"
      variant="ghost"
    >
      {pressed ? 'Hide changes' : 'Show changes'}
    </Button>
  );
}

export function EditProposalCard({
  activePageId,
  blocks,
  editorReady,
  entityLabel = 'page',
  onOpenPage,
  onResolve,
  pending,
}: {
  activePageId: string;
  blocks: Readonly<Record<string, string>>;
  editorReady: boolean;
  entityLabel?: WorkspaceEntityLabel;
  onOpenPage?: (pageId: string) => void;
  onResolve: (approve: boolean) => void;
  pending: Extract<Outcome, { kind: 'pending' }>;
}) {
  const onPage = pending.pageId === activePageId;
  const ready = onPage && editorReady;
  const [showChanges, setShowChanges] = React.useState(true);

  return (
    <div
      className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border/80 bg-background"
      data-slot="workspace-ai-pending"
      data-state="pending"
      data-workspace-ai-tool="editor_edit"
    >
      <div className="flex items-center gap-1.5 border-b border-border/60 py-1 ps-2.5 pe-1.5 text-xs font-medium">
        <PenLineIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">
          Proposed {plural(pending.edits.length, 'change')}
        </span>
        {pending.askedByToolPolicy && (
          <span
            className="shrink-0 rounded-md border border-border/80 px-1.5 py-px text-xs font-medium text-muted-foreground"
            data-workspace-ai-tool-policy="always-ask"
            title="propose_edits is set to Ask in Workspace tools"
          >
            Tool policy: Ask
          </span>
        )}
        <ShowChangesButton
          onToggle={() => setShowChanges((current) => !current)}
          pressed={showChanges}
        />
      </div>
      <ol className="flex max-h-72 flex-col divide-y divide-border/60 overflow-y-auto overscroll-contain">
        {pending.edits.map((edit) => {
          const after = patchAfter(edit);

          return (
            <li
              className="flex min-w-0 flex-col gap-1.5 px-2.5 py-2"
              data-workspace-ai-patch={edit.mode ?? 'replace'}
              key={`${edit.mode ?? 'replace'}:${edit.blockId}:${after}`}
            >
              <div className="flex min-w-0 items-center gap-1.5 text-xs">
                <span className="shrink-0 rounded border border-border px-1 py-px font-medium text-foreground">
                  {PATCH_MODE_LABELS[edit.mode ?? 'replace']}
                </span>
                <span className="truncate text-muted-foreground">
                  {patchTarget(edit, blocks)}
                </span>
              </div>
              <PatchPreview
                after={after}
                before={patchBefore(edit, blocks)}
                diff={showChanges}
              />
            </li>
          );
        })}
      </ol>
      <div className="flex items-center gap-1.5 border-t border-border/60 bg-muted/30 px-2.5 py-1.5">
        {!onPage && onOpenPage ? (
          <button
            className="min-w-0 flex-1 truncate text-left text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            onClick={() => onOpenPage(pending.pageId)}
            type="button"
          >
            Open the {entityLabel} to review
          </button>
        ) : (
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {ready
              ? 'Review before applying'
              : onPage
                ? `Loading ${entityLabel}…`
                : `Open the ${entityLabel} to review`}
          </span>
        )}
        <Button onClick={() => onResolve(false)} size="xs" variant="ghost">
          Skip
        </Button>
        <Button
          data-workspace-ai-approve=""
          disabled={!ready}
          onClick={() => onResolve(true)}
          size="xs"
        >
          <CheckIcon />
          Approve
        </Button>
      </div>
    </div>
  );
}

export function AppliedEditSummary({
  activePageId,
  agentId,
  blocks,
  editor,
  isLatestForPage,
  outcome,
}: {
  activePageId: string;
  agentId: string;
  blocks: Readonly<Record<string, string>>;
  editor: Editor | null;
  isLatestForPage: boolean;
  outcome: Extract<Outcome, { kind: 'applied' }>;
}) {
  if (!editor) {
    return <AppliedEditStaticSummary blocks={blocks} outcome={outcome} />;
  }

  return (
    <AppliedEditLiveSummary
      activePageId={activePageId}
      agentId={agentId}
      blocks={blocks}
      editor={editor}
      isLatestForPage={isLatestForPage}
      outcome={outcome}
    />
  );
}

export function AppliedEditStaticSummary({
  blocks,
  outcome,
}: {
  blocks: Readonly<Record<string, string>>;
  outcome: Extract<Outcome, { kind: 'applied' }>;
}) {
  const [showPanel, setShowPanel] = React.useState(false);
  const edits = outcome.edits ?? [];

  return (
    <div
      className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border/80 bg-card/60 px-2.5 py-2"
      data-state="applied"
      data-workspace-ai-tool="editor_edit"
    >
      <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
        <CheckIcon className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
        <span className="truncate">
          {outcome.mode === 'edit'
            ? `Edited ${plural(outcome.count, 'block')}`
            : `Suggested ${plural(outcome.count, 'change')}`}
        </span>
      </div>
      {edits.length > 0 && (
        <div className="flex items-center gap-1.5">
          <ShowChangesButton
            onToggle={() => setShowPanel((current) => !current)}
            pressed={showPanel}
          />
        </div>
      )}
      {showPanel && edits.length > 0 && (
        <ol
          className="flex max-h-72 flex-col gap-2 overflow-y-auto overscroll-contain"
          data-slot="workspace-ai-applied-changes"
        >
          {edits.map((edit) => (
            <li
              className="flex min-w-0 flex-col gap-1"
              key={`${edit.mode ?? 'replace'}:${edit.blockId}:${patchAfter(edit)}`}
            >
              <span className="truncate text-xs text-muted-foreground">
                {patchTarget(edit, blocks)}
              </span>
              <PatchPreview
                after={patchAfter(edit)}
                before={patchBefore(edit, blocks)}
                diff
              />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export function AppliedEditLiveSummary({
  activePageId,
  agentId,
  blocks,
  editor,
  isLatestForPage,
  outcome,
}: {
  activePageId: string;
  agentId: string;
  blocks: Readonly<Record<string, string>>;
  editor: Editor;
  isLatestForPage: boolean;
  outcome: Extract<Outcome, { kind: 'applied' }>;
}) {
  const onPage = activePageId === (outcome.pageId ?? activePageId);
  const hasPendingChanges = useEditorSelector(
    editor,
    (current) =>
      hasPlugin(current, AuthoredPlugin) &&
      authoredChanges(current, { limit: 1 }).items.length > 0,
    { dependsOn: 'authored' }
  );
  const view = useEditorSelector(
    editor,
    (current) =>
      hasPlugin(current, AuthoredPlugin) ? authoredView(current) : null,
    { dependsOn: 'authored' }
  );
  const lastIntentRef = React.useRef<'edit' | 'propose'>('propose');
  const viewIntent = view && 'intent' in view ? view.intent : null;
  const [showPanel, setShowPanel] = React.useState(false);
  const { canUndo, undo } = useEditorHistory({
    editor,
    filter: { authors: [agentId] },
  });

  React.useEffect(() => {
    if (viewIntent) lastIntentRef.current = viewIntent;
  }, [viewIntent]);

  // Pending suggestions on the open page toggle the page itself between
  // inline changes and the clean result; anything else shows a redline here.
  const liveView =
    outcome.mode === 'suggest' &&
    activePageId === outcome.pageId &&
    hasPendingChanges &&
    view !== null;
  const edits = liveView ? [] : (outcome.edits ?? []);
  const showingChanges = liveView ? !('preview' in view) : showPanel;
  const toggleChanges = () => {
    if (!liveView) {
      setShowPanel((current) => !current);

      return;
    }

    authoredSetView(
      editor,
      showingChanges
        ? { preview: 'proposed' }
        : { intent: lastIntentRef.current }
    );
  };
  const canToggle = liveView || edits.length > 0;
  const showUndo = isLatestForPage && onPage && canUndo;
  const handleUndo = () => {
    if (liveView && !showingChanges) {
      authoredSetView(editor, { intent: lastIntentRef.current });
    }
    undo();
  };

  return (
    <div
      className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border/80 bg-card/60 px-2.5 py-2"
      data-state="applied"
      data-workspace-ai-tool="editor_edit"
    >
      <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
        <CheckIcon className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
        <span className="truncate">
          {outcome.mode === 'edit'
            ? `Edited ${plural(outcome.count, 'block')}`
            : `Suggested ${plural(outcome.count, 'change')}`}
        </span>
      </div>
      {(canToggle || showUndo) && (
        <div className="flex items-center gap-1.5">
          {canToggle && (
            <ShowChangesButton
              onToggle={toggleChanges}
              pressed={showingChanges}
            />
          )}
          {showUndo && (
            <Button
              className="extend-touch-target h-6 px-1.5 text-xs text-muted-foreground"
              data-workspace-ai-undo=""
              onClick={handleUndo}
              onMouseDown={(event) => event.preventDefault()}
              size="xs"
              type="button"
              variant="ghost"
            >
              <Undo2Icon />
              Undo
            </Button>
          )}
        </div>
      )}
      {showPanel && edits.length > 0 && (
        <ol
          className="flex max-h-72 flex-col gap-2 overflow-y-auto overscroll-contain"
          data-slot="workspace-ai-applied-changes"
        >
          {edits.map((edit) => (
            <li
              className="flex min-w-0 flex-col gap-1"
              key={`${edit.mode ?? 'replace'}:${edit.blockId}:${patchAfter(edit)}`}
            >
              <span className="truncate text-xs text-muted-foreground">
                {patchTarget(edit, blocks)}
              </span>
              <PatchPreview
                after={patchAfter(edit)}
                before={patchBefore(edit, blocks)}
                diff
              />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
