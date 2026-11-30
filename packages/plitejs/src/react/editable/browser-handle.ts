import {
  type Anchor,
  DocumentChange,
  type EditorDocumentValue,
  type EditorUpdatePolicyFor,
  type JsonEditorValue,
  type Path,
  type Point,
  type Range,
  RangeApi,
  type NodeKey,
  type Selection as EditorSelection,
} from '../..';
import { reconcileRootChangeWithoutIdMutation } from '../../core/change/builder';
import { documentChangeBetween } from '../../core/change/document-change';
import { getEditorSchema } from '../../core/editor-runtime';
import { keepElementIds } from '../../core/element-id';
import { deriveValue } from '../../core/record-store';
import {
  getPlacementGeneration,
  setShownSelectionAsView,
} from '../../core/view-carets';
import { getSelection, isDOMElement, isDOMText } from '../../dom';
import type { DOMPhaseScheduler } from '../../dom/internal';
import {
  focusEditableElement,
  resolveWrittenDOMRange,
} from '../../dom/plugin/dom-editor';
import { canWriteDOMSelection } from '../../dom/plugin/dom-root-runtime';
import {
  BROWSER_HANDLE_KEY,
  type BrowserHandleRead,
} from '../../internal/browser-protocol';
import { readNamedRootChildren } from '../../internal/root-location';
import type { EditableViewportScrollAlign } from '../components/editable';
import {
  didSyncTextPathToDOM,
  getPliteNodeElementByPath,
} from '../hooks/use-plite-node-ref';
import { ReactEditor, type ReactRuntimeEditor } from '../plugin/react-editor';
import {
  createPliteViewBoundaryGraph,
  type PliteViewBoundaryGraphNodeInput,
  type PliteViewBoundaryPoint,
} from '../view-boundary-graph';
import {
  createPliteViewSelection,
  readPliteViewSelection,
  writePliteViewSelection,
} from '../view-selection';
import {
  type EditableDOMRuntime,
  getMountedEditableDOMRuntime,
} from './editable-dom-runtime';
import {
  beginEditableEventFrame,
  type EditableCommand,
  type EditableKernelTraceEntry,
  clearEditableKernelTrace,
  getEditableKernelTrace,
  recordEditableKernelTrace,
} from './editing-kernel';
import type { ExternalTextRuntime } from './external-text-runtime';
import {
  beginEditableNativeSelectionImport,
  beginEditableSelectionUpdate,
  endEditableSelectionUpdate,
  getActiveTextInputRepairEcho,
  getModelOwnedTextInputGuard,
  getModelSelectionPreference,
  getSelectionChangeOrigin,
  getSelectionSource,
  isModelSelectionPreferred,
  isPendingDOMSelectionImportFresh,
  setEditableSelectionOrigin,
} from './input-state';
import type { EditableInputController } from './input-state';
import {
  applyEditableCommand,
  shouldForceRenderAfterModelOwnedHistory,
} from './mutation-controller';
import { getProjectedNativeAffordanceMatrix } from './projected-native-affordance';
import {
  deleteSlice as editorDeleteSlice,
  getLastCommit as editorGetLastCommit,
  getPathByNodeKey as editorGetPathByNodeKey,
  getNodeKey as editorGetNodeKey,
  getSelection as editorGetSelection,
  getEditorRuntimeOwner,
  getEditorSelectionRoot,
  getInternalDocumentChangeRootKeys,
  getSelectionDOMRange,
  getSnapshot as editorGetSnapshot,
  insertText as editorInsertText,
  string as editorString,
  toInternalRoot,
} from './runtime-editor-api';
import { readRuntimeText } from './runtime-live-state';
import { readRuntimeSelection } from './runtime-selection-state';
import {
  executeEditableSelectionImport,
  isEditableModelSelectionPreferred,
  setEditableModelSelectionPreference,
} from './selection-controller';
import { syncEditableDOMSelectionToEditor } from './selection-export';
import { syncEditorSelectionFromDOM } from './selection-import';

export type PliteBrowserHandle = {
  applyChange: (
    change: ReturnType<DocumentChange['toJSON']>,
    policy?: EditorUpdatePolicyFor<ReactRuntimeEditor>
  ) => void;
  applyValueChange: (
    value: JsonEditorValue,
    policy?: EditorUpdatePolicyFor<ReactRuntimeEditor>
  ) => void;
  createRangeAnchor: (
    selection: Range,
    association?: 'forward' | 'backward' | 'outward' | 'inward'
  ) => string;
  deleteBackward: () => void;
  deleteForward: () => void;
  deleteSlice: () => void;
  deleteTextAt: (
    range: Range,
    policy?: EditorUpdatePolicyFor<ReactRuntimeEditor>
  ) => void;
  clearKernelTrace: () => void;
  clearSettledPendingNativeTextInputRepair: () => boolean;
  focus: () => void;
  getKernelTrace: () => readonly EditableKernelTraceEntry[];
  getHistory: () => unknown;
  getInputState: () => unknown;
  getExternalTextMetrics: () => ReturnType<
    ExternalTextRuntime['metrics']
  > | null;
  getLastCommit: () => unknown;
  getLastPasteVersion: () => number | null;
  getBlockText: (index: number) => string | null;
  getBlockTexts: () => string[];
  getDOMSelection: () => Range | null;
  getDOMPhaseSchedulerDiagnostics: () => ReturnType<
    DOMPhaseScheduler['diagnostics']
  > | null;
  getElementByPath: (path: Path) => HTMLElement | null;
  getPathByNodeKey: (nodeKey: NodeKey) => Path | null;
  getProjectedNativeAffordanceMatrix: () => unknown;
  getNodeKey: (path: Path) => NodeKey | null;
  resolveDOMPoint: (point: Point) => readonly [globalThis.Node, number] | null;
  getModelSelection: () => EditorSelection;
  getSelection: () => Range | null;
  getText: (path?: Path) => string;
  getValue: () => JsonEditorValue;
  getViewSelection: () => unknown;
  importDOMSelection: () => Range | null;
  insertBreak: () => void;
  insertData: (payload: {
    html?: string | null;
    fragment?: string | null;
    text?: string | null;
  }) => void;
  insertText: (text: string) => void;
  insertTextAt: (
    text: string,
    at: Point,
    policy?: EditorUpdatePolicyFor<ReactRuntimeEditor>
  ) => void;
  redo: () => void;
  resolveRangeAnchor: (id: string) => Range | null;
  selectAll: () => void;
  selectRange: (selection: Range) => void;
  setNativeDOMSelection: (selection: Range) => boolean;
  scrollPathIntoView: (
    path: Path,
    align?: EditableViewportScrollAlign
  ) => boolean;
  setViewSelection: (
    selection: {
      anchor: PliteViewBoundaryPoint;
      focus: PliteViewBoundaryPoint;
      graph: readonly PliteViewBoundaryGraphNodeInput[];
    } | null
  ) => void;
  undo: () => void;
  releaseRangeAnchor: (id: string) => Range | null;
};

export type PliteBrowserHandleElement = HTMLDivElement & {
  [BROWSER_HANDLE_KEY]?: PliteBrowserHandle;
};

type RefBox<T> = {
  current: T;
};

const cloneRange = (range: Range | null): Range | null =>
  range
    ? {
        anchor: { ...range.anchor, path: [...range.anchor.path] },
        focus: { ...range.focus, path: [...range.focus.path] },
      }
    : null;

const getPublicDocumentChangeRoots = (change: DocumentChange) => [
  ...getInternalDocumentChangeRootKeys(change).map((root) =>
    root === 'main' ? null : root
  ),
  ...change.createRoots,
  ...change.deleteRoots,
];

const lastPasteVersionByOwner = new WeakMap<object, number>();

const createBrowserHandleDataTransfer = ({
  html,
  fragment,
  text,
}: {
  html?: string | null;
  fragment?: string | null;
  text?: string | null;
}): DataTransfer => {
  const records = new Map<string, string>();

  if (html) {
    records.set('text/html', html);
  }
  if (text) {
    records.set('text/plain', text);
  }
  if (fragment) {
    records.set('application/x-editor-fragment', fragment);
  }

  return {
    clearData: (format?: string) => {
      if (format) {
        records.delete(format);
      } else {
        records.clear();
      }
    },
    dropEffect: 'none',
    effectAllowed: 'all',
    files: [] as unknown as FileList,
    getData: (format: string) => records.get(format) ?? '',
    get types() {
      return [...records.keys()];
    },
    items: [] as unknown as DataTransferItemList,
    setData: (format: string, value: string) => {
      records.set(format, value);
    },
    setDragImage: () => {},
  } as unknown as DataTransfer;
};

export const attachPliteBrowserHandle = ({
  browserHandleNextId,
  browserHandleRangeAnchors,
  domPhaseScheduler,
  editor,
  element,
  inputController,
  forceRender,
  flushPendingNativeTextInput,
  isViewportBackedSelection,
  dispatchHistory,
  scrollPathIntoView,
  setExplicitViewportBackedSelection,
}: {
  browserHandleNextId: RefBox<number>;
  browserHandleRangeAnchors: RefBox<Map<string, Anchor<Range>>>;
  domPhaseScheduler: DOMPhaseScheduler;
  editor: ReactRuntimeEditor;
  element: PliteBrowserHandleElement;
  inputController: EditableInputController;
  forceRender: () => void;
  flushPendingNativeTextInput?: () => void;
  isViewportBackedSelection: (selection: Range | null) => boolean;
  dispatchHistory: EditableDOMRuntime['dispatchHistory'];
  scrollPathIntoView?: (
    path: Path,
    align?: EditableViewportScrollAlign
  ) => boolean;
  setExplicitViewportBackedSelection: (nextValue: boolean) => void;
}) => {
  const getCurrentHandleElement = () => {
    if (element.isConnected) return element;

    return (
      (editor.api.dom.resolveDOMNode(
        editor
      ) as PliteBrowserHandleElement | null) ?? element
    );
  };

  const refocusHandleElement = () => {
    const focusHandleElement = () => {
      getCurrentHandleElement().focus({ preventScroll: true });
    };

    focusHandleElement();
    domPhaseScheduler.schedule(
      'dom-write',
      'focus-browser-handle-microtask',
      focusHandleElement,
      { timing: 'microtask' }
    );
    domPhaseScheduler.schedule(
      'dom-write',
      'focus-browser-handle-timeout',
      focusHandleElement,
      { timing: 'timeout' }
    );
  };
  const runCommand = (
    command: EditableCommand,
    { forceRenderAfter = true }: { forceRenderAfter?: boolean } = {}
  ) => {
    flushPendingNativeTextInput?.();
    setEditableModelSelectionPreference({
      inputController,
      preferModelSelection: true,
      reason: 'browser-handle',
      selectionSource: 'model-owned',
    });
    const selectionUpdateVersion = beginEditableSelectionUpdate(
      inputController.state,
      'browser-handle'
    );

    const selectionBefore = readRuntimeSelection(editor);
    beginEditableEventFrame(editor, {
      eventFamily: 'repair',
      focusOwner: 'editor',
      inputIntent: null,
      modelSelectionBefore: selectionBefore,
      selectionSource: 'model-owned',
      targetOwner: 'editor',
    });

    applyEditableCommand({
      command,
      editor,
      element: getCurrentHandleElement(),
    });
    const selectionAfter = readRuntimeSelection(editor);
    const viewportBackedSelection = isViewportBackedSelection(
      getSelectionDOMRange(editor, selectionAfter)
    );

    if (viewportBackedSelection) {
      setEditableModelSelectionPreference({
        inputController,
        preferModelSelection: true,
        reason: 'viewport-backed',
        selectionSource: 'viewport-backed',
      });
    }
    setExplicitViewportBackedSelection(viewportBackedSelection);
    refocusHandleElement();
    syncEditableDOMSelectionToEditor({
      editor,
      editorElement: getCurrentHandleElement(),
      options: { forceModelExport: true },
      scrollSelectionIntoView: () => {},
      viewportBackedSelection,
      state: inputController.state,
    });
    recordEditableKernelTrace({
      editor,
      trace: {
        command,
        eventFamily: 'repair',
        intent: null,
        nativeAllowed: false,
        ownership: 'model-owned',
        repair: null,
        selectionChangeOrigin: 'browser-handle',
        selectionAfter,
        selectionBefore,
        selectionSource: viewportBackedSelection
          ? 'viewport-backed'
          : 'model-owned',
        stateAfter: 'model-owned',
        stateBefore: 'model-owned',
        targetOwner: 'editor',
      },
    });

    if (forceRenderAfter) {
      forceRender();
    }

    const clearBrowserHandleSelectionUpdate = () => {
      endEditableSelectionUpdate(inputController.state, selectionUpdateVersion);
    };

    domPhaseScheduler.schedule(
      'selection-repair',
      'clear-browser-handle-selection-update',
      clearBrowserHandleSelectionUpdate,
      { timing: 'timeout' }
    );
  };

  const runtimeOwner = getEditorRuntimeOwner(editor);
  const stopRecordingPastes = editor.subscribeCommit((commit) => {
    if (!commit.tags.includes('paste') || commit.changes.empty) return;
    lastPasteVersionByOwner.set(
      runtimeOwner,
      Math.max(lastPasteVersionByOwner.get(runtimeOwner) ?? 0, commit.version)
    );
  });

  const handle: PliteBrowserHandle & BrowserHandleRead = {
    applyChange: (change, policy) => {
      const documentChange = DocumentChange.fromJSON(change);

      if (policy) {
        editor.update(policy, (tx) => {
          tx.changes.apply(documentChange);
        });
      } else {
        editor.update((tx) => {
          tx.changes.apply(documentChange);
        });
      }
      forceRender();
    },
    applyValueChange: (value, policy) => {
      const current = editor.read.value();
      const stripKey = (node: unknown): unknown => {
        if (Array.isArray(node)) return node.map(stripKey);
        if (node && typeof node === 'object') {
          if ('text' in node) return node;
          const entries = Object.entries(node as Record<string, unknown>)
            .filter(([key]) => key !== 'id')
            .sort(([left], [right]) =>
              left < right ? -1 : left > right ? 1 : 0
            )
            .map(([key, entry]) => [
              key,
              key === 'children' ? stripKey(entry) : entry,
            ]);

          return Object.fromEntries(entries);
        }

        return node;
      };
      const usedIds = new Set<string>();
      const collectUsed = (nodes: readonly unknown[]) => {
        for (const node of nodes) {
          if (!node || typeof node !== 'object' || 'text' in node) continue;
          const record = node as Record<string, unknown>;

          if (typeof record.id === 'string') usedIds.add(record.id);
          if (Array.isArray(record.children)) collectUsed(record.children);
        }
      };

      collectUsed(value.children);
      if (value.roots) {
        for (const nodes of Object.values(value.roots)) collectUsed(nodes);
      }

      const byContent = new Map<string, string[]>();
      const indexCurrent = (nodes: readonly unknown[]) => {
        for (const node of nodes) {
          if (!node || typeof node !== 'object' || 'text' in node) continue;
          const record = node as Record<string, unknown>;

          if (typeof record.id === 'string' && !usedIds.has(record.id)) {
            const key = JSON.stringify(stripKey(record));
            const ids = byContent.get(key);

            if (ids) ids.push(record.id);
            else byContent.set(key, [record.id]);
          }
          if (Array.isArray(record.children)) indexCurrent(record.children);
        }
      };

      indexCurrent(current.children);
      if (current.roots) {
        for (const nodes of Object.values(current.roots)) indexCurrent(nodes);
      }

      const matchExact = (nodes: readonly unknown[]): unknown[] =>
        nodes.map((node) => {
          if (!node || typeof node !== 'object' || 'text' in node) return node;
          const record = node as Record<string, unknown>;
          const matchedChildren = Array.isArray(record.children)
            ? matchExact(record.children)
            : undefined;

          if (typeof record.id === 'string') {
            return matchedChildren
              ? { ...record, children: matchedChildren }
              : record;
          }
          const ids = byContent.get(JSON.stringify(stripKey(record)));
          const id = ids?.shift();

          if (id) usedIds.add(id);

          return {
            ...record,
            ...(id ? { id } : {}),
            ...(matchedChildren ? { children: matchedChildren } : {}),
          };
        });

      const exactChildren = matchExact(
        value.children
      ) as JsonEditorValue['children'];
      const inputRoots = value.roots
        ? Object.entries(value.roots).map(
            ([root, nodes]) => [root, matchExact(nodes)] as const
          )
        : [];
      const [children, ...roots] = keepElementIds(editor, [
        [current.children, exactChildren],
        ...inputRoots.map(
          ([root, nodes]) =>
            [
              readNamedRootChildren(current.roots, root) ?? [],
              nodes as JsonEditorValue['children'],
            ] as const
        ),
      ]);
      const paired = deriveValue(value, {
        children,
        ...(value.roots === undefined
          ? {}
          : {
              roots: Object.fromEntries(
                inputRoots.map(([root], at) => [root, roots[at]])
              ),
            }),
      }) as EditorDocumentValue;
      const fitted = getEditorSchema(editor).fitDocumentRaw(paired);
      const documentChange = documentChangeBetween(current, fitted, {
        reconcileRoot: (beforeDocument, afterDocument) =>
          reconcileRootChangeWithoutIdMutation(
            beforeDocument,
            afterDocument.value
          ),
      });

      if (policy) {
        editor.update(policy, (tx) => {
          tx.changes.apply(documentChange);
        });
      } else {
        editor.update((tx) => {
          tx.changes.apply(documentChange);
        });
      }
      forceRender();
    },
    createRangeAnchor: (selection, association) => {
      const id = String(browserHandleNextId.current);

      browserHandleNextId.current += 1;
      const rangeAnchor = editor.anchor(selection, {
        association,
        deletion: 'nearest',
      });

      browserHandleRangeAnchors.current.set(id, rangeAnchor);

      return id;
    },
    deleteBackward: () => {
      runCommand({ direction: 'backward', kind: 'delete' });
    },
    deleteForward: () => {
      runCommand({ direction: 'forward', kind: 'delete' });
    },
    deleteSlice: () => {
      runCommand({ kind: 'delete-slice' });
    },
    deleteTextAt: (range, policy) => {
      if (policy) {
        editor.update(policy, () => {
          editorDeleteSlice(editor, { at: range });
        });
      } else {
        editorDeleteSlice(editor, { at: range });
      }
      forceRender();
    },
    clearSettledPendingNativeTextInputRepair: () => {
      const pathKey = inputController.state.pendingNativeTextInputRepairPathKey;
      const offset = inputController.state.pendingNativeTextInputRepairOffset;

      if (!pathKey || offset == null) {
        return true;
      }

      const modelSelection = readRuntimeSelection(editor);

      if (
        !modelSelection ||
        !RangeApi.isRange(modelSelection) ||
        !RangeApi.isCollapsed(modelSelection) ||
        modelSelection.anchor.path.join(',') !== pathKey ||
        modelSelection.anchor.offset !== offset
      ) {
        return false;
      }

      const root = ReactEditor.resolveDocumentOrShadowRoot(editor);
      const selection = root ? getSelection(root) : null;

      if (!selection || selection.rangeCount === 0) {
        return false;
      }

      const domRange = ReactEditor.resolveRange(editor, selection, {
        exactMatch: false,
      });

      if (
        !domRange ||
        !RangeApi.isCollapsed(domRange) ||
        domRange.anchor.path.join(',') !== pathKey ||
        domRange.anchor.offset !== offset
      ) {
        return false;
      }

      const { anchorNode } = selection;
      const anchorElement = isDOMText(anchorNode)
        ? anchorNode.parentElement
        : isDOMElement(anchorNode)
          ? anchorNode
          : null;
      const textHost = anchorElement?.closest('[data-editor-node="text"]');
      const editorText = readRuntimeText(editor, domRange.anchor.path)?.text;
      const domText = textHost?.textContent?.replace(/\uFEFF/g, '') ?? null;

      if (
        !textHost ||
        textHost.getAttribute('data-editor-path') !== pathKey ||
        editorText == null ||
        domText !== editorText
      ) {
        return false;
      }

      inputController.state.pendingNativeTextInputRepairOffset = null;
      inputController.state.pendingNativeTextInputRepairPathKey = null;

      return true;
    },
    focus: () => {
      setEditableModelSelectionPreference({
        inputController,
        preferModelSelection: true,
        reason: 'browser-handle',
        selectionSource: 'model-owned',
      });
      setEditableSelectionOrigin(inputController.state, 'browser-handle');
      const viewRoot = toInternalRoot(
        editor.read((state) => state.view.root())
      );

      if (
        !editorGetSelection(editor) ||
        getEditorSelectionRoot(editor) !== viewRoot
      ) {
        const point = editor.read((state) => state.points.start([]));

        if (point) setShownSelectionAsView(editor, point);
      }
      const editorElement = getCurrentHandleElement();

      editorElement.focus({ preventScroll: true });
      forceRender();
      const selection = readRuntimeSelection(editor);
      const viewportBackedSelection = isViewportBackedSelection(
        getSelectionDOMRange(editor, selection)
      );

      setExplicitViewportBackedSelection(viewportBackedSelection);
      syncEditableDOMSelectionToEditor({
        editor,
        editorElement,
        options: { forceModelExport: true },
        scrollSelectionIntoView: () => {},
        viewportBackedSelection,
        state: inputController.state,
      });
    },
    clearKernelTrace: () => clearEditableKernelTrace(editor),
    getKernelTrace: () => [...getEditableKernelTrace(editor)],
    getExternalTextMetrics: () =>
      getMountedEditableDOMRuntime(editor, element)?.externalText.metrics() ??
      null,
    getHistory: () =>
      editor.read((state) => {
        const { history } = state as {
          history?: () => {
            redos: readonly unknown[];
            undos: readonly unknown[];
          };
        };
        const summarizeBatch = (batch: unknown) => {
          const record = batch as {
            change?: DocumentChange;
            effects?: readonly unknown[];
          };

          return {
            change: record.change?.toJSON() ?? null,
            effectCount: record.effects?.length ?? 0,
            roots: record.change
              ? [...new Set(getPublicDocumentChangeRoots(record.change))]
              : [],
          };
        };

        const snapshot = history?.();

        return {
          redos: snapshot?.redos.map(summarizeBatch) ?? [],
          undos: snapshot?.undos.map(summarizeBatch) ?? [],
        };
      }),
    getLastCommit: () => {
      const commit = editorGetLastCommit(editor);

      if (!commit) return null;
      const changedRoots = [
        ...new Set(getPublicDocumentChangeRoots(commit.changes)),
      ];

      return {
        change: commit.changes.toJSON(),
        changedRoots,
        classifications: changedRoots.map((root) => ({
          document: commit.changed.has('document', root ?? undefined),
          properties: commit.changed.has('properties', root ?? undefined),
          root,
          structure: commit.changed.has('structure', root ?? undefined),
          text: commit.changed.has('text', root ?? undefined),
        })),
        effectCount: commit.effects.length,
        selectionAfter: commit.selectionAfter,
        selectionBefore: commit.selectionBefore,
        selectionChanged: commit.selectionChanged,
        tags: commit.tags,
        version: commit.version,
      };
    },
    getLastPasteVersion: () =>
      lastPasteVersionByOwner.get(runtimeOwner) ?? null,
    getElementByPath: (path) => getPliteNodeElementByPath(editor, path),
    getPathByNodeKey: (nodeKey) => editorGetPathByNodeKey(editor, nodeKey),
    getProjectedNativeAffordanceMatrix,
    getNodeKey: (path) => editorGetNodeKey(editor, path),
    resolveDOMPoint: (point) => editor.api.dom.resolveDOMPoint(point),
    getModelSelection: () => readRuntimeSelection(editor),
    getSelection: () => cloneRange(editor.read.selection()),
    getInputState: () => {
      const selection = getSelectionDOMRange(
        editor,
        readRuntimeSelection(editor)
      );
      const modelOwnedDOMCoverageSelection =
        !!selection &&
        (getMountedEditableDOMRuntime(editor, element)
          ?.domCoverage.getBoundariesForRange(selection)
          .some((boundary) => boundary.selectionPolicy !== 'materialize') ??
          false);
      return {
        activeIntent: inputController.state.activeIntent,
        isProjectingSelection: inputController.state.isProjectingSelection,
        modelOwnedTextInputGuard: getModelOwnedTextInputGuard(
          inputController.state
        ),
        modelSelectionPreference: getModelSelectionPreference(
          inputController.state
        ),
        modelOwnedDOMCoverageSelection,
        pendingDOMSelectionImport: isPendingDOMSelectionImportFresh(
          inputController,
          editor
        ),
        pendingNativeTextInputRepairOffset:
          inputController.state.pendingNativeTextInputRepairOffset ?? null,
        pendingNativeTextInputRepairPathKey:
          inputController.state.pendingNativeTextInputRepairPathKey ?? null,
        preferModelSelection: isModelSelectionPreferred(inputController.state),
        recentTextInputRepairEcho: getActiveTextInputRepairEcho(
          inputController.state
        ),
        selectionChangeOrigin: getSelectionChangeOrigin(inputController.state),
        selectionSource: getSelectionSource(inputController.state),
      };
    },
    getBlockText: (index) => {
      const snapshot = editorGetSnapshot(editor);

      if (index < 0 || index >= snapshot.children.length) {
        return null;
      }

      return editorString(editor, [index]);
    },
    getBlockTexts: () =>
      editorGetSnapshot(editor).children.map((_child, index) =>
        editorString(editor, [index])
      ),
    getDOMSelection: () => {
      const root = ReactEditor.resolveDocumentOrShadowRoot(editor);
      const selection = root ? getSelection(root) : null;

      if (!selection || selection.rangeCount === 0) {
        return null;
      }

      try {
        return ReactEditor.resolveRange(editor, selection, {
          exactMatch: false,
        });
      } catch {
        return null;
      }
    },
    getDOMPhaseSchedulerDiagnostics: () =>
      domPhaseScheduler?.diagnostics() ?? null,
    getText: (path = []) => editorString(editor, path),
    getValue: () => editor.read((state) => state.value()),
    getViewSelection: () => readPliteViewSelection(editor),
    importDOMSelection: () => {
      flushPendingNativeTextInput?.();
      const selectionBefore = readRuntimeSelection(editor);

      executeEditableSelectionImport({
        importSelection: () => {
          setEditableModelSelectionPreference({
            inputController,
            preferModelSelection: false,
            selectionSource: 'dom-current',
          });
          beginEditableNativeSelectionImport(inputController);
          writePliteViewSelection(editor, null, {
            place: () => {
              syncEditorSelectionFromDOM({
                editor,
                ignoreModelSelectionPreference: true,
                inputController,
              });
            },
          });
        },
        selectionPolicy: { kind: 'import-dom', reason: 'unknown-selection' },
      });

      const selectionAfter = readRuntimeSelection(editor);

      recordEditableKernelTrace({
        editor,
        trace: {
          command: null,
          eventFamily: 'selectionchange',
          intent: null,
          nativeAllowed: true,
          ownership: 'native-allowed',
          repair: null,
          selectionChangeOrigin: 'browser-handle',
          selectionAfter,
          selectionBefore,
          selectionPolicy: { kind: 'import-dom', reason: 'unknown-selection' },
          selectionSource: getSelectionSource(inputController.state),
          stateAfter: 'dom-selection',
          stateBefore: 'idle',
          targetOwner: 'editor',
        },
      });

      return cloneRange(editor.read.selection());
    },
    insertBreak: () => {
      runCommand({ kind: 'insert-break', variant: 'paragraph' });
    },
    insertData: ({ html, fragment, text }) => {
      const data = createBrowserHandleDataTransfer({
        html,
        fragment,
        text,
      });
      runCommand({ data, kind: 'insert-data' });
    },
    insertText: (text) => {
      const selection = getSelectionDOMRange(
        editor,
        readRuntimeSelection(editor)
      );
      const path = selection ? RangeApi.start(selection).path : null;
      runCommand({ kind: 'insert-text', text });
      if (!path || !didSyncTextPathToDOM(editor, path)) {
        forceRender();
      }
    },
    insertTextAt: (text, at, policy) => {
      if (policy) {
        editor.update(policy, () => {
          editorInsertText(editor, text, { at });
        });
      } else {
        editorInsertText(editor, text, { at });
      }
      forceRender();
    },
    redo: () => {
      dispatchHistory('redo', 'none', (result) => {
        if (result.status !== 'applied') return;

        if (shouldForceRenderAfterModelOwnedHistory(editor)) {
          forceRender();
        }
        refocusHandleElement();
      });
    },
    resolveRangeAnchor: (id) => {
      const rangeAnchor = browserHandleRangeAnchors.current.get(id);
      const selection = rangeAnchor?.resolve() ?? null;

      return cloneRange(selection);
    },
    selectAll: () => {
      runCommand({ kind: 'select-all' });
    },
    selectRange: (selection) => {
      flushPendingNativeTextInput?.();
      const viewportBackedSelection = isViewportBackedSelection(selection);
      setEditableModelSelectionPreference({
        inputController,
        preferModelSelection: true,
        reason: 'browser-handle',
        selectionSource: 'model-owned',
      });
      const selectionUpdateVersion = beginEditableSelectionUpdate(
        inputController.state,
        'browser-handle'
      );
      writePliteViewSelection(editor, null, {
        place: () => {
          setShownSelectionAsView(editor, selection);
        },
      });
      setExplicitViewportBackedSelection(viewportBackedSelection);
      if (viewportBackedSelection) {
        scrollPathIntoView?.(RangeApi.start(selection).path, 'center');
      }
      getCurrentHandleElement().focus({ preventScroll: true });
      const syncDOMSelection = () => {
        if (!isEditableModelSelectionPreferred(inputController)) {
          return;
        }

        syncEditableDOMSelectionToEditor({
          editor,
          editorElement: getCurrentHandleElement(),
          options: { forceModelExport: true },
          scrollSelectionIntoView: () => {},
          viewportBackedSelection,
          state: inputController.state,
        });
      };

      syncDOMSelection();
      const clearBrowserHandleSelectionUpdate = () => {
        endEditableSelectionUpdate(
          inputController.state,
          selectionUpdateVersion
        );
      };

      domPhaseScheduler.schedule(
        'selection-repair',
        'sync-browser-handle-selection-microtask',
        syncDOMSelection,
        { timing: 'microtask' }
      );
      domPhaseScheduler.schedule(
        'selection-repair',
        'sync-browser-handle-selection-timeout',
        syncDOMSelection,
        { timing: 'timeout' }
      );
      domPhaseScheduler.schedule(
        'selection-repair',
        'clear-browser-handle-selection-update',
        clearBrowserHandleSelectionUpdate,
        { timing: 'timeout' }
      );
    },
    setNativeDOMSelection: (selection) => {
      const domRange = resolveWrittenDOMRange(editor, selection, {
        checkPageText: true,
      });

      if (!domRange) {
        return false;
      }

      const currentElement = getCurrentHandleElement();
      const rootNode = currentElement.getRootNode() as Document | ShadowRoot;
      const ShadowRootConstructor =
        currentElement.ownerDocument.defaultView?.ShadowRoot;
      const nativeSelection = getSelection(rootNode);

      if (!nativeSelection) {
        return false;
      }

      focusEditableElement(editor, currentElement);
      if (!canWriteDOMSelection(currentElement, editor)) {
        return false;
      }
      const documentSelection = currentElement.ownerDocument.getSelection();
      const selectionCandidates = [
        nativeSelection,
        documentSelection === nativeSelection ? null : documentSelection,
      ].filter((candidate): candidate is Selection => !!candidate);
      const applyNativeSelection = (candidate: Selection) => {
        candidate.removeAllRanges();

        if (
          RangeApi.isBackward(selection) &&
          !RangeApi.isCollapsed(selection)
        ) {
          const range = currentElement.ownerDocument.createRange();

          range.setStart(domRange.endContainer, domRange.endOffset);
          range.collapse(true);
          candidate.addRange(range);
          candidate.extend(domRange.startContainer, domRange.startOffset);
        } else {
          candidate.addRange(domRange);
        }

        return candidate.rangeCount > 0;
      };

      if (!selectionCandidates.some(applyNativeSelection)) {
        return false;
      }

      currentElement.ownerDocument.dispatchEvent(
        new Event('selectionchange', { bubbles: true })
      );

      if (ShadowRootConstructor && rootNode instanceof ShadowRootConstructor) {
        rootNode.dispatchEvent(new Event('selectionchange', { bubbles: true }));
      }

      return true;
    },
    scrollPathIntoView: (path, align = 'center') =>
      scrollPathIntoView?.(path, align) ?? false,
    setViewSelection: (selection) => {
      writePliteViewSelection(
        editor,
        selection
          ? createPliteViewSelection(
              createPliteViewBoundaryGraph(selection.graph),
              {
                anchor: selection.anchor,
                focus: selection.focus,
              }
            )
          : null,
        { placedAt: getPlacementGeneration(editor) }
      );
    },
    undo: () => {
      dispatchHistory('undo', 'none', (result) => {
        if (result.status !== 'applied') return;

        if (shouldForceRenderAfterModelOwnedHistory(editor)) {
          forceRender();
        }
        refocusHandleElement();
      });
    },
    releaseRangeAnchor: (id) => {
      const rangeAnchor = browserHandleRangeAnchors.current.get(id);

      if (!rangeAnchor) {
        return null;
      }

      browserHandleRangeAnchors.current.delete(id);

      const selection = rangeAnchor.release();

      return cloneRange(selection);
    },
  };

  element[BROWSER_HANDLE_KEY] = handle;

  return () => {
    stopRecordingPastes();

    if (element[BROWSER_HANDLE_KEY] === handle) {
      element[BROWSER_HANDLE_KEY] = undefined;
    }
  };
};
