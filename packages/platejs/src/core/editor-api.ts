import {
  blurEditor,
  deselectEditor,
  domCall,
  domPortOf,
  focusEditor,
  isEditorComposing,
  redrawEditorBlocks,
  revealEditorTarget,
  scrollEditorIntoView,
  selectEditorDOM,
} from './api-dom';
import { buildSurfaceIO } from './clipboard';
import {
  type EditorSurfaceRuntime,
  EMPTY_CHILDREN,
  withPluginProperties,
} from './commit-pipeline';
import { bindEditorMethods } from './editor-read';
import type {
  Editor,
  EditorApi,
  EditorRead,
  RootScope,
  RootTransaction,
} from './editor-types';
import {
  runTextDelete,
  runTextInsert,
  SEMANTIC_COMMAND_META,
} from './editor-update';
import { EditorHtmlApiPort } from './ports';
import {
  HISTORY_QUERY_FNS,
  historyClear,
  historyRecord,
  historyRegister,
  historyRevert,
  redo,
  settleInput,
  transferCheck,
  undo,
} from './queries/editor';
import type { Transaction } from './tx';
import type { Commit, Descendant, Path, Selection } from './types';
import { textInsert } from './verbs/text';

const ROOT_TX_METHODS =
  /*#__PURE__*/
  'deleteText insertNodes insertText joinNodes removeNodes setLeafMarks setNodeProps'.split(
    ' '
  );

const DOM_PORT_METHODS =
  /*#__PURE__*/
  'editable findEventRange resolveDOMNode resolveDOMPoint resolveDOMRange resolveEventRange resolveNode resolvePoint resolveRange resolveRangeRect resolveWindow root scroll toDOMNode toDOMRange toEditorRange toNode toPath visibleRect'.split(
    ' '
  );
const DOM_DRAG_METHODS =
  /*#__PURE__*/
  'autoScroll indicate resolveTarget start'.split(' ');

const createHistoryApi = (ed: () => Editor): EditorApi['history'] =>
  bindEditorMethods(ed, {
    ...HISTORY_QUERY_FNS,
    clear: historyClear,
    record: historyRecord,
    redo,
    register: historyRegister,
    revert: historyRevert,
    undo,
  });

function createDomApi(
  rt: EditorSurfaceRuntime,
  ed: () => Editor,
  clipboard: unknown
): EditorApi['dom'] {
  const drag: Record<string, unknown> = {};
  for (const m of DOM_DRAG_METHODS) {
    drag[m] = (...a: unknown[]) =>
      (domPortOf(ed())?.drag as Record<string, any> | undefined)?.[m]?.(...a) ??
      (m.startsWith('r') || m.startsWith('s') ? null : undefined);
  }
  const dom: Record<string, unknown> = Object.assign(
    bindEditorMethods(ed, {
      blur: blurEditor,
      deselect: deselectEditor,
      focus: focusEditor,
      isComposing: isEditorComposing,
      redrawBlocks: redrawEditorBlocks,
      reveal: revealEditorTarget,
      scrollIntoView: scrollEditorIntoView,
      select: selectEditorDOM,
    }),
    {
      clipboard,
      drag,
      isFocused: rt.isFocused,
      isReadOnly: rt.isReadOnly,
    }
  );
  for (const m of DOM_PORT_METHODS) {
    dom[m] = (...a: unknown[]) => domCall(ed(), m as any, ...a);
  }
  return dom as unknown as EditorApi['dom'];
}

const withApiPlugins = (rt: EditorSurfaceRuntime, target: EditorApi) =>
  withPluginProperties(target, (key) => rt.resolveInstalledPluginApi([key]));

export function createMountedApi(rt: EditorSurfaceRuntime): EditorApi {
  const ed = () => rt.getEditor();
  return withApiPlugins(rt, {
    dom: createDomApi(rt, ed, {
      insertData: (data: { getData: (type: string) => string }) => {
        const t = data.getData('text/plain');
        return (
          !rt.isWriteBlocked() && Boolean(t && rt.tx((tx) => textInsert(tx, t)))
        );
      },
    }),
    history: createHistoryApi(ed),
  } as EditorApi);
}

export function createEditorApi(
  rt: EditorSurfaceRuntime,
  _read?: EditorRead
): EditorApi {
  const { scopedRoot } = rt;
  const ed = () => rt.getEditor();
  const runTx = (
    fn: (t: Transaction) => void,
    meta?: typeof SEMANTIC_COMMAND_META
  ): Commit | null => (rt.isWriteBlocked() ? null : rt.tx(fn, meta));
  const runSemanticTx = (fn: (t: Transaction) => void) =>
    runTx(fn, SEMANTIC_COMMAND_META);
  const { clipboard: clipboardObj, transfer: transferObj } = buildSurfaceIO(rt);

  const editorApi = {
    deleteText: runTextDelete.bind(null, rt, runSemanticTx),
    dom: createDomApi(rt, ed, clipboardObj),
    history: createHistoryApi(ed),
    insertNodes: (
      path: Path,
      index: number,
      nodes: readonly Descendant[],
      root = scopedRoot
    ) => runTx((t) => t.insertNodes(path, index, nodes, root)),
    insertText: runTextInsert.bind(null, rt, runSemanticTx),
    react: { settleInput: () => settleInput(ed()) },
    removeNodes: (
      path: Path,
      index: number,
      count: number,
      root = scopedRoot
    ) =>
      count > 0 ? runTx((t) => t.removeNodes(path, index, count, root)) : null,
    setNodes: (
      path: Path,
      props: Readonly<Record<string, unknown>>,
      root = scopedRoot
    ) => runTx((t) => t.setNodeProps(path, props, root)),
    setSelection: (selection: Selection | null) =>
      runTx((t) => t.setSelection(selection)),
    transfer: {
      check: (
        input?: unknown,
        options?: { readonly intent?: 'copy' | 'move' }
      ) => transferCheck(ed(), input, options),
      ...transferObj,
    },
  } as unknown as EditorApi;

  for (const spec of 'html localSync,local-sync markdown sync,sync-react'.split(
    ' '
  )) {
    const keys = spec.split(',');
    let override: Record<string, unknown> | undefined;
    Object.defineProperty(editorApi, keys[0], {
      configurable: true,
      enumerable: true,
      get: () =>
        override ??
        // The port is bound to the root editor. Only the root surface has
        // canAnnotate, so views resolve their own scoped API.
        (keys[0] === 'html' && rt.canAnnotate
          ? (ed().getPort(EditorHtmlApiPort) as
              | Record<string, unknown>
              | undefined)
          : undefined) ??
        rt.resolveInstalledPluginApi(keys),
      set: (value: Record<string, unknown> | undefined) => {
        if (!rt.isWriteBlocked()) override = value;
      },
    });
  }

  return withApiPlugins(rt, editorApi);
}

export function createRootScope(
  rt: {
    readonly api: EditorApi;
    readonly read: EditorRead;
  } & Pick<EditorSurfaceRuntime, 'scopedRoot' | 'tx'>,
  name?: string
): RootScope {
  const targetRoot = name ?? rt.scopedRoot ?? 'main';
  const effectiveRoot = targetRoot === 'main' ? undefined : targetRoot;
  return {
    api: rt.api,
    children: () =>
      effectiveRoot === undefined
        ? rt.read.children()
        : (rt.read.root(effectiveRoot) ?? EMPTY_CHILDREN),
    name: targetRoot,
    node: (path) => rt.read.node(path, effectiveRoot),
    read: rt.read,
    tx: (fn, meta) =>
      rt.tx((t) => {
        const scoped: Record<string, unknown> = {
          moveNode: (from: Path, to: Path) =>
            t.moveNode(from, to, effectiveRoot, effectiveRoot),
          splitNode: (
            p: Path,
            pos: number,
            props?: Readonly<Record<string, unknown>>
          ) => t.splitNode(p, pos, props, effectiveRoot),
        };
        for (const m of ROOT_TX_METHODS) {
          scoped[m] = (...args: unknown[]) =>
            (t as unknown as Record<string, (...a: unknown[]) => unknown>)[m](
              ...args,
              effectiveRoot
            );
        }
        fn(scoped as unknown as RootTransaction);
      }, meta),
  };
}

export { createEditorUpdate } from './editor-update';
