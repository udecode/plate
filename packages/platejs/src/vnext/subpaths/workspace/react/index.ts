import React, {
  createContext,
  type HTMLAttributes,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import type { Editor, Range } from '../../../core';
import type {
  DocHandleSnapshot,
  DocId,
  DocSummary,
  DocUrl,
  ShapeSpec,
  Workspace,
  WorkspaceGraphReader,
  WorkspaceOpenOptions,
  WorkspaceShapeSnapshot,
  WorkspaceShapeSubscription,
} from '../../../workspace';
import type {
  MultiBuffer,
  MultiBufferExcerpt,
  MultiBufferSnapshot,
} from '../../../workspace/multibuffer';
import type {
  WorkspaceTransclusionController,
  WorkspaceTransclusionHost,
  WorkspaceTransclusionSnapshot,
} from '../../../workspace/transclusion';

export const DEFAULT_WORKSPACE_TREE_DND_ATTRIBUTES = Object.freeze({
  'data-workspace-tree-dnd': 'true',
});

export const WORKSPACE_LOADING_EDITOR_ID = '__workspace_loading__';

const WorkspaceContext = createContext<Workspace | null>(null);
const WorkspaceTransclusionHostContext =
  createContext<WorkspaceTransclusionHost | null>(null);

export function WorkspaceProvider<TEditor = Editor>({
  children,
  transclusionHost,
  workspace,
}: {
  readonly children?: ReactNode;
  readonly transclusionHost?: WorkspaceTransclusionHost | null;
  readonly workspace: Workspace<TEditor>;
}): ReactElement {
  const inner =
    transclusionHost !== undefined
      ? React.createElement(
          WorkspaceTransclusionHostContext.Provider,
          { value: transclusionHost },
          children
        )
      : children;
  return React.createElement(
    WorkspaceContext.Provider,
    { value: workspace as unknown as Workspace },
    inner
  );
}

export function useWorkspace(): Workspace {
  const workspace = useContext(WorkspaceContext);
  if (!workspace) {
    throw new Error(
      'useWorkspace must be called inside a <WorkspaceProvider>.'
    );
  }
  return workspace;
}

const emptySubscribe = (_listener: () => void) => () => {};

export function useDocHandle<TEditor = Editor>(
  workspace: Workspace<TEditor>,
  idOrUrl: DocId | DocUrl | null | undefined,
  options?: Readonly<{
    autoOpen?: boolean;
    resolve?: WorkspaceOpenOptions['resolve'];
  }>
): DocHandleSnapshot<TEditor> | null {
  const handle = idOrUrl ? workspace.doc(idOrUrl) : null;
  const autoOpen = options?.autoOpen ?? false;
  const resolveOpt = options?.resolve;

  useEffect(() => {
    if (!autoOpen || !idOrUrl) return;
    void workspace.open(
      idOrUrl,
      resolveOpt ? { resolve: resolveOpt } : undefined
    );
  }, [autoOpen, idOrUrl, resolveOpt, workspace]);

  const subscribe = useCallback(
    (onChange: () => void) =>
      handle ? handle.subscribe(onChange) : emptySubscribe(onChange),
    [handle]
  );
  const getSnapshot = useCallback(
    () => (handle ? handle.snapshot() : null),
    [handle]
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useWorkspaceGraph<TEditor = Editor>(
  workspace: Workspace<TEditor>
): WorkspaceGraphReader {
  const subscribe = useCallback(
    (onChange: () => void) => workspace.subscribe(onChange),
    [workspace]
  );
  const getSnapshot = useCallback(() => workspace.revision(), [workspace]);
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return workspace.graph;
}

const EMPTY_SHAPE_DOCS: readonly DocSummary[] = Object.freeze([]);
const INITIAL_SHAPE_SNAPSHOT: WorkspaceShapeSnapshot = Object.freeze({
  cursor: null,
  docs: EMPTY_SHAPE_DOCS,
  status: 'connecting' as const,
});

export function useWorkspaceShape<TEditor = Editor>(
  workspace: Workspace<TEditor>,
  spec: ShapeSpec
): WorkspaceShapeSnapshot {
  const subRef = useRef<WorkspaceShapeSubscription | null>(null);
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      const sub = workspace.subscribeShape(spec);
      subRef.current = sub;
      const unsubscribe = sub.subscribe(onStoreChange);
      onStoreChange();
      return () => {
        unsubscribe();
        if (subRef.current === sub) {
          subRef.current = null;
        }
        sub.close();
      };
    },
    [spec, workspace]
  );
  const getSnapshot = useCallback(
    () => subRef.current?.snapshot() ?? INITIAL_SHAPE_SNAPSHOT,
    []
  );
  const getServerSnapshot = useCallback(() => INITIAL_SHAPE_SNAPSHOT, []);
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

export function WorkspaceEditorShell({
  children,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement>): ReactElement {
  return React.createElement(
    'div',
    { ...props, className, 'data-workspace-editor-shell': 'true' },
    children
  );
}

export function WorkspacePlaceholderPlate({
  children,
}: {
  readonly children?: ReactNode;
}): ReactElement {
  return React.createElement(
    'div',
    { 'data-workspace-placeholder': 'true' },
    children
  );
}

export function WorkspaceReadOnlyPlate({
  children,
}: {
  readonly children?: ReactNode;
}): ReactElement {
  return React.createElement(
    'div',
    { 'data-workspace-readonly': 'true' },
    children
  );
}

export function WorkspaceAuthoredAccessSync(): null {
  return null;
}

export function WorkspaceHistoryBridge(): null {
  return null;
}

export function WorkspaceRoomEventsBridge(): null {
  return null;
}

export interface MultiBufferDecorationOptions {
  readonly cursorAttributes?: Readonly<Record<string, unknown>>;
  readonly id?: string;
  readonly renderCursor?: (range: Range, index: number) => ReactNode;
  readonly renderExcerptFooter?: (excerpt: MultiBufferExcerpt) => ReactNode;
  readonly renderExcerptHeader?: (excerpt: MultiBufferExcerpt) => ReactNode;
  readonly selectionAttributes?: Readonly<Record<string, unknown>>;
}

export interface MultiBufferDecorationItem {
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly blockIndex: number;
  readonly excerpt: MultiBufferExcerpt;
  readonly kind: 'footer' | 'header';
  readonly rendered?: ReactNode;
}

export function createMultiBufferDecorationSource<TCompositeEditor = Editor>(
  multiBuffer: MultiBuffer<TCompositeEditor>,
  options: MultiBufferDecorationOptions = {}
) {
  const buildDecorations = (): readonly MultiBufferDecorationItem[] => {
    const excerpts = multiBuffer.excerpts();
    const out: MultiBufferDecorationItem[] = [];
    for (const excerpt of excerpts) {
      if (options.renderExcerptHeader) {
        out.push({
          attributes: {
            'data-multibuffer-excerpt': excerpt.id,
            'data-multibuffer-slot': 'header',
            ...options.selectionAttributes,
          },
          blockIndex: excerpt.startBlockIndex,
          excerpt,
          kind: 'header',
          rendered: options.renderExcerptHeader(excerpt),
        });
      }
      if (options.renderExcerptFooter) {
        out.push({
          attributes: {
            'data-multibuffer-excerpt': excerpt.id,
            'data-multibuffer-slot': 'footer',
            ...options.selectionAttributes,
          },
          blockIndex: Math.max(
            excerpt.startBlockIndex,
            excerpt.endBlockIndex - 1
          ),
          excerpt,
          kind: 'footer',
          rendered: options.renderExcerptFooter(excerpt),
        });
      }
    }
    return out;
  };

  return Object.freeze({
    getDecorations: buildDecorations,
    id: options.id ?? 'workspace-multibuffer',
    observe: ({ refresh }: { readonly refresh: (arg?: unknown) => void }) =>
      multiBuffer.subscribe(() => {
        refresh({ nodeKeys: 'all' });
      }),
    read: buildDecorations,
  });
}

export type MultiBufferAnchorTarget =
  | Readonly<{ id: string; kind: 'node-id' }>
  | Readonly<{ kind: 'node-path'; path: readonly number[] }>;

export function resolveMultiBufferAnchorTarget<TCompositeEditor = Editor>(
  multiBuffer: MultiBuffer<TCompositeEditor>,
  excerptId: string,
  target?: Readonly<{ blockId?: string; localBlockIndex?: number }>
): MultiBufferAnchorTarget | null {
  const compositeBlockIndex = multiBuffer.toCompositeBlockIndex(
    excerptId,
    target?.blockId ?? target?.localBlockIndex ?? 0
  );
  if (compositeBlockIndex === null) return null;
  const loc = multiBuffer.locateBlock(compositeBlockIndex);
  if (!loc) return null;
  return loc.compositeBlockId.length > 0
    ? { id: loc.compositeBlockId, kind: 'node-id' as const }
    : { kind: 'node-path' as const, path: [compositeBlockIndex] };
}

export interface WorkspaceSidebarStore {
  readonly getLeftSize: () => number;
  readonly getSnapshot: () => number;
  readonly setLeftSize: (next: number) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export function createWorkspaceSidebarStore(
  initialLeftSize = 260
): WorkspaceSidebarStore {
  let leftSize = initialLeftSize;
  const listeners = new Set<() => void>();
  return {
    getLeftSize: () => leftSize,
    getSnapshot: () => leftSize,
    setLeftSize: (next: number) => {
      const clamped = Math.max(160, Math.min(600, next));
      if (clamped === leftSize) return;
      leftSize = clamped;
      for (const listener of [...listeners]) {
        listener();
      }
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function useMultiBuffer<TCompositeEditor = Editor>(
  multiBuffer: MultiBuffer<TCompositeEditor>
): MultiBufferSnapshot {
  const subscribe = useCallback(
    (onChange: () => void) => multiBuffer.subscribe(onChange),
    [multiBuffer]
  );
  const getSnapshot = useCallback(() => multiBuffer.snapshot(), [multiBuffer]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useWorkspaceTransclusion(
  controller: WorkspaceTransclusionController
): WorkspaceTransclusionSnapshot {
  const subscribe = useCallback(
    (onChange: () => void) => controller.subscribe(onChange),
    [controller]
  );
  const getSnapshot = useCallback(() => controller.snapshot(), [controller]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useWorkspaceTransclusionHost(): WorkspaceTransclusionHost | null {
  return useContext(WorkspaceTransclusionHostContext);
}

export function useDocumentTitleBurst(
  onFlush?: (title: string) => void,
  delayMs = 250
) {
  const pendingRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onFlushRef = useRef(onFlush);
  useEffect(() => {
    onFlushRef.current = onFlush;
  }, [onFlush]);

  const flush = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (pendingRef.current !== null) {
      const next = pendingRef.current;
      pendingRef.current = null;
      onFlushRef.current?.(next);
    }
  }, []);

  const push = useCallback(
    (title: string) => {
      pendingRef.current = title;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        flush();
      }, delayMs);
    },
    [delayMs, flush]
  );

  useEffect(() => () => flush(), [flush]);

  return useMemo(() => ({ flush, push }), [flush, push]);
}

export function useWorkspaceActiveRowReveal(activeId?: string | null) {
  const rowRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (
      activeId &&
      rowRef.current &&
      typeof rowRef.current.scrollIntoView === 'function'
    ) {
      rowRef.current.scrollIntoView({ block: 'nearest' });
    }
  }, [activeId]);
  return rowRef;
}

export function useWorkspaceCollapsibleList(initialOpen = true) {
  const [open, setOpen] = useState(initialOpen);
  const toggle = useCallback(() => setOpen((v) => !v), []);
  return { open, setOpen, toggle };
}

export function useWorkspaceDefaultTemplate(
  initialTemplateId: string | null = null
) {
  const [templateId, setTemplateId] = useState<string | null>(
    initialTemplateId
  );
  return { setTemplateId, templateId };
}

export function useWorkspaceExport() {
  const [exporting, setExporting] = useState(false);
  const runExport = useCallback(
    async <T>(task: () => Promise<T>): Promise<T> => {
      setExporting(true);
      try {
        return await task();
      } finally {
        setExporting(false);
      }
    },
    []
  );
  return { exporting, runExport, setExporting };
}

const EMPTY_DOCUMENTS: readonly DocSummary[] = Object.freeze([]);

export function useWorkspaceHomeHub() {
  const ws = useContext(WorkspaceContext);
  const subscribe = useCallback(
    (onChange: () => void) =>
      ws ? ws.subscribe(onChange) : emptySubscribe(onChange),
    [ws]
  );
  const getRevision = useCallback(() => (ws ? ws.revision() : 0), [ws]);
  const revision = useSyncExternalStore(subscribe, getRevision, getRevision);
  const documents = useMemo(
    () => (ws ? ws.listDocuments() : EMPTY_DOCUMENTS),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- revision invalidates workspace doc list
    [ws, revision]
  );
  return { documents };
}

export function useWorkspaceHoverPeek() {
  const [docId, setDocId] = useState<string | null>(null);
  const clear = useCallback(() => setDocId(null), []);
  return { clear, docId, setDocId };
}

export function useWorkspaceInbox() {
  const ws = useContext(WorkspaceContext);
  const [items, setItems] = useState<readonly unknown[]>([]);
  const subscribe = useCallback(
    (onChange: () => void) =>
      ws ? ws.subscribe(onChange) : emptySubscribe(onChange),
    [ws]
  );
  const getRevision = useCallback(() => (ws ? ws.revision() : 0), [ws]);
  useSyncExternalStore(subscribe, getRevision, getRevision);
  return { items, setItems };
}

export function useWorkspacePanelResizeHandle(
  options?: Readonly<{
    initialWidth?: number;
    maxWidth?: number;
    minWidth?: number;
    onResize?: (width: number) => void;
  }>
) {
  const minWidth = options?.minWidth ?? 160;
  const maxWidth = options?.maxWidth ?? 600;
  const [width, setWidth] = useState(options?.initialWidth ?? 260);
  const [resizing, setResizing] = useState(false);
  const onResizeRef = useRef(options?.onResize);
  useEffect(() => {
    onResizeRef.current = options?.onResize;
  }, [options?.onResize]);

  const onPointerDown = useCallback(
    (event?: ReactPointerEvent<HTMLElement>) => {
      if (!event || typeof window === 'undefined') return;
      const startX = event.clientX;
      const startWidth = width;
      setResizing(true);

      const onMove = (moveEvent: PointerEvent) => {
        const next = Math.max(
          minWidth,
          Math.min(maxWidth, startWidth + (moveEvent.clientX - startX))
        );
        setWidth(next);
        onResizeRef.current?.(next);
      };
      const onUp = () => {
        setResizing(false);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [maxWidth, minWidth, width]
  );

  return { onPointerDown, resizing, width };
}

export function useWorkspacePreviewGuard(initialGuarded = false) {
  const [guarded, setGuarded] = useState(initialGuarded);
  return { guarded, setGuarded };
}

export function useWorkspaceRemoteHydration() {
  const ws = useContext(WorkspaceContext);
  const subscribe = useCallback(
    (onChange: () => void) =>
      ws ? ws.subscribe(onChange) : emptySubscribe(onChange),
    [ws]
  );
  const getRevision = useCallback(() => (ws ? ws.revision() : 0), [ws]);
  const revision = useSyncExternalStore(subscribe, getRevision, getRevision);
  return { hydrated: ws === null || revision >= 0 };
}

export function useWorkspaceSheetEscape(onClose?: () => void) {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onCloseRef.current?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);
}

export function useWorkspaceSidebarRow(
  docId?: string | null,
  activeDocId?: string | null
) {
  return useMemo(
    () => ({ active: Boolean(docId && activeDocId && docId === activeDocId) }),
    [activeDocId, docId]
  );
}

export function useWorkspaceSortableListDnd() {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  return { draggingId, setDraggingId };
}

export function useWorkspaceTemplateGallery(
  initialTemplates: readonly unknown[] = []
) {
  const [templates, setTemplates] =
    useState<readonly unknown[]>(initialTemplates);
  return { setTemplates, templates };
}

export function useWorkspaceTreeDnd() {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  return { draggingId, setDraggingId };
}
