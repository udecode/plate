import type { AnyEditor } from '../../interfaces';
import { getEditorKernel } from '../../kernel/editor-kernel';
import {
  EDITOR_TO_DOM_EDITABLE,
  EDITOR_TO_DOM_ROOT,
  EDITOR_TO_ELEMENT,
  EDITOR_TO_WINDOW,
} from '../utils/weak-maps';
import {
  createLinearSlotView,
  createMountedViewController,
} from './dom-mapping';
import { attachMountInputController } from './input-controller';
import { reconcileMountedCommit } from './reconciler';
import type {
  MountCommitLike,
  MountEditorOptions,
  MountedEditorHandle,
} from './types';

/**
 * Zero-React DOM mount entrypoint for `plitejs/dom`.
 * Uses single-pass HTML-string batch mount, lazy DOM expandos, and
 * `CharacterData.replaceData()` surgical typing.
 */
export const mountEditor = (
  host: HTMLElement,
  editor: AnyEditor,
  options: MountEditorOptions = {}
): MountedEditorHandle => {
  const doc = host.ownerDocument;
  const editable = doc.createElement('div');

  editable.setAttribute('contenteditable', options.readOnly ? 'false' : 'true');
  editable.setAttribute('role', 'textbox');
  editable.setAttribute('aria-multiline', 'true');
  editable.setAttribute('data-editor-root', 'true');
  if (options.spellCheck !== undefined) {
    editable.spellcheck = options.spellCheck;
    editable.setAttribute('spellcheck', String(options.spellCheck));
  }
  if (options.className) {
    editable.className = options.className;
  }
  if (options.placeholder) {
    editable.setAttribute('data-placeholder', options.placeholder);
  }
  if (options.attributes) {
    for (const [key, val] of Object.entries(options.attributes)) {
      if (val !== undefined && !key.toLowerCase().startsWith('on')) {
        editable.setAttribute(key, val);
      }
    }
  }

  const slotView =
    typeof options.slotView === 'function'
      ? options.slotView(editable, options.domSpec, options.widgetHooks)
      : (options.slotView ??
        createLinearSlotView(editable, options.domSpec, options.widgetHooks));

  if (slotView.isVirtualized) {
    editable.setAttribute('data-editor-virtualized', 'true');
  }
  slotView.setChildrenProvider?.(() => editor.read.value().children);

  let syncingSelection = false;
  const { bridge, controller } = createMountedViewController(
    editable,
    editor,
    slotView,
    (flag) => {
      syncingSelection = flag;
    }
  );

  // Batch initial document mount in a single C++ HTML parse before attaching to host.
  slotView.mountAll(editor.read.value().children);
  host.appendChild(editable);
  slotView.attach?.(editable, options.scrollContainer);

  let editablesMap = EDITOR_TO_DOM_EDITABLE.get(editor);

  if (!editablesMap) {
    editablesMap = new Map();
    EDITOR_TO_DOM_EDITABLE.set(editor, editablesMap);
  }
  editablesMap.set('main', editable);
  EDITOR_TO_ELEMENT.set(editor, editable);
  EDITOR_TO_DOM_ROOT.set(editor, editable);
  const win = doc.defaultView;

  if (win) {
    EDITOR_TO_WINDOW.set(editor, win);
  }

  const { decorationDriver } = options;
  let unsubViewportDeco: (() => void) | null = null;

  if (decorationDriver) {
    decorationDriver.sync(editable, editor, controller);
    if (slotView.onViewportChange) {
      unsubViewportDeco = slotView.onViewportChange(() => {
        if (!destroyed) {
          decorationDriver.sync(editable, editor, controller);
        }
      });
    }
  }

  const onCommit = (_ed: AnyEditor, rawCommit: unknown): void => {
    reconcileMountedCommit(
      controller,
      rawCommit as MountCommitLike,
      decorationDriver
    );
  };

  const kernel = getEditorKernel(editor);
  let unsubFallback: (() => void) | null = null;
  let attachedToKernelDom = false;

  if (kernel?.dom) {
    kernel.dom.mountedView = bridge;
    kernel.dom.onMountCommit = onCommit;
    attachedToKernelDom = true;
  } else {
    unsubFallback = editor.subscribeCommit((commit) => {
      onCommit(editor, commit);
    });
  }

  const detachInput = attachMountInputController(
    controller,
    options,
    () => syncingSelection
  );

  const initialSel = editor.read.selection.value();

  if (options.autoFocus) {
    editable.focus();
  }
  if (initialSel) {
    controller.syncDOMSelection(initialSel, true);
  }

  let destroyed = false;

  const focus = (focusOpts?: { preventScroll?: boolean }): void => {
    if (destroyed) return;
    editable.focus(focusOpts);
    const sel = editor.read.selection.value();

    if (sel) {
      controller.syncDOMSelection(sel, true);
    }
  };

  const flush = (): void => {
    if (destroyed) return;
    slotView.mountAll(editor.read.value().children);
    if (decorationDriver) {
      decorationDriver.sync(editable, editor, controller);
    }
    const sel = editor.read.selection.value();

    if (sel) {
      controller.syncDOMSelection(sel, true);
    }
  };

  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    detachInput();
    if (unsubViewportDeco) {
      unsubViewportDeco();
      unsubViewportDeco = null;
    }
    if (attachedToKernelDom && kernel?.dom) {
      if (kernel.dom.mountedView === bridge) {
        kernel.dom.mountedView = null;
      }
      if (kernel.dom.onMountCommit === onCommit) {
        kernel.dom.onMountCommit = undefined;
      }
    }
    if (unsubFallback) {
      unsubFallback();
      unsubFallback = null;
    }
    decorationDriver?.destroy();
    slotView.destroy?.();
    const editables = EDITOR_TO_DOM_EDITABLE.get(editor);

    if (editables?.get('main') === editable) {
      editables.delete('main');
      if (editables.size === 0) {
        EDITOR_TO_DOM_EDITABLE.delete(editor);
      }
    }
    if (EDITOR_TO_ELEMENT.get(editor) === editable) {
      EDITOR_TO_ELEMENT.delete(editor);
    }
    if (EDITOR_TO_DOM_ROOT.get(editor) === editable) {
      EDITOR_TO_DOM_ROOT.delete(editor);
    }
    EDITOR_TO_WINDOW.delete(editor);
    editable.replaceChildren();
    editable.remove();
  };

  return {
    destroy,
    dom: editable,
    flush,
    focus,
    getBlockElement: (index: number) => slotView.getBlockElement(index),
  };
};
