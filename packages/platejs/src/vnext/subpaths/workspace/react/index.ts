import React, {
  createContext,
  type HTMLAttributes,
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
  DocUrl,
  ShapeSpec,
  Workspace,
  WorkspaceGraphReader,
  WorkspaceOpenOptions,
  WorkspaceShapeSnapshot,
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

export function WorkspaceProvider<TEditor = Editor>({
  children,
  workspace,
}: {
  readonly children?: ReactNode;
  readonly workspace: Workspace<TEditor>;
}): ReactElement {
  return React.createElement(
    WorkspaceContext.Provider,
    { value: workspace as unknown as Workspace },
    children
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

export function useDocHandle<TEditor = Editor>(
  workspace: Workspace<TEditor>,
  idOrUrl: DocId | DocUrl | null | undefined,
  _options?: Readonly<{
    autoOpen?: boolean;
    resolve?: WorkspaceOpenOptions['resolve'];
  }>
): DocHandleSnapshot<TEditor> | null {
  const handle = idOrUrl ? workspace.doc(idOrUrl) : null;
  const subscribe = useCallback(
    (onChange: () => void) => (handle ? handle.subscribe(onChange) : () => {}),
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

export function useWorkspaceShape<TEditor = Editor>(
  workspace: Workspace<TEditor>,
  spec: ShapeSpec
): WorkspaceShapeSnapshot {
  const sub = useMemo(() => workspace.subscribeShape(spec), [workspace, spec]);
  useEffect(() => () => sub.close(), [sub]);
  const subscribe = useCallback(
    (onChange: () => void) => sub.subscribe(onChange),
    [sub]
  );
  const getSnapshot = useCallback(() => sub.snapshot(), [sub]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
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

export function createMultiBufferDecorationSource<TCompositeEditor = Editor>(
  multiBuffer: MultiBuffer<TCompositeEditor>,
  options: MultiBufferDecorationOptions = {}
) {
  return Object.freeze({
    getDecorations: () => [],
    id: options.id ?? 'workspace-multibuffer',
    observe: ({ refresh }: { readonly refresh: (arg?: unknown) => void }) =>
      multiBuffer.subscribe(() => {
        refresh({ nodeKeys: 'all' });
      }),
    read: () => [],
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

export function createWorkspaceSidebarStore() {
  let leftSize = 260;
  return {
    getLeftSize: () => leftSize,
    setLeftSize: (next: number) => {
      leftSize = next;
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
  return useState<WorkspaceTransclusionHost | null>(null)[0];
}

export function useDocumentTitleBurst() {
  return useMemo(() => ({ flush: () => {}, push: (_title: string) => {} }), []);
}
export function useWorkspaceActiveRowReveal() {
  useRef(null);
}
export function useWorkspaceCollapsibleList() {
  const [open, setOpen] = useState(true);
  return { open, setOpen, toggle: () => setOpen((v) => !v) };
}
export function useWorkspaceDefaultTemplate() {
  return useMemo(() => ({ templateId: null as string | null }), []);
}
export function useWorkspaceExport() {
  return useMemo(() => ({ exporting: false }), []);
}
export function useWorkspaceHomeHub() {
  const ws = useContext(WorkspaceContext);
  return { documents: ws?.listDocuments() ?? [] };
}
export function useWorkspaceHoverPeek() {
  return useMemo(() => ({ docId: null as string | null }), []);
}
export function useWorkspaceInbox() {
  return useMemo(() => ({ items: [] as readonly unknown[] }), []);
}
export function useWorkspacePanelResizeHandle() {
  return useMemo(() => ({ onPointerDown: () => {} }), []);
}
export function useWorkspacePreviewGuard() {
  return useMemo(() => ({ guarded: false }), []);
}
export function useWorkspaceRemoteHydration() {
  return useMemo(() => ({ hydrated: true }), []);
}
export function useWorkspaceSheetEscape(_onClose?: () => void) {
  useRef(_onClose);
}
export function useWorkspaceSidebarRow() {
  return useMemo(() => ({ active: false }), []);
}
export function useWorkspaceSortableListDnd() {
  return useMemo(() => ({ draggingId: null as string | null }), []);
}
export function useWorkspaceTemplateGallery() {
  return useMemo(() => ({ templates: [] as readonly unknown[] }), []);
}
export function useWorkspaceTreeDnd() {
  return useMemo(() => ({ draggingId: null as string | null }), []);
}
