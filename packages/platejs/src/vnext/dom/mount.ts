import type { Descendant, Editor, ElementNode, NodeKey, Path } from '../core';
import { createForeignSurfaceRegistry } from './foreign-surface';
import { createHighlightDecorationDriver } from './highlights';
import { defaultElementSpec } from './html-render';
import { attachInputController } from './input';
import {
  collectWidgetHoles,
  createLinearSlotView,
  reconcileCommitToDOM,
  toDOMPoint,
} from './reconciler';
import { createToroidalSlotView } from './toroidal';
import type { DOMSpec, MountedEditorHandle, MountEditorOptions } from './types';

function buildMergedDOMSpec(editor: Editor, override?: DOMSpec): DOMSpec {
  return {
    element: (el: ElementNode, path: Path) => {
      if (override?.element) return override.element(el, path);
      const fromKit = editor.kit.domElementSpecs.get(el.type);
      if (fromKit) return fromKit(el, path);
      return defaultElementSpec(el);
    },
    leaf: (marks, text, path) => {
      if (override?.leaf) return override.leaf(marks, text, path);
      if (editor.kit.domLeafSpecs.length > 0) {
        return editor.kit.domLeafSpecs[0](marks, text, path);
      }
      return {};
    },
  };
}

/**
 * Zero-React DOM mount entrypoint for `platejs/dom`.
 * Single-pass HTML batch mount, surgical CharacterData.replaceData() typing,
 * 4-lane DOM-first rendering (CSS.highlights, semantic spans, ForeignSurfaceRegistry,
 * arbitrary-depth NodeKey widget holes), and opt-in toroidal virtualization.
 */
export function mountEditor(
  host: HTMLElement,
  editor: Editor,
  options: MountEditorOptions = {}
): MountedEditorHandle {
  const doc = host.ownerDocument;
  const editable = doc.createElement('div');
  const { root } = options;

  editable.setAttribute('contenteditable', options.readOnly ? 'false' : 'true');
  editable.setAttribute('role', 'textbox');
  editable.setAttribute('aria-multiline', 'true');
  editable.setAttribute('data-editor-root', root ?? 'main');
  if (options.spellCheck !== undefined) {
    editable.spellcheck = options.spellCheck;
    editable.setAttribute('spellcheck', String(options.spellCheck));
  }
  if (options.className) editable.className = options.className;
  if (options.placeholder) {
    editable.setAttribute('data-placeholder', options.placeholder);
  }
  if (options.attributes) {
    for (const [k, v] of Object.entries(options.attributes)) {
      if (v !== undefined && !k.toLowerCase().startsWith('on')) {
        editable.setAttribute(k, v);
      }
    }
  }

  const domSpec = buildMergedDOMSpec(editor, options.domSpec);
  const foreignSurfaces =
    options.foreignSurfaces ?? createForeignSurfaceRegistry();
  const decorationDriver = createHighlightDecorationDriver();

  const resolveKey = (node: Descendant): NodeKey =>
    editor.read.key(node, root) ?? (0 as NodeKey);

  const slotView = options.virtualize
    ? createToroidalSlotView(editable, domSpec, options.widgetHooks)
    : createLinearSlotView(editable, domSpec, options.widgetHooks);

  if (slotView.isVirtualized) {
    editable.setAttribute('data-editor-virtualized', 'true');
  }
  slotView.setChildrenProvider?.(() => editor.read.children(root));

  const syncWidgets = () => {
    if (!options.widgetHooks?.onSyncHoles) return;
    const holes = collectWidgetHoles(editable, editor.read.children(root));
    options.widgetHooks.onSyncHoles(holes);
  };

  const syncDecorations = () => {
    if (!options.decorations) return;
    const ranges = options.decorations(editor);
    decorationDriver.sync(editable, ranges, (pt) => toDOMPoint(slotView, pt));
  };

  slotView.mountAll(editor.read.children(root), resolveKey);
  host.appendChild(editable);
  slotView.attach?.(editable, options.scrollContainer);
  syncWidgets();
  syncDecorations();

  const unsubViewport = slotView.onViewportChange?.(() => {
    syncWidgets();
    syncDecorations();
  });

  const unsubCommit = editor.subscribe((commit) => {
    const structureChanged = reconcileCommitToDOM(
      slotView,
      editor,
      commit,
      root,
      resolveKey
    );
    if (structureChanged) {
      syncWidgets();
    }
    if (options.decorations) {
      syncDecorations();
    }
  });

  const detachInput = attachInputController(
    editable,
    editor,
    slotView,
    foreignSurfaces,
    options
  );

  if (options.autoFocus) {
    editable.focus();
  }

  let destroyed = false;

  return {
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      detachInput();
      unsubCommit();
      unsubViewport?.();
      decorationDriver.destroy();
      slotView.destroy?.();
      editable.replaceChildren();
      editable.remove();
    },
    dom: editable,
    flush: () => {
      if (destroyed) return;
      slotView.mountAll(editor.read.children(root), resolveKey);
      syncWidgets();
      syncDecorations();
    },
    focus: (focusOpts) => {
      if (!destroyed) editable.focus(focusOpts);
    },
    foreignSurfaces,
    getBlockElement: (index) => slotView.getBlockElement(index),
    getMountedCount: () => slotView.getMountedCount(),
    getSelection: () => editor.read.selection(),
    scrollTo: (scrollTop) => {
      if (slotView.scrollTo) {
        slotView.scrollTo(scrollTop);
      } else if (options.scrollContainer) {
        options.scrollContainer.scrollTop = scrollTop;
      } else if (editable.parentElement) {
        editable.parentElement.scrollTop = scrollTop;
      }
    },
    syncWidgets,
  };
}
