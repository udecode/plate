import { hydrateCoreCapabilitiesOntoEditor } from '../../core/create-core-editor';
import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import { readMountedRootViewEditors } from '../../core/root-target';
import type {
  AnyEditor as EditorType,
  EditorCommit,
  EditorSelection,
  EditorTransactionChangeContext,
  Element as EditorElement,
  Plugin,
  PluginApiFactoryContext,
  Range,
} from '../../interfaces';
import { DEFAULT_CLIPBOARD_FORMAT_KEY } from '../../internal/clipboard-format-key';
import {
  type EditorKernel,
  getEditorKernel,
  KERNEL_PLUGIN_INSTALL,
  KERNEL_PLUGIN_META,
  type KernelPluginMeta,
} from '../../kernel/editor-kernel';
import {
  EDITOR_TO_USER_MARKS,
  EDITOR_TO_USER_SELECTION,
} from '../utils/weak-maps';
import {
  clearDOMClipboardFormatKey,
  cutDOMClipboard,
  domCommands,
  getDOMClipboardFormatKey,
  insertDOMData,
  readDOMClipboardSlice,
  setDOMClipboardFormatKey,
  writeDOMClipboardSlice,
  writeDOMRangeData,
  writeDOMSelectionData,
} from './dom-clipboard-runtime';
import {
  indicateDOMDropTarget,
  resolveDOMDropTarget,
  startDOMDrag,
} from './dom-drag';
import { getDragAutoScrollTarget, getVisibleRect } from './dom-drag-scroll';
import {
  createDOMEditorCapability,
  type DOMApi,
  type DOMClipboardApi,
} from './dom-editor';
import { createDOMGeometryKernel } from './dom-geometry';
import {
  registerFullDOMDefinitionFactory,
  registerFullDOMKernelInstaller,
} from './dom-kernel';
import { destroyEditorDOMPhaseSchedulerFallback } from './dom-phase-scheduler';
import {
  clearUnprojectedDirtyNodeMaps,
  markDOMNodeMapDirty,
} from './dom-root-runtime';
import { dom, type DOMEditorOptions, type DOMPlugin } from './with-dom';

const DOM_ACTIVATION = new WeakMap<EditorType, object>();

const clearUserSelectionRef = (editor: EditorType) => {
  EDITOR_TO_USER_SELECTION.get(editor)?.release();
  EDITOR_TO_USER_SELECTION.delete(editor);
};

const clearUserMarks = (editor: EditorType) => {
  EDITOR_TO_USER_MARKS.delete(editor);
};

const handleDOMCommit = (editor: EditorType, commit: EditorCommit) => {
  clearUnprojectedDirtyNodeMaps(editor, commit);

  if (commit.changed.hasAny('marks')) {
    clearUserMarks(editor);
    readMountedRootViewEditors(editor).forEach(clearUserMarks);
  }

  if (commit.selectionChanged) {
    clearUserSelectionRef(editor);
    readMountedRootViewEditors(editor).forEach(clearUserSelectionRef);
  }

  const kernel = getEditorKernel(getEditorRuntimeOwner(editor));

  if (kernel?.dom?.onMountCommit) {
    kernel.dom.onMountCommit(editor, commit);
  }
};

const handleDOMTransactionChange = (
  context: EditorTransactionChangeContext
) => {
  markDOMNodeMapDirty(context.editor, context.change, context.changed);
};

/**
 * Build the full canonical `dom` plugin runtime definition (used when core
 * plugin publication promotes `dom()` in React/Plate/full-DOM environments).
 */
const createFullDOMPluginDefinition = (options: {
  clipboardFormatKey?: string;
}) => {
  const createApi = ({
    editor,
  }: PluginApiFactoryContext): DOMApi & { clipboard: DOMClipboardApi } =>
    Object.freeze(createDOMEditorCapability(editor));

  return {
    activate(context: {
      editor: EditorType;
      onCleanup: (cb: (info: { reason: string }) => void) => void;
    }) {
      const { editor } = context;
      const previousActivation = DOM_ACTIVATION.get(editor);
      const previousClipboardFormatKey = getDOMClipboardFormatKey(editor);
      const activation = {};

      DOM_ACTIVATION.set(editor, activation);
      context.onCleanup(({ reason }) => {
        if (DOM_ACTIVATION.get(editor) !== activation) return;

        if (reason === 'rollback') {
          if (previousActivation) {
            DOM_ACTIVATION.set(editor, previousActivation);
          } else {
            DOM_ACTIVATION.delete(editor);
          }
          setDOMClipboardFormatKey(editor, previousClipboardFormatKey);
          return;
        }

        DOM_ACTIVATION.delete(editor);
        destroyEditorDOMPhaseSchedulerFallback(editor);
        clearDOMClipboardFormatKey(editor);
      });
      setDOMClipboardFormatKey(
        editor,
        options.clipboardFormatKey ?? DEFAULT_CLIPBOARD_FORMAT_KEY
      );
    },
    api: createApi,
    commands: ({ around }: { around: (...args: any[]) => any }) => [
      around(
        domCommands.insertData,
        ({
          next,
          state,
        }: {
          next: () => unknown;
          state: {
            transaction: {
              extend: (spec: unknown, fn: (tx: any) => void) => unknown;
            };
          };
        }) => {
          const result = next();

          return result === false
            ? false
            : state.transaction.extend(result, (tx: any) => {
                tx.tags.add('paste');
              });
        }
      ),
    ],
    name: 'dom' as const,
    on: {
      commit({ commit, editor }: { commit: EditorCommit; editor: EditorType }) {
        handleDOMCommit(editor, commit);
      },
      transactionChange(context: EditorTransactionChangeContext) {
        handleDOMTransactionChange(context);
      },
    },
  };
};

export const ensureFullDOMDefinitionRegistered = (): void => {
  registerFullDOMDefinitionFactory(createFullDOMPluginDefinition);
  registerFullDOMKernelInstaller((editor, kernel) => {
    const owner = getEditorRuntimeOwner(editor);
    const ownerKernel = getEditorKernel(owner) ?? kernel;

    if (!ownerKernel.coreHydrated) {
      hydrateCoreCapabilitiesOntoEditor(owner, ownerKernel);
    }
    const hydratedDom = (owner.api as Record<string, unknown> | undefined)?.dom;

    if (
      hydratedDom &&
      ownerKernel.dom &&
      hydratedDom !== ownerKernel.dom.fullDom
    ) {
      ownerKernel.dom.fullDom = hydratedDom;
    }
  });
};

/**
 * Return the canonical `dom()` descriptor with full DOM capabilities
 * (rich clipboard, drag, coverage, geometry) registered on demand.
 */
export const domFull = (options: DOMEditorOptions = {}): DOMPlugin => {
  ensureFullDOMDefinitionRegistered();
  const base = dom(options) as unknown as Record<PropertyKey, unknown>;
  const baseMeta = base[KERNEL_PLUGIN_META] as KernelPluginMeta | undefined;
  let fullPlugin!: DOMPlugin;
  const fullInstall = (editor: EditorType, kernel: EditorKernel) => {
    const owner = getEditorRuntimeOwner(editor);
    const ownerKernel = getEditorKernel(owner) ?? kernel;

    if (!ownerKernel.coreHydrated) {
      const wasBooting = ownerKernel.bootingPlugins;

      hydrateCoreCapabilitiesOntoEditor(owner, ownerKernel);
      if (!wasBooting) {
        return owner.install(fullPlugin);
      }
    }

    return undefined;
  };
  const meta: KernelPluginMeta = Object.freeze({
    ...(baseMeta ?? { name: 'dom' }),
    install: fullInstall,
  });

  fullPlugin = Object.freeze({
    ...base,
    __isCorePlugin: true,
    [KERNEL_PLUGIN_INSTALL]: fullInstall,
    [KERNEL_PLUGIN_META]: meta,
  }) as unknown as DOMPlugin;

  return fullPlugin;
};

const makeOptInDOMPlugin = (
  name: string,
  attach: (editor: EditorType, kernel: EditorKernel) => () => void
): Plugin<{ activate: true; name: string }> => {
  const meta: KernelPluginMeta = Object.freeze({
    install: attach,
    name,
  });

  return Object.freeze({
    [KERNEL_PLUGIN_INSTALL]: attach,
    [KERNEL_PLUGIN_META]: meta,
    name,
  }) as unknown as Plugin<{ activate: true; name: string }>;
};

/** Opt-in DOM drag-and-drop capability plugin attached to `EditorKernel.dom.drag`. */
export const domDrag = () =>
  makeOptInDOMPlugin('dom-drag', (editor, kernel) => {
    const dragApi = Object.freeze({
      autoScroll: ({ x, y }: Readonly<{ x: number; y: number }>) => {
        const domApi = (editor.api as { dom?: DOMApi }).dom;
        const rootElement = domApi?.root?.() ?? domApi?.editable?.() ?? null;

        return rootElement
          ? (getDragAutoScrollTarget({
              clientX: x,
              clientY: y,
              rootElement,
            })?.scroll() ?? 0)
          : 0;
      },
      indicate: (...args: Parameters<DOMApi['drag']['indicate']>) =>
        indicateDOMDropTarget(editor, ...args),
      resolveTarget: (...args: Parameters<DOMApi['drag']['resolveTarget']>) =>
        resolveDOMDropTarget(editor, ...args),
      start: (
        event: Pick<DragEvent, 'clientX' | 'clientY' | 'dataTransfer'>,
        target: { node: EditorElement },
        copyOnly = false
      ) => startDOMDrag(editor, event, target, copyOnly),
    });

    if (kernel.dom) kernel.dom.drag = dragApi;

    return () => {
      if (kernel.dom?.drag === dragApi) kernel.dom.drag = undefined;
    };
  });

/** Opt-in DOM coverage capability plugin attached to `EditorKernel.dom.coverage`. */
export const domCoverage = () =>
  makeOptInDOMPlugin('dom-coverage', (_editor, kernel) => {
    const marker = Object.freeze({ enabled: true });

    if (kernel.dom) kernel.dom.coverage = marker;

    return () => {
      if (kernel.dom?.coverage === marker) kernel.dom.coverage = undefined;
    };
  });

/** Opt-in DOM geometry capability plugin attached to `EditorKernel.dom.geometry`. */
export const domGeometry = () =>
  makeOptInDOMPlugin('dom-geometry', (editor, kernel) => {
    const fullCap = () => createDOMEditorCapability(editor);
    const geom = Object.freeze({
      createKernel: createDOMGeometryKernel,
      resolveRangeRect: (range: Parameters<DOMApi['resolveRangeRect']>[0]) =>
        fullCap().resolveRangeRect(range),
      resolveVisualPoint: (
        point: Parameters<DOMApi['resolveVisualPoint']>[0],
        opts: Parameters<DOMApi['resolveVisualPoint']>[1]
      ) => fullCap().resolveVisualPoint(point, opts),
      visibleRect: getVisibleRect,
    });

    if (kernel.dom) kernel.dom.geometry = geom;

    return () => {
      if (kernel.dom?.geometry === geom) kernel.dom.geometry = undefined;
    };
  });

/** Opt-in rich DOM clipboard capability plugin attached to `EditorKernel.dom.clipboard`. */
export const domClipboard = (options: { clipboardFormatKey?: string } = {}) =>
  makeOptInDOMPlugin('dom-clipboard', (editor, kernel) => {
    setDOMClipboardFormatKey(
      editor,
      options.clipboardFormatKey ?? DEFAULT_CLIPBOARD_FORMAT_KEY
    );
    const clip = Object.freeze({
      cut: (opts?: Parameters<DOMClipboardApi['cut']>[0]) =>
        cutDOMClipboard(editor, opts),
      insertData: (data: DataTransfer) => insertDOMData(editor, data),
      readSlice: (data: Pick<DataTransfer, 'getData' | 'types'>) =>
        readDOMClipboardSlice(editor, data),
      writeRange: (data: DataTransfer, range: EditorSelection | Range) =>
        writeDOMRangeData(editor, data, range),
      writeSelection: (data: DataTransfer) =>
        writeDOMSelectionData(editor, data),
      writeSlice: (
        data: DataTransfer,
        slice: Parameters<DOMClipboardApi['writeSlice']>[1]
      ) => writeDOMClipboardSlice(editor, data, slice),
    });

    if (kernel.dom) kernel.dom.clipboard = clip;

    return () => {
      clearDOMClipboardFormatKey(editor);
      if (kernel.dom?.clipboard === clip) kernel.dom.clipboard = undefined;
    };
  });

ensureFullDOMDefinitionRegistered();
