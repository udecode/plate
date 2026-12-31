'use client';

import { cn } from 'cn';
import { SquareIcon } from 'lucide-react';
import { isElementNode, isTextNode, type NodeJSON, type Plugin } from 'platejs';
import { type AIDiffSegment, computeAIDraftDiff } from 'platejs/ai';
import { aiFinish, AIPlugin } from 'platejs/ai/react';
import { getEditableElement } from 'platejs/dom';
import { type Editor, useEditor, usePluginStore } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  getAIState,
  toggleInlineAIShowChanges,
  useInlineAIUIState,
} from '@/registry/components/editor/ai-kit-core';
import { BaseBasicBlocksKit } from '@/registry/components/editor/basic-blocks-spec';
import { BaseBasicMarksKit } from '@/registry/components/editor/basic-marks-spec';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  type InlineAIChat,
  InlineAIChatContext,
} from '@/registry/components/editor/use-chat';

import { EditorStatic } from './editor-shell';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

const DEFAULT_AI_PREVIEW_PRESENTATION = [
  ...BaseBasicBlocksKit,
  ...BaseBasicMarksKit,
] as const;

export const isInlineChatBusy = (chat: InlineAIChat | null) =>
  chat?.status === 'submitted' || chat?.status === 'streaming';

// How far the draft end sits below the center of the scroll viewport.
const aiPreviewEndOffset = (scrollElement: HTMLElement, draft: HTMLElement) => {
  const target = draft.querySelector<HTMLElement>('[data-editor-ai-end]');
  if (!target) return null;

  const scrollBounds = scrollElement.getBoundingClientRect();
  const targetBounds = target.getBoundingClientRect();

  return (
    targetBounds.top +
    targetBounds.height / 2 -
    (scrollBounds.top + scrollBounds.height / 2)
  );
};

const isScrollableOverflowY = (el: HTMLElement | null): boolean => {
  const view = el?.ownerDocument.defaultView;
  if (!el || !view) return false;

  const { overflowY } = view.getComputedStyle(el);

  return (
    overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay'
  );
};

const lastLeafEntry = (
  nodes: readonly NodeJSON[],
  prefix: readonly number[] = []
): readonly [NodeJSON, readonly number[]] | null => {
  if (nodes.length === 0) return null;
  const index = nodes.length - 1;
  const node = nodes[index];
  const path = [...prefix, index];
  if (isElementNode(node) && node.children.length > 0) {
    return lastLeafEntry(node.children, path) ?? [node, path];
  }
  return [node, path];
};

const resolveAiScrollElement = (
  editor: Editor,
  draft: HTMLElement
): HTMLElement | null => {
  const candidate = getEditableElement(editor);
  if (candidate && isScrollableOverflowY(candidate)) return candidate;

  let node = draft.parentElement;

  while (
    node &&
    node !== draft.ownerDocument.documentElement &&
    node !== draft.ownerDocument.body
  ) {
    if (isScrollableOverflowY(node)) return node;
    node = node.parentElement;
  }

  return candidate;
};

/**
 * Keeps the streaming draft end centered until the reader scrolls away, and
 * resumes once they scroll back within 64px of it. Returns the cleanup.
 */
const followAIPreviewEnd = (editor: Editor, draft: HTMLElement) => {
  const scrollElement = resolveAiScrollElement(editor, draft);
  const Observer = draft.ownerDocument.defaultView?.ResizeObserver;
  if (!scrollElement || !Observer) return undefined;

  let pinned = true;
  // Our own writes fire scroll events too; this tells them apart.
  let writtenTop = scrollElement.scrollTop;
  const nearEnd = () => {
    const offset = aiPreviewEndOffset(scrollElement, draft);
    const atMax =
      scrollElement.scrollHeight -
        scrollElement.scrollTop -
        scrollElement.clientHeight <=
      1;
    const atMin = scrollElement.scrollTop <= 1;

    return (
      offset === null ||
      Math.abs(offset) <= 64 ||
      (atMax && offset > 0) ||
      (atMin && offset < 0)
    );
  };
  // Scrolling up or touching the list hands control to the reader; the scroll
  // or touch end that follows re-pins it near the end.
  const onWheel = (event: WheelEvent) => {
    if (event.deltaY < 0) pinned = false;
  };
  const onTouchMove = () => {
    pinned = false;
  };
  const onTouchEnd = () => {
    pinned = nearEnd();
  };
  const onScroll = () => {
    if (scrollElement.scrollTop !== writtenTop) pinned = nearEnd();
  };
  const syncScroll = () => {
    if (!pinned) return;
    // A user scroll whose event has not arrived yet still wins.
    if (scrollElement.scrollTop !== writtenTop && !nearEnd()) {
      pinned = false;

      return;
    }

    const offset = aiPreviewEndOffset(scrollElement, draft);
    if (offset === null) return;

    scrollElement.scrollTop += offset;
    writtenTop = scrollElement.scrollTop;
  };
  // The draft resizes as it streams. Scrolling from the resize callback reads
  // layout the browser has already computed, rather than forcing it after
  // every render.
  const observer = new Observer(syncScroll);

  observer.observe(draft);
  syncScroll();
  scrollElement.addEventListener('wheel', onWheel, { passive: true });
  scrollElement.addEventListener('touchmove', onTouchMove, { passive: true });
  scrollElement.addEventListener('touchend', onTouchEnd, { passive: true });
  scrollElement.addEventListener('scroll', onScroll, { passive: true });

  return () => {
    observer.disconnect();
    scrollElement.removeEventListener('wheel', onWheel);
    scrollElement.removeEventListener('touchmove', onTouchMove);
    scrollElement.removeEventListener('touchend', onTouchEnd);
    scrollElement.removeEventListener('scroll', onScroll);
  };
};

const AI_DIFF_SEGMENT_CLASS: Record<AIDiffSegment['kind'], string> = {
  delete: 'text-foreground/75 line-through decoration-foreground/55',
  equal: 'text-foreground',
  insert:
    'rounded-xs bg-emerald-500/15 px-0.5 text-emerald-800 dark:bg-emerald-400/15 dark:text-emerald-200',
};

/** Word-level redline of an AI rewrite: struck deletions, tinted insertions. */
function AIDiffText({
  className,
  segments,
  streaming = false,
}: Readonly<{
  className?: string;
  segments: readonly AIDiffSegment[];
  streaming?: boolean;
}>) {
  return (
    <div
      className={cn(
        'text-sm leading-relaxed break-words whitespace-pre-wrap',
        className
      )}
      data-editor-ai-diff=""
    >
      {segments.map((segment, index) => (
        <span
          key={index}
          className={AI_DIFF_SEGMENT_CLASS[segment.kind]}
          data-ai-diff={segment.kind}
        >
          {segment.text}
        </span>
      ))}
      {streaming && (
        <span
          className="ms-1.5 inline-block size-3 rounded-full bg-editor-primary align-middle"
          data-editor-ai-end=""
        />
      )}
    </div>
  );
}

/**
 * Renders the streaming draft below its anchor block through the host editor
 * with static presentation and inert remote media, so custom schema elements
 * never throw and model-written URLs never load while streaming.
 */
export function AIChatEditor({
  presentation,
}: {
  presentation?: readonly Plugin[];
} = {}) {
  const editor = useEditor();
  const draftRef = React.useRef<HTMLDivElement>(null);
  const endNodeRef = React.useRef<HTMLElement | null>(null);
  const draftNodes = usePluginStore(AIPlugin, 'nodes');
  const streaming = usePluginStore(AIPlugin, 'status') === 'streaming';
  const sourceText = useInlineAIUIState(editor, (state) => state.sourceText);
  const showDiff =
    useInlineAIUIState(editor, (state) => state.showChanges) &&
    sourceText.length > 0;
  // Renders the latest draft when rendering falls behind the stream,
  // skipping drafts that were never shown.
  const deferredDraftNodes = React.useDeferredValue(draftNodes);
  const activeDraftNodes = streaming ? deferredDraftNodes : draftNodes;
  const previewPresentation = presentation ?? DEFAULT_AI_PREVIEW_PRESENTATION;
  const hasDraft = activeDraftNodes.length > 0;
  const lastEntry = hasDraft ? lastLeafEntry(activeDraftNodes) : null;
  const lastNode = lastEntry?.[0] ?? null;
  const lastPathKey =
    lastEntry && isTextNode(lastNode) && lastNode.text.length > 0
      ? lastEntry[1].join(',')
      : null;

  // Each stream starts pinned; a finished draft never moves the reader.
  React.useEffect(() => {
    const draft = draftRef.current;
    if (!streaming || !draft) return undefined;

    return followAIPreviewEnd(editor, draft);
  }, [editor, streaming]);

  // Marks the exact model-last text node in O(1) without adding a preview-only
  // decoration plugin to the host editor.
  React.useLayoutEffect(() => {
    if (endNodeRef.current) {
      endNodeRef.current.removeAttribute('data-editor-ai-end');
      endNodeRef.current = null;
    }

    const draft = draftRef.current;

    if (!draft || !lastPathKey || showDiff) return undefined;

    const candidate = draft.querySelector<HTMLElement>(
      `[data-editor-node="text"][data-editor-path="${lastPathKey}"][data-editor-root="main"]`
    );
    const target =
      candidate && !candidate.closest('[data-editor-spacer]')
        ? candidate
        : null;

    if (target) {
      target.setAttribute('data-editor-ai-end', '');
      endNodeRef.current = target;
    }

    return () => {
      if (endNodeRef.current) {
        endNodeRef.current.removeAttribute('data-editor-ai-end');
        endNodeRef.current = null;
      }
    };
  }, [activeDraftNodes, lastPathKey, previewPresentation, showDiff]);

  const preview = React.useMemo(
    () =>
      hasDraft && !showDiff ? (
        <EditorStatic
          variant="none"
          editor={editor}
          fragment={activeDraftNodes}
          inertRemoteMedia
          presentation={previewPresentation}
          className={cn(
            'rounded-s-none rounded-e-md border-s-2 border-editor-primary/70 bg-editor-primary/[0.06] ps-3 dark:border-editor-primary/60 dark:bg-editor-primary/[0.08]',
            streaming &&
              '[&_[data-editor-ai-end]]:after:ms-1.5 [&_[data-editor-ai-end]]:after:inline-block [&_[data-editor-ai-end]]:after:size-3 [&_[data-editor-ai-end]]:after:rounded-full [&_[data-editor-ai-end]]:after:bg-editor-primary [&_[data-editor-ai-end]]:after:align-middle [&_[data-editor-ai-end]]:after:content-[""]'
          )}
        />
      ) : null,
    [
      activeDraftNodes,
      editor,
      hasDraft,
      previewPresentation,
      showDiff,
      streaming,
    ]
  );

  const diff = React.useMemo(
    () => (showDiff ? computeAIDraftDiff(sourceText, activeDraftNodes) : null),
    [activeDraftNodes, showDiff, sourceText]
  );

  const endWithoutText = streaming && !showDiff && lastPathKey === null;

  return (
    <div ref={draftRef} data-editor-ai-draft="">
      {preview}
      {diff && (
        <AIDiffText
          className="rounded-s-none rounded-e-md border-s-2 border-border bg-muted/25 px-3 py-2"
          segments={diff.segments}
          streaming={streaming}
        />
      )}
      {/* Stays mounted: adding or removing it flips whether the preview is
          the last child, and `:last-child` descendant rules then restyle the
          whole preview. */}
      <span
        data-editor-ai-end={endWithoutText ? '' : undefined}
        className={cn(
          'size-3 rounded-full bg-editor-primary align-middle',
          endWithoutText ? 'inline-block' : 'hidden'
        )}
      />
    </div>
  );
}

/** Shows progress and Stop while a draft or comments stream outside the menu. */
export function AILoadingBar() {
  const editor = useEditor();
  const chat = React.use(InlineAIChatContext);
  const stopRef = React.useRef<HTMLButtonElement>(null);
  const status = usePluginStore(AIPlugin, 'status');
  const changeId = usePluginStore(AIPlugin, 'changeId');
  const writing = usePluginStore(AIPlugin, (state) => state.nodes.length > 0);
  const showChanges = useInlineAIUIState(editor, (state) => state.showChanges);
  const hasSource = useInlineAIUIState(
    editor,
    (state) => state.sourceText.length > 0
  );
  const active =
    (status === 'streaming' || isInlineChatBusy(chat)) &&
    changeId === null &&
    !chat?.ask &&
    chat?.intent !== 'comment';

  useIsomorphicLayoutEffect(() => {
    if (!active) return;

    stopRef.current?.focus({ preventScroll: true });
  }, [active]);

  if (!active) return null;

  const stop = () => {
    chat?.stop();
    if (getAIState(editor).status === 'streaming') {
      aiFinish(editor);
    }
  };

  return (
    <div
      className="fixed inset-x-0 bottom-4 z-50 mx-auto flex w-fit max-w-[calc(100vw-16px)] items-center gap-2 rounded-full border border-border/80 bg-popover py-1 ps-3 pe-1 text-sm text-muted-foreground shadow-lg"
      data-editor-ai-surface=""
      data-editor-keep-selection-visible=""
      data-slot="ai-loading-bar"
      data-state={writing ? 'writing' : 'thinking'}
      role="status"
    >
      <PlateAiIcon
        className="size-4 shrink-0 text-editor-primary"
        state={writing ? 'writing' : 'thinking'}
      />
      <span>{writing ? 'Writing...' : 'Thinking...'}</span>
      {chat?.demoMode && (
        <span className="rounded-full border border-editor-primary/30 bg-editor-primary/10 px-2 py-0.5 text-xs font-medium text-foreground dark:bg-editor-primary/15">
          Demo
        </span>
      )}
      {writing && hasSource && chat?.intent === 'edit' && (
        <Button
          aria-pressed={showChanges}
          size="sm"
          variant="ghost"
          className={cn(
            'extend-touch-target h-7 rounded-full text-xs',
            showChanges && 'bg-secondary text-foreground'
          )}
          data-slot="ai-loading-show-changes"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => toggleInlineAIShowChanges(editor)}
        >
          {showChanges ? 'Hide changes' : 'Show changes'}
        </Button>
      )}
      <Button
        ref={stopRef}
        size="sm"
        variant="ghost"
        className="extend-touch-target h-7 gap-1.5 rounded-full text-xs"
        onClick={stop}
      >
        <SquareIcon className="size-3 fill-current" />
        Stop
        <kbd className="rounded border bg-muted px-1 font-mono text-[10px] text-muted-foreground">
          Esc
        </kbd>
      </Button>
    </div>
  );
}
