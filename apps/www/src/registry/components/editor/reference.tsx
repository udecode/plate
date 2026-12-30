'use client';

import { cn } from 'cn';
import {
  type Block,
  type DocumentJSON,
  type Editor,
  type ElementNode,
  elementOf,
  ends,
  rangeOf,
  selectionOf,
  setProps,
  span,
  type Transaction,
} from 'platejs';
import { focusEditor, usesAppleDOMHotkeys } from 'platejs/dom';
import {
  type ReferenceDriftResult,
  ReferencePlugin as CoreReferencePlugin,
  evaluateReferenceDrift,
  extractDocumentReferences,
  referenceInsert,
} from 'platejs/labs/reference';
import {
  EditorElement,
  type EditorElementProps,
  nodeView,
  type SlotProps,
  slotView,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import {
  InlineCombobox,
  InlineComboboxContent,
  InlineComboboxEmpty,
  InlineComboboxGroup,
  InlineComboboxGroupLabel,
  InlineComboboxItem,
  rankOptions,
  useInlineComboboxQuery,
} from '@/registry/components/editor/inline-combobox';
import { useYieldFloatingToolbar } from '@/registry/components/editor/toolbar-overlay';
import { useMounted } from '@/registry/hooks/use-mounted';
import { canEditNodeAt } from '@/registry/lib/edit-guard';
import { inlineSuggestionVariants } from '@/registry/lib/inline-suggestion';

const DRIFT_REASON_LABELS: Record<string, string> = {
  'quote-changed': 'Cited clause changed',
  'revision-changed': 'Source revision updated',
  'target-not-found': 'Cited clause moved or removed',
};

const HOVER_OPEN_DELAY = 150;
const HOVER_CLOSE_DELAY = 200;
const COMBOBOX_MAX_QUERY_LENGTH = 160;

const blocksOf = (reader: Editor | Transaction, root?: string): Block[] => {
  const { doc } = reader.state;
  const size = doc.size(root);
  if (size <= 0) return [];
  const out: Block[] = [];
  for (const [key, at] of doc.nodes(span(0, size, root))) {
    if (doc.resolve(at).length === 0) {
      const blk = elementOf(reader, key);
      if (blk) out.push(blk);
    }
  }
  return out;
};

export const ReferencePlugin = CoreReferencePlugin;

export type ReferenceTargetBlock = Readonly<{
  id: string;
  label: string;
  text: string;
}>;

export type ReferenceWorkspaceDocument = Readonly<{
  blocks?: readonly ReferenceTargetBlock[];
  document: DocumentJSON;
  id: string;
  revision?: string;
  title: string;
}>;

export type ReferencePreviewRequest = Readonly<{
  blockId?: string;
  ref: string;
  root?: string;
}>;

export type ReferencePreviewResult =
  | Readonly<{
      excerpt: string;
      kind: 'loaded';
      revision?: string;
      title: string;
    }>
  | Readonly<{ kind: 'unavailable' }>
  | Readonly<{ kind: 'cycle'; title?: string }>;

export type ReferenceWorkspaceStore = Readonly<{
  getDocument: (id: string) => ReferenceWorkspaceDocument | undefined;
  getSnapshot: () => number;
  listDocuments: () => readonly ReferenceWorkspaceDocument[];
  subscribe: (listener: () => void) => () => void;
  subscribeTarget?: (id: string, listener: () => void) => () => void;
}>;

export function createReferenceWorkspaceStore(
  initialDocuments: readonly ReferenceWorkspaceDocument[]
): ReferenceWorkspaceStore & {
  removeDocument: (id: string) => void;
  renameDocument: (id: string, title: string) => void;
  setDocument: (doc: ReferenceWorkspaceDocument) => void;
} {
  const docs = new Map<string, ReferenceWorkspaceDocument>();
  for (const doc of initialDocuments) {
    docs.set(doc.id, doc);
  }
  const listeners = new Set<() => void>();
  const targetListeners = new Map<string, Set<() => void>>();
  let version = 0;
  let cachedList: readonly ReferenceWorkspaceDocument[] = Array.from(
    docs.values()
  );

  const notify = (changedId?: string) => {
    version += 1;
    cachedList = Array.from(docs.values());
    for (const listener of listeners) {
      listener();
    }
    if (changedId !== undefined) {
      const bucket = targetListeners.get(changedId);
      if (bucket) {
        for (const listener of bucket) {
          listener();
        }
      }
    }
  };

  return {
    getDocument: (id) => docs.get(id),
    getSnapshot: () => version,
    listDocuments: () => cachedList,
    removeDocument: (id) => {
      if (!docs.delete(id)) return;
      notify(id);
    },
    renameDocument: (id, title) => {
      const current = docs.get(id);
      if (!current || current.title === title) return;
      docs.set(id, { ...current, title });
      notify(id);
    },
    setDocument: (doc) => {
      docs.set(doc.id, doc);
      notify(doc.id);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    subscribeTarget: (id, listener) => {
      let bucket = targetListeners.get(id);
      if (!bucket) {
        bucket = new Set();
        targetListeners.set(id, bucket);
      }
      bucket.add(listener);
      return () => {
        bucket.delete(listener);
        if (bucket.size === 0) {
          targetListeners.delete(id);
        }
      };
    },
  };
}

type ReferenceWorkspaceContextValue = Readonly<{
  ancestorDocIds: ReadonlySet<string>;
  currentDocumentId?: string;
  depth: number;
  grantKey?: string;
  onNavigate?: (ref: string, blockId?: string) => void;
  resolvePreview?: (
    request: ReferencePreviewRequest,
    signal: AbortSignal
  ) => Promise<ReferencePreviewResult>;
  store: ReferenceWorkspaceStore;
}>;

const ReferenceWorkspaceContext =
  React.createContext<ReferenceWorkspaceContextValue | null>(null);

export function ReferenceWorkspaceProvider({
  ancestorDocIds,
  children,
  currentDocumentId,
  depth = 0,
  grantKey,
  onNavigate,
  resolvePreview,
  store,
}: {
  ancestorDocIds?: ReadonlySet<string>;
  children: React.ReactNode;
  currentDocumentId?: string;
  depth?: number;
  grantKey?: string;
  onNavigate?: (ref: string, blockId?: string) => void;
  resolvePreview?: (
    request: ReferencePreviewRequest,
    signal: AbortSignal
  ) => Promise<ReferencePreviewResult>;
  store: ReferenceWorkspaceStore;
}) {
  const hasOnNavigate = onNavigate !== undefined;
  const onNavigateRef = React.useRef(onNavigate);
  React.useLayoutEffect(() => {
    onNavigateRef.current = onNavigate;
  }, [onNavigate]);

  const stableOnNavigate = React.useCallback(
    (ref: string, blockId?: string) => {
      onNavigateRef.current?.(ref, blockId);
    },
    []
  );

  const mergedAncestors = React.useMemo(() => {
    const next = new Set(ancestorDocIds);
    if (currentDocumentId) next.add(currentDocumentId);
    return next;
  }, [ancestorDocIds, currentDocumentId]);

  const value = React.useMemo<ReferenceWorkspaceContextValue>(
    () => ({
      ancestorDocIds: mergedAncestors,
      currentDocumentId,
      depth,
      grantKey,
      onNavigate: hasOnNavigate ? stableOnNavigate : undefined,
      resolvePreview,
      store,
    }),
    [
      mergedAncestors,
      currentDocumentId,
      depth,
      grantKey,
      hasOnNavigate,
      stableOnNavigate,
      resolvePreview,
      store,
    ]
  );

  return (
    <ReferenceWorkspaceContext.Provider value={value}>
      {children}
    </ReferenceWorkspaceContext.Provider>
  );
}

const EMPTY_WORKSPACE_DOCUMENTS: readonly ReferenceWorkspaceDocument[] = [];
const noopSubscribe = () => () => {};

const useWorkspaceDocument = (
  store: ReferenceWorkspaceStore | undefined,
  ref: string
): ReferenceWorkspaceDocument | undefined => {
  const subscribe = React.useCallback(
    (listener: () => void) => {
      if (!store) return () => {};
      if (store.subscribeTarget) {
        return store.subscribeTarget(ref, listener);
      }
      return store.subscribe(listener);
    },
    [ref, store]
  );

  return React.useSyncExternalStore(
    subscribe,
    () => store?.getDocument(ref),
    () => store?.getDocument(ref)
  );
};

const useWorkspaceDocuments = (
  store: ReferenceWorkspaceStore | undefined
): readonly ReferenceWorkspaceDocument[] =>
  React.useSyncExternalStore(
    store ? store.subscribe : noopSubscribe,
    () => (store ? store.listDocuments() : EMPTY_WORKSPACE_DOCUMENTS),
    () => (store ? store.listDocuments() : EMPTY_WORKSPACE_DOCUMENTS)
  );

const hasAuthoredDeleteMark = (node: unknown): boolean => {
  if (!node || typeof node !== 'object') return false;
  const record = node as Record<string, unknown>;
  const { authored } = record;

  if (Array.isArray(authored)) {
    if (
      authored.some(
        (entry) =>
          typeof entry === 'object' &&
          entry !== null &&
          (entry as Record<string, unknown>).kind === 'delete'
      )
    ) {
      return true;
    }
  } else if (typeof authored === 'object' && authored !== null) {
    for (const entry of Object.values(authored as Record<string, unknown>)) {
      if (
        typeof entry === 'object' &&
        entry !== null &&
        (entry as Record<string, unknown>).kind === 'delete'
      ) {
        return true;
      }
    }
  }

  return false;
};

const readNodeReadableText = (
  node: unknown,
  store?: ReferenceWorkspaceStore
): string => {
  if (!node || typeof node !== 'object') return '';
  if (hasAuthoredDeleteMark(node)) return '';
  if ('text' in node && typeof node.text === 'string') return node.text;

  const el = node as ElementNode & {
    alias?: string;
    label?: string;
    ref?: string;
    type?: string;
  };
  if (el.type === CoreReferencePlugin.name && typeof el.ref === 'string') {
    const liveTitle = store?.getDocument(el.ref)?.title;
    return el.alias ?? liveTitle ?? el.label ?? el.ref;
  }

  if (Array.isArray(el.children)) {
    return el.children
      .map((child) => readNodeReadableText(child, store))
      .join('');
  }
  return '';
};

const findBlockInNodes = (
  nodes: readonly unknown[],
  blockId: string,
  ancestorDeleted = false
): 'deleted' | ElementNode | null => {
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const isDeleted = ancestorDeleted || hasAuthoredDeleteMark(node);
    const el = node as ElementNode & { id?: string };
    if (el.id === blockId) return isDeleted ? 'deleted' : el;
    if (Array.isArray(el.children)) {
      const nested = findBlockInNodes(el.children, blockId, isDeleted);
      if (nested) return nested;
    }
  }
  return null;
};

const findBlockAcrossRoots = (
  document: DocumentJSON,
  blockId: string
): 'deleted' | ElementNode | null => {
  const inMain = findBlockInNodes(document.children, blockId);
  if (inMain) return inMain;
  if (document.roots) {
    for (const rootNodes of Object.values(document.roots)) {
      if (!Array.isArray(rootNodes)) continue;
      const inRoot = findBlockInNodes(rootNodes, blockId);
      if (inRoot) return inRoot;
    }
  }
  return null;
};

const extractBlockSnippet = (
  document: DocumentJSON,
  sourceRoot: string,
  sourceBlockId?: string,
  store?: ReferenceWorkspaceStore
): string => {
  const rootNodes =
    sourceRoot === 'main'
      ? document.children
      : ((document.roots
          ? Object.entries(document.roots).find(
              ([key]) => key === sourceRoot
            )?.[1]
          : undefined) ?? []);

  const targetBlock = sourceBlockId
    ? findBlockInNodes(rootNodes, sourceBlockId)
    : null;
  if (sourceBlockId && (!targetBlock || targetBlock === 'deleted')) {
    return '';
  }
  const raw =
    targetBlock && targetBlock !== 'deleted'
      ? readNodeReadableText(targetBlock, store)
      : rootNodes.map((n) => readNodeReadableText(n, store)).join(' ');
  const normalized = raw.replace(/\s+/g, ' ').trim();

  if (normalized.length <= 120) return normalized;
  return `${normalized.slice(0, 117).trimEnd()}...`;
};

const defaultResolvePreview = (
  store: ReferenceWorkspaceStore,
  request: ReferencePreviewRequest
): ReferencePreviewResult => {
  const target = store.getDocument(request.ref);
  if (!target) return { kind: 'unavailable' };

  if (request.blockId) {
    const foundBlock = findBlockAcrossRoots(target.document, request.blockId);
    if (foundBlock === 'deleted') return { kind: 'unavailable' };
    const listedBlock = foundBlock
      ? undefined
      : target.blocks?.find((b) => b.id === request.blockId);
    const rawExcerpt = foundBlock
      ? readNodeReadableText(foundBlock, store).replace(/\s+/g, ' ').trim()
      : (listedBlock?.text ?? '');
    if (!rawExcerpt) return { kind: 'unavailable' };
    const excerpt =
      rawExcerpt.length <= 120
        ? rawExcerpt
        : `${rawExcerpt.slice(0, 117).trimEnd()}...`;
    return {
      excerpt,
      kind: 'loaded',
      revision: target.revision,
      title: target.title,
    };
  }

  const excerpt = extractBlockSnippet(
    target.document,
    request.root ?? 'main',
    undefined,
    store
  );

  return {
    excerpt: excerpt || 'Empty document',
    kind: 'loaded',
    revision: target.revision,
    title: target.title,
  };
};

type HoverPreviewState =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{ kind: 'loading' }>
  | Readonly<{ kind: 'error'; message: string }>
  | ReferencePreviewResult;

type ReferenceElementNode = ElementNode &
  Readonly<{
    alias?: string;
    blockId?: string;
    label?: string;
    quote?: string;
    ref: string;
    revision?: string;
    root?: string;
  }>;

export function ReferenceElement(
  props: EditorElementProps<ReferenceElementNode>
) {
  const { element, nodeKey } = props;
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const mounted = useMounted();
  const workspace = React.useContext(ReferenceWorkspaceContext);
  const liveTarget = useWorkspaceDocument(workspace?.store, element.ref);
  const blockDisplaySuffix = React.useMemo(() => {
    if (!element.blockId) return undefined;
    const listedLabel = liveTarget?.blocks?.find(
      (b) => b.id === element.blockId
    )?.label;
    if (listedLabel) return listedLabel;
    if (element.label) {
      const hashIndex = element.label.indexOf(' # ');
      if (hashIndex !== -1) {
        return element.label.slice(hashIndex + 3);
      }
    }
    return undefined;
  }, [element.blockId, element.label, liveTarget?.blocks]);

  const displayLabel =
    element.alias ??
    (liveTarget?.title
      ? blockDisplaySuffix
        ? `${liveTarget.title} # ${blockDisplaySuffix}`
        : liveTarget.title
      : undefined) ??
    element.label ??
    element.ref;

  const drift: ReferenceDriftResult = React.useMemo(() => {
    if (!element.revision && !element.quote) {
      return { status: 'unpinned' };
    }
    if (!liveTarget) {
      return { status: 'unavailable' };
    }
    return evaluateReferenceDrift(
      {
        blockId: element.blockId,
        quote: element.quote,
        ref: element.ref,
        revision: element.revision,
        root: element.root,
      },
      {
        document: liveTarget.document,
        revision: liveTarget.revision,
      }
    );
  }, [
    element.blockId,
    element.quote,
    element.ref,
    element.revision,
    element.root,
    liveTarget,
  ]);

  const isDrifted = drift.status === 'drifted';
  const [anchor, setAnchor] = React.useState<HTMLButtonElement | null>(null);
  const [openedBy, setOpenedBy] = React.useState<
    'hover' | 'keyboard' | 'pointer' | null
  >(null);
  const lastOpenedByRef = React.useRef<'hover' | 'keyboard' | 'pointer' | null>(
    null
  );
  React.useLayoutEffect(() => {
    if (openedBy !== null) {
      lastOpenedByRef.current = openedBy;
    }
  }, [openedBy]);
  const [prevReadOnly, setPrevReadOnly] = React.useState(readOnly);
  if (prevReadOnly !== readOnly) {
    setPrevReadOnly(readOnly);
    if (openedBy !== null) {
      setOpenedBy(null);
    }
  }

  const [resolvedPreview, setResolvedPreview] = React.useState<{
    key: string;
    state: HoverPreviewState;
  } | null>(null);
  const hoverTimerRef = React.useRef<ReturnType<typeof setTimeout>>(undefined);
  const requestIdRef = React.useRef(0);
  const abortRef = React.useRef<AbortController | null>(null);

  const open = openedBy !== null;
  const [prevOpen, setPrevOpen] = React.useState(open);
  const [openSession, setOpenSession] = React.useState(0);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open) {
      setOpenSession((count) => count + 1);
    }
  }

  const isCycle =
    (workspace?.depth ?? 0) >= 1 ||
    (Boolean(workspace?.ancestorDocIds.has(element.ref)) && !element.blockId);
  const previewKey = `${openSession}|${element.ref}|${element.root ?? ''}|${element.blockId ?? ''}|${workspace?.grantKey ?? ''}`;

  const preview: HoverPreviewState = !open
    ? { kind: 'idle' }
    : isCycle
      ? { kind: 'cycle', title: liveTarget?.title ?? displayLabel }
      : !workspace
        ? { kind: 'unavailable' }
        : resolvedPreview?.key === previewKey
          ? resolvedPreview.state
          : { kind: 'loading' };

  const cancelPreview = React.useCallback(() => {
    requestIdRef.current += 1;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  React.useEffect(() => {
    if (!open || isCycle || !workspace) {
      cancelPreview();
      return undefined;
    }

    cancelPreview();
    const requestId = requestIdRef.current;
    const controller = new AbortController();
    abortRef.current = controller;

    const request: ReferencePreviewRequest = {
      ...(element.blockId ? { blockId: element.blockId } : {}),
      ref: element.ref,
      ...(element.root ? { root: element.root } : {}),
    };

    const run = workspace.resolvePreview
      ? workspace.resolvePreview(request, controller.signal)
      : Promise.resolve(defaultResolvePreview(workspace.store, request));

    run
      .then((result) => {
        if (controller.signal.aborted || requestIdRef.current !== requestId) {
          return;
        }
        setResolvedPreview({ key: previewKey, state: result });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || requestIdRef.current !== requestId) {
          return;
        }
        setResolvedPreview({
          key: previewKey,
          state: {
            kind: 'error',
            message:
              error instanceof Error
                ? error.message
                : 'Could not load preview.',
          },
        });
      });

    return () => {
      controller.abort();
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      requestIdRef.current += 1;
    };
  }, [
    cancelPreview,
    element.blockId,
    element.ref,
    element.root,
    isCycle,
    open,
    previewKey,
    workspace,
  ]);

  useYieldFloatingToolbar(open);

  React.useEffect(
    () => () => {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
      cancelPreview();
    },
    [cancelPreview]
  );

  const clearHoverTimer = () => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = undefined;
    }
  };

  const scheduleOpen = () => {
    clearHoverTimer();
    hoverTimerRef.current = setTimeout(() => {
      setOpenedBy((current) => current ?? 'hover');
    }, HOVER_OPEN_DELAY);
  };

  const scheduleClose = () => {
    clearHoverTimer();
    hoverTimerRef.current = setTimeout(() => {
      setOpenedBy((current) => (current === 'hover' ? null : current));
    }, HOVER_CLOSE_DELAY);
  };

  const isMutationBlocked = useEditorSelector(
    (current) => !canEditNodeAt(current, nodeKey),
    { dependsOn: ['document'] }
  );

  const pinUpdatePatch = React.useMemo(() => {
    if (
      readOnly ||
      isMutationBlocked ||
      drift.status !== 'drifted' ||
      liveTarget === undefined
    ) {
      return null;
    }

    if (drift.reanchoredBlockId !== undefined) {
      return {
        blockId: drift.reanchoredBlockId,
        ...(drift.currentRevision ? { revision: drift.currentRevision } : {}),
      };
    }

    if (drift.reason === 'revision-changed') {
      return drift.currentRevision ? { revision: drift.currentRevision } : null;
    }

    if (
      drift.reason === 'quote-changed' &&
      element.blockId !== undefined &&
      typeof drift.liveText === 'string' &&
      drift.liveText.trim().length > 0 &&
      !drift.liveText.includes('\0')
    ) {
      return {
        quote: drift.liveText.replace(/\r\n?/g, '\n'),
        ...(drift.currentRevision ? { revision: drift.currentRevision } : {}),
      };
    }

    return null;
  }, [drift, element.blockId, isMutationBlocked, liveTarget, readOnly]);

  const canUpdatePin = pinUpdatePatch !== null;

  const handleUpdatePin = () => {
    if (!pinUpdatePatch) return;
    editor.update((tx) => {
      setProps(tx, nodeKey, pinUpdatePatch);
    });
  };

  const leaf = element.children[0];
  const isBold = element.bold === true || leaf?.bold === true;
  const isItalic = element.italic === true || leaf?.italic === true;
  const hasUnderline = element.underline === true || leaf?.underline === true;
  const hasStrikethrough =
    element.strikethrough === true || leaf?.strikethrough === true;

  return (
    <EditorElement
      {...props}
      as="span"
      className={cn(
        'group/selected inline-block align-baseline',
        inlineSuggestionVariants()
      )}
      contentEditable={false}
      data-editor-value={displayLabel}
      data-slot="reference"
      data-state={isDrifted ? 'drifted' : 'current'}
      draggable={!readOnly}
    >
      {mounted && usesAppleDOMHotkeys() ? props.children : null}
      <FloatingPopover
        insideElement={anchor}
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setOpenedBy(null);
          }
        }}
      >
        <FloatingPopoverAnchor
          element={
            <button
              ref={setAnchor}
              aria-expanded={open}
              aria-haspopup="dialog"
              className={cn(
                'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 align-baseline font-medium text-sm transition-colors in-data-[editor-focused=true]:group-data-[editor-selection-mode~=text]/selected:ring-2 in-data-[editor-focused=true]:group-data-[editor-selection-mode~=text]/selected:ring-ring',
                isDrifted
                  ? 'border-amber-500/60 bg-amber-500/10 text-amber-900 dark:text-amber-200'
                  : 'border-border bg-muted/70 text-foreground hover:bg-muted',
                isBold && 'font-bold',
                isItalic && 'italic',
                hasUnderline && hasStrikethrough
                  ? '[text-decoration-line:underline_line-through]'
                  : cn(
                      hasUnderline && 'underline',
                      hasStrikethrough && 'line-through'
                    )
              )}
              data-slot="reference-trigger"
              type="button"
              onClick={(event) => {
                event.preventDefault();
                clearHoverTimer();
                if ((event.metaKey || event.ctrlKey) && workspace?.onNavigate) {
                  workspace.onNavigate(element.ref, element.blockId);
                  return;
                }
                setOpenedBy((current) =>
                  current === 'pointer' ? null : 'pointer'
                );
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  clearHoverTimer();
                  setOpenedBy('keyboard');
                } else if (event.key === 'Escape' && open) {
                  event.preventDefault();
                  clearHoverTimer();
                  setOpenedBy(null);
                  focusEditor(editor);
                }
              }}
              onMouseEnter={scheduleOpen}
              onMouseLeave={scheduleClose}
            >
              <span>{displayLabel}</span>
              {isDrifted && (
                <span
                  className="rounded bg-amber-500/20 px-1 text-[10px] font-semibold tracking-wide uppercase"
                  data-slot="reference-drift-badge"
                >
                  Drifted
                </span>
              )}
            </button>
          }
        />

        <FloatingPopoverContent
          className="z-50 w-80 rounded-lg border bg-popover p-3.5 text-popover-foreground shadow-md"
          data-slot="reference-preview-card"
          sideOffset={6}
          onEscapeKeyDown={(event) => {
            event.preventDefault();
            clearHoverTimer();
            setOpenedBy(null);
            focusEditor(editor);
          }}
          onFinalFocus={(event) => {
            if (lastOpenedByRef.current === 'hover') {
              event.preventDefault();
            }
          }}
          onInitialFocus={(event) => {
            if (openedBy === 'hover') {
              event.preventDefault();
            }
          }}
          onMouseEnter={() => {
            if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
          }}
          onMouseLeave={scheduleClose}
        >
          {preview.kind === 'loading' && (
            <p className="text-xs text-muted-foreground" role="status">
              Loading preview...
            </p>
          )}
          {preview.kind === 'unavailable' && (
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">
                Source preview unavailable.
              </p>
              {isDrifted && canUpdatePin && (
                <div className="flex items-center justify-end gap-2 pt-1">
                  <Button size="sm" variant="outline" onClick={handleUpdatePin}>
                    Update pin
                  </Button>
                </div>
              )}
            </div>
          )}
          {preview.kind === 'error' && (
            <p className="text-xs text-destructive" role="alert">
              {preview.message}
            </p>
          )}
          {preview.kind === 'cycle' && (
            <div className="space-y-1">
              <div className="text-xs font-medium">
                {preview.title ?? displayLabel}
              </div>
              <p className="text-xs text-muted-foreground">
                Nested transclusion paused to avoid circular embedding.
              </p>
            </div>
          )}
          {preview.kind === 'loaded' && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="truncate text-xs font-semibold">
                  {preview.title}
                </div>
                {preview.revision && (
                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                    {preview.revision}
                  </span>
                )}
              </div>
              <p
                className="line-clamp-4 rounded bg-muted/50 p-2 text-xs leading-relaxed"
                data-slot="reference-preview-excerpt"
              >
                {preview.excerpt}
              </p>
              {isDrifted && (
                <div
                  className="space-y-1 rounded border border-amber-500/40 bg-amber-500/10 p-2 text-xs"
                  data-slot="reference-drift-details"
                >
                  <div className="font-medium text-amber-900 dark:text-amber-200">
                    {DRIFT_REASON_LABELS[drift.reason] ??
                      'Cited source changed'}
                  </div>
                  {drift.pinnedQuote && (
                    <div className="text-muted-foreground">
                      Pinned: &ldquo;{drift.pinnedQuote}&rdquo;
                    </div>
                  )}
                </div>
              )}
              {(canUpdatePin || workspace?.onNavigate) && (
                <div className="flex items-center justify-end gap-2 pt-1">
                  {canUpdatePin && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={handleUpdatePin}
                    >
                      Update pin
                    </Button>
                  )}
                  {workspace?.onNavigate && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setOpenedBy(null);
                        workspace.onNavigate?.(element.ref, element.blockId);
                      }}
                    >
                      Open source
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}
        </FloatingPopoverContent>
      </FloatingPopover>
      {mounted && usesAppleDOMHotkeys() ? null : props.children}
    </EditorElement>
  );
}

export function ReferenceCombobox({ mounted }: SlotProps) {
  const editableRef = React.useMemo(
    () => ({
      current:
        typeof HTMLDivElement !== 'undefined' &&
        mounted?.host instanceof HTMLDivElement
          ? mounted.host
          : null,
    }),
    [mounted]
  );
  return (
    <InlineCombobox
      editableRef={editableRef}
      maxQueryLength={COMBOBOX_MAX_QUERY_LENGTH}
      trigger="[["
      triggerPreviousCharPattern={null}
    >
      <ReferenceComboboxContent />
    </InlineCombobox>
  );
}

type ReferenceOption = Readonly<{
  blockId?: string;
  blockLabel?: string;
  docTitle: string;
  group?: string;
  insertLabel: string;
  key: string;
  keywords?: readonly string[];
  label: string;
  quote?: string;
  ref: string;
  revision?: string;
}>;

function ReferenceComboboxContent() {
  const rawQuery = useInlineComboboxQuery();
  const workspace = React.useContext(ReferenceWorkspaceContext);
  const workspaceDocs = useWorkspaceDocuments(workspace?.store);
  const activeBlockId = useEditorSelector(
    (current) => {
      const selRange = rangeOf(selectionOf(current));
      if (!selRange) return undefined;
      const blk = blocksOf(current, ends(selRange).root).find(
        (b) => selRange.anchor.pos >= b.at && selRange.anchor.pos <= b.end + 1
      );
      if (!blk) return undefined;
      return typeof blk.node.id === 'string' ? blk.node.id : undefined;
    },
    { dependsOn: ['selection'] }
  );

  const pipeIndex = rawQuery.indexOf('|');
  const searchQuery =
    pipeIndex === -1 ? rawQuery : rawQuery.slice(0, pipeIndex);
  const explicitAlias =
    pipeIndex === -1 ? undefined : rawQuery.slice(pipeIndex + 1).trim();

  const options = React.useMemo<readonly ReferenceOption[]>(() => {
    if (!workspace) return [];
    const items: ReferenceOption[] = [];
    for (const doc of workspaceDocs) {
      const trimmedTitle = doc.title.trim();
      items.push({
        docTitle: doc.title,
        insertLabel: doc.title,
        key: `doc:${doc.id}`,
        label: doc.title,
        ref: doc.id,
        revision: doc.revision,
      });
      if (doc.blocks) {
        for (const block of doc.blocks) {
          const trimmedText = block.text.trim();
          const trimmedBlockLabel = block.label.trim();
          if (
            !trimmedBlockLabel ||
            trimmedBlockLabel === trimmedTitle ||
            trimmedText === trimmedTitle ||
            (doc.id === workspace.currentDocumentId &&
              activeBlockId !== undefined &&
              block.id === activeBlockId)
          ) {
            continue;
          }
          const fullLabel = `${doc.title} # ${trimmedBlockLabel}`;
          items.push({
            blockId: block.id,
            blockLabel: trimmedBlockLabel,
            docTitle: doc.title,
            group: doc.title,
            insertLabel: fullLabel,
            key: `block:${doc.id}#${block.id}`,
            keywords: [`${doc.title} ${trimmedBlockLabel}`, fullLabel],
            label: trimmedBlockLabel,
            quote: trimmedText || undefined,
            ref: doc.id,
            revision: doc.revision,
          });
        }
      }
    }
    return items;
  }, [activeBlockId, workspace, workspaceDocs]);

  const ranked = rankOptions(options, searchQuery);
  const isSearching = searchQuery.trim().length > 0;
  const docItems = isSearching ? [] : ranked.filter((item) => !item.blockId);
  const blockItems = isSearching
    ? []
    : ranked.filter((item) => Boolean(item.blockId));

  const buildInsertPayload = (item: ReferenceOption) => ({
    ...(explicitAlias ? { alias: explicitAlias } : {}),
    ...(item.blockId ? { blockId: item.blockId } : {}),
    label: item.insertLabel,
    ...(item.quote ? { quote: item.quote } : {}),
    ref: item.ref,
    ...(item.revision ? { revision: item.revision } : {}),
  });

  const renderOption = (item: ReferenceOption) =>
    item.blockId ? (
      <InlineComboboxItem
        key={item.key}
        className="h-auto min-h-10 items-start px-2.5 py-2"
        onSelect={(tx) => {
          referenceInsert(tx, buildInsertPayload(item), {
            trailingSpace: true,
          });
        }}
      >
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-sm leading-snug font-medium">
            {item.blockLabel ?? item.label}
          </span>
          <span className="truncate text-xs leading-snug text-muted-foreground">
            {item.docTitle}
            {item.quote ? ` · ${item.quote}` : ''}
          </span>
        </div>
      </InlineComboboxItem>
    ) : (
      <InlineComboboxItem
        key={item.key}
        className="h-auto min-h-8 px-2.5 py-1.5"
        onSelect={(tx) => {
          referenceInsert(tx, buildInsertPayload(item), {
            trailingSpace: true,
          });
        }}
      >
        <span className="truncate text-sm font-medium">{item.label}</span>
      </InlineComboboxItem>
    );

  return (
    <InlineComboboxContent className="my-1.5 w-[360px] max-w-[90vw] p-1">
      <InlineComboboxEmpty>
        No matching documents or clauses
      </InlineComboboxEmpty>
      {isSearching ? (
        <InlineComboboxGroup className="space-y-0.5 py-1">
          {ranked.map(renderOption)}
        </InlineComboboxGroup>
      ) : (
        <>
          {docItems.length > 0 && (
            <InlineComboboxGroup className="space-y-0.5 py-1">
              <InlineComboboxGroupLabel className="mb-1">
                Documents
              </InlineComboboxGroupLabel>
              {docItems.map(renderOption)}
            </InlineComboboxGroup>
          )}
          {blockItems.length > 0 && (
            <InlineComboboxGroup className="space-y-1 py-1">
              <InlineComboboxGroupLabel className="mb-1">
                Clauses &amp; blocks
              </InlineComboboxGroupLabel>
              {blockItems.map(renderOption)}
            </InlineComboboxGroup>
          )}
        </>
      )}
    </InlineComboboxContent>
  );
}

export type BacklinkGroup = Readonly<{
  occurrences: ReadonlyArray<
    Readonly<{
      blockId?: string;
      count: number;
      snippet: string;
      sourceBlockId?: string;
      sourceRoot: string;
    }>
  >;
  sourceDocumentId: string;
  sourceTitle: string;
}>;

export type UnlinkedMention = Readonly<{
  matchEnd?: number;
  matchStart?: number;
  pathKey: string;
  snippet: string;
  sourceBlockId?: string;
  sourceDocumentId: string;
  sourceRoot: string;
  sourceTitle: string;
}>;

const MENTION_LEADING_CONTEXT = 18;
const MENTION_SNIPPET_LIMIT = 120;

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const buildTitleMatchPattern = (title: string): RegExp | null => {
  const trimmed = title.trim();
  if (trimmed.length < 2) return null;
  const escaped = escapeRegExp(trimmed);
  const startsWithWord = /^[\p{L}\p{N}_]/u.test(trimmed);
  const endsWithWord = /[\p{L}\p{N}_]$/u.test(trimmed);
  const prefix = startsWithWord ? '(^|[^\\p{L}\\p{N}_])' : '()';
  const suffix = endsWithWord ? '(?=$|[^\\p{L}\\p{N}_])' : '';
  return new RegExp(`${prefix}(${escaped})${suffix}`, 'iu');
};

const buildMentionSnippet = (
  text: string,
  matchStart: number,
  matchEnd: number
): { matchEnd: number; matchStart: number; snippet: string } => {
  let start = 0;
  if (matchStart > MENTION_LEADING_CONTEXT) {
    const rawStart = matchStart - MENTION_LEADING_CONTEXT;
    const nextSpace = text.indexOf(' ', rawStart);
    start =
      nextSpace !== -1 && nextSpace < matchStart ? nextSpace + 1 : rawStart;
  }

  const leadingEllipsis = start > 0 ? '…' : '';
  const body = text.slice(start);
  const adjustedStart = leadingEllipsis.length + (matchStart - start);
  const adjustedEnd = leadingEllipsis.length + (matchEnd - start);

  if (leadingEllipsis.length + body.length <= MENTION_SNIPPET_LIMIT) {
    return {
      matchEnd: adjustedEnd,
      matchStart: adjustedStart,
      snippet: `${leadingEllipsis}${body}`,
    };
  }

  const maxBody = Math.max(
    adjustedEnd - leadingEllipsis.length,
    MENTION_SNIPPET_LIMIT - leadingEllipsis.length - 1
  );
  return {
    matchEnd: adjustedEnd,
    matchStart: adjustedStart,
    snippet: `${leadingEllipsis}${body.slice(0, maxBody).trimEnd()}…`,
  };
};

export function BacklinksPanel({
  className,
  documentId,
  onLinkMention,
  onNavigate,
}: {
  className?: string;
  documentId: string;
  onLinkMention?: (mention: UnlinkedMention) => void;
  onNavigate?: (sourceDocumentId: string, sourceBlockId?: string) => void;
}) {
  const workspace = React.useContext(ReferenceWorkspaceContext);
  const workspaceDocs = useWorkspaceDocuments(workspace?.store);
  const currentDoc = useWorkspaceDocument(workspace?.store, documentId);

  const { backlinks, unlinkedMentions } = React.useMemo(() => {
    if (!workspace || !currentDoc) {
      return {
        backlinks: [] as BacklinkGroup[],
        unlinkedMentions: [] as UnlinkedMention[],
      };
    }

    const groups: BacklinkGroup[] = [];
    const unlinked: UnlinkedMention[] = [];
    const titlePattern = buildTitleMatchPattern(currentDoc.title);

    for (const doc of workspaceDocs) {
      if (doc.id === documentId) continue;

      const refs = extractDocumentReferences(doc.document).filter(
        (entry) => entry.ref === documentId
      );

      if (refs.length > 0) {
        const occurrencesByKey = new Map<
          string,
          {
            blockId?: string;
            count: number;
            snippet: string;
            sourceBlockId?: string;
            sourceRoot: string;
          }
        >();

        for (let index = 0; index < refs.length; index += 1) {
          const entry = refs[index];
          const snippet = extractBlockSnippet(
            doc.document,
            entry.sourceRoot,
            entry.sourceBlockId,
            workspace.store
          );
          const key = entry.sourceBlockId
            ? `${entry.sourceRoot}:${entry.sourceBlockId}`
            : `${entry.sourceRoot}:snippet:${snippet || index}`;
          const existing = occurrencesByKey.get(key);
          if (existing) {
            existing.count += 1;
            if (!existing.blockId && entry.blockId) {
              existing.blockId = entry.blockId;
            }
          } else {
            occurrencesByKey.set(key, {
              ...(entry.blockId ? { blockId: entry.blockId } : {}),
              count: 1,
              snippet,
              ...(entry.sourceBlockId
                ? { sourceBlockId: entry.sourceBlockId }
                : {}),
              sourceRoot: entry.sourceRoot,
            });
          }
        }

        groups.push({
          occurrences: Array.from(occurrencesByKey.values()),
          sourceDocumentId: doc.id,
          sourceTitle: doc.title,
        });
      }

      if (titlePattern) {
        const linkedBlockKeys = new Set(
          refs
            .filter((entry) => entry.sourceBlockId)
            .map((entry) => `${entry.sourceRoot}:${entry.sourceBlockId}`)
        );
        const scanUnlinked = (
          nodes: readonly unknown[],
          sourceRoot: string,
          parentPath: readonly number[]
        ) => {
          for (let index = 0; index < nodes.length; index += 1) {
            const node = nodes[index];
            if (!node || typeof node !== 'object' || !('children' in node)) {
              continue;
            }
            if (hasAuthoredDeleteMark(node)) continue;
            const el = node as ElementNode & { id?: string };
            const path = [...parentPath, index];
            const hasBlockChildren =
              Array.isArray(el.children) &&
              el.children.some(
                (child) =>
                  child &&
                  typeof child === 'object' &&
                  'children' in child &&
                  (child as ElementNode).type !== CoreReferencePlugin.name &&
                  (child as ElementNode).type !== 'link' &&
                  (child as ElementNode).type !== 'a' &&
                  (child as ElementNode).type !== 'mention' &&
                  (child as ElementNode).type !== 'date' &&
                  (child as ElementNode).type !== 'footnoteReference' &&
                  (child as ElementNode).type !== 'inlineEquation' &&
                  (child as ElementNode).type !== 'kbd'
              );
            if (hasBlockChildren) {
              scanUnlinked(el.children, sourceRoot, path);
              continue;
            }
            if (el.id && linkedBlockKeys.has(`${sourceRoot}:${el.id}`)) {
              continue;
            }
            const text = readNodeReadableText(el, workspace.store)
              .replace(/\s+/g, ' ')
              .trim();
            const match = titlePattern.exec(text);
            if (match) {
              const matchStart = match.index + (match[1]?.length ?? 0);
              const matchEnd = matchStart + (match[2]?.length ?? 0);
              const excerpt = buildMentionSnippet(text, matchStart, matchEnd);
              unlinked.push({
                matchEnd: excerpt.matchEnd,
                matchStart: excerpt.matchStart,
                pathKey: path.join('.'),
                snippet: excerpt.snippet,
                ...(el.id ? { sourceBlockId: el.id } : {}),
                sourceDocumentId: doc.id,
                sourceRoot,
                sourceTitle: doc.title,
              });
            }
          }
        };

        scanUnlinked(doc.document.children, 'main', []);
        if (doc.document.roots) {
          for (const [rootName, rootNodes] of Object.entries(
            doc.document.roots
          )) {
            if (Array.isArray(rootNodes)) {
              scanUnlinked(rootNodes, rootName, []);
            }
          }
        }
      }
    }

    return { backlinks: groups, unlinkedMentions: unlinked };
  }, [currentDoc, documentId, workspace, workspaceDocs]);

  const navigate = onNavigate ?? workspace?.onNavigate;

  return (
    <aside
      aria-label="Backlinks"
      className={cn(
        'space-y-4 rounded-lg border bg-card p-3 text-card-foreground text-sm',
        className
      )}
      data-slot="backlinks-panel"
    >
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            Linked references
          </h3>
          <span
            className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs"
            data-slot="backlinks-count"
          >
            {backlinks.reduce((sum, g) => sum + g.occurrences.length, 0)}
          </span>
        </div>
        {backlinks.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No documents link to {currentDoc?.title ?? documentId} yet.
          </p>
        ) : (
          <ul className="space-y-2">
            {backlinks.map((group) => {
              const refCount = group.occurrences.reduce(
                (sum, occ) => sum + occ.count,
                0
              );
              return (
                <li
                  key={group.sourceDocumentId}
                  className="space-y-1 rounded-md border bg-background p-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      className="truncate text-left text-xs font-medium hover:underline"
                      type="button"
                      onClick={() => navigate?.(group.sourceDocumentId)}
                    >
                      {group.sourceTitle}
                    </button>
                    {refCount > 1 && (
                      <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground tabular-nums">
                        {refCount} refs
                      </span>
                    )}
                  </div>
                  {group.occurrences.map((occ, idx) => (
                    <button
                      key={`${group.sourceDocumentId}:${occ.sourceRoot}:${occ.sourceBlockId ?? ''}:${idx}`}
                      className="line-clamp-3 w-full text-left text-xs text-muted-foreground hover:text-foreground"
                      type="button"
                      onClick={() =>
                        navigate?.(group.sourceDocumentId, occ.sourceBlockId)
                      }
                    >
                      {occ.snippet}
                    </button>
                  ))}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="space-y-2 border-t pt-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            Unlinked mentions
          </h3>
          <span
            className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs"
            data-slot="unlinked-mentions-count"
          >
            {unlinkedMentions.length}
          </span>
        </div>
        {unlinkedMentions.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No unlinked mentions found.
          </p>
        ) : (
          <ul className="space-y-2">
            {unlinkedMentions.map((item) => (
              <li
                key={`${item.sourceDocumentId}:${item.sourceRoot}:${item.pathKey}`}
                className="flex items-start justify-between gap-2 rounded-md border bg-background p-2"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="text-xs font-medium">{item.sourceTitle}</div>
                  <p className="line-clamp-3 text-xs text-muted-foreground">
                    {item.matchStart !== undefined &&
                    item.matchEnd !== undefined &&
                    item.matchEnd > item.matchStart ? (
                      <>
                        {item.snippet.slice(0, item.matchStart)}
                        <mark className="rounded-xs bg-muted px-0.5 font-medium text-foreground">
                          {item.snippet.slice(item.matchStart, item.matchEnd)}
                        </mark>
                        {item.snippet.slice(item.matchEnd)}
                      </>
                    ) : (
                      item.snippet
                    )}
                  </p>
                </div>
                {onLinkMention && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => onLinkMention(item)}
                  >
                    Link
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}

export const ReferenceKit = [
  ReferencePlugin,
  nodeView({
    component: ReferenceElement,
    type: ReferencePlugin.key,
  }),
  slotView('afterEditable', ReferenceCombobox),
];
