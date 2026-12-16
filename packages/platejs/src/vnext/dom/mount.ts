import type { Descendant, Editor, NodeKey } from '../core';
import { createForeignSurfaceRegistry } from './foreign-surface';
import { attachInputController } from './input';
import {
  createLinearSlotView,
  reconcileCommitToDOM,
  toDOMPoint,
} from './reconciler';
import { createToroidalSlotView } from './toroidal';
import type {
  DecorationDriver,
  DOMSyncTrack,
  MountedEditorHandle,
  MountEditorOptions,
} from './types';

/**
 * Zero-React DOM mount entrypoint for `platejs/dom`.
 * Supports direct SSR adoption (`adopt: true`), single O(changed-path) NodeKey tree-diff
 * reconciliation, 4-lane DOM-first rendering, and opt-in toroidal virtualization.
 */
export function mountEditor(
  host: HTMLElement,
  editor: Editor,
  options: MountEditorOptions = {}
): MountedEditorHandle {
  const adopt = options.adopt === true;
  const doc = host.ownerDocument;
  const editable = adopt ? host : doc.createElement('div');
  const { root } = options;
  let activeDecorations = options.decorations;
  const appliedAttrKeys = new Set<string>();

  const applyEditableAttrs = (
    attrs: Readonly<Record<string, string | undefined>> | undefined
  ) => {
    for (const prevKey of appliedAttrKeys) {
      if (!attrs || attrs[prevKey] === undefined) {
        editable.removeAttribute(prevKey);
        appliedAttrKeys.delete(prevKey);
      }
    }
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== undefined && !k.toLowerCase().startsWith('on')) {
          editable.setAttribute(k, v);
          appliedAttrKeys.add(k);
        }
      }
    }
  };

  editable.setAttribute('contenteditable', options.readOnly ? 'false' : 'true');
  editable.setAttribute('role', 'textbox');
  editable.setAttribute('aria-multiline', 'true');
  editable.setAttribute('data-editor-root', root ?? 'main');
  if (options.spellCheck !== undefined) {
    editable.spellcheck = options.spellCheck;
    editable.setAttribute('spellcheck', String(options.spellCheck));
  }
  if (!adopt && options.className) editable.className = options.className;
  if (options.placeholder) {
    editable.setAttribute('data-placeholder', options.placeholder);
  }
  applyEditableAttrs(options.attributes);

  const { domSpec } = options;
  const foreignSurfaces =
    options.foreignSurfaces ?? createForeignSurfaceRegistry();
  let decorationDriver: DecorationDriver | null = null;
  let decorationDriverLoading = false;

  const resolveKey = (node: Descendant): NodeKey =>
    editor.read.key(node, root) ?? (0 as unknown as NodeKey);

  const slotView = options.virtualize
    ? createToroidalSlotView(editable, domSpec, options.widgetHooks, {
        kit: () => editor.kit,
        schema: editor.kit.schema,
        viewportHeightPx: options.viewportHeightPx,
      })
    : createLinearSlotView(
        editable,
        domSpec,
        options.widgetHooks,
        () => editor.kit.schema,
        () => editor.kit
      );

  if (slotView.isVirtualized) {
    editable.setAttribute('data-editor-virtualized', 'true');
    slotView.setBlockAccess?.(
      (idx) => editor.read.blockAt(idx, root),
      () => editor.read.blockCount(root)
    );
  }
  slotView.setChildrenProvider?.(() => editor.read.children(root));

  const syncWidgets = () => {
    if (!options.widgetHooks?.onSyncHoles) return;
    const holes = slotView.getActiveHoles?.();
    if (holes) {
      options.widgetHooks.onSyncHoles(holes);
    }
  };

  const syncDecorations = () => {
    if (!activeDecorations) {
      decorationDriver?.sync(editable, [], () => null);
      return;
    }
    if (!decorationDriver) {
      if (!decorationDriverLoading) {
        decorationDriverLoading = true;
        void import('./highlights').then((mod) => {
          decorationDriverLoading = false;
          if (destroyed) return;
          decorationDriver = mod.createHighlightDecorationDriver();
          syncDecorations();
        });
      }
      return;
    }
    const ranges = activeDecorations(editor);
    decorationDriver.sync(editable, ranges, (pt) =>
      toDOMPoint(slotView, pt, null, (idx) => editor.read.blockAt(idx, root))
    );
  };

  const autoForeignDisposers = new Map<HTMLElement, () => void>();
  const syncForeignSurfaces = () => {
    const hasCustomElements = Boolean(
      domSpec?.element || editor.kit.domElementSpecs.size > 0
    );
    if (
      !hasCustomElements &&
      autoForeignDisposers.size === 0 &&
      foreignSurfaces.entries().length === 0
    ) {
      return;
    }
    for (const [el, dispose] of autoForeignDisposers) {
      if (!el.isConnected || !editable.contains(el)) {
        dispose();
        autoForeignDisposers.delete(el);
      }
    }
    if (!hasCustomElements) return;
    const existingEls = new Set<HTMLElement>(
      foreignSurfaces.entries().map((e) => e.element)
    );
    for (const el of editable.querySelectorAll('[data-foreign-surface]')) {
      const htmlEl = el as HTMLElement;
      if (existingEls.has(htmlEl)) continue;
      const kind = htmlEl.getAttribute('data-foreign-surface');
      const dispose = foreignSurfaces.register({
        element: htmlEl,
        kind:
          kind === 'external-text' ||
          kind === 'nested-editor' ||
          kind === 'foreign-widget'
            ? kind
            : 'foreign-widget',
      });
      autoForeignDisposers.set(htmlEl, dispose);
    }
  };

  const initialChunks = editor.read.chunks(root);
  const initialChildren =
    slotView.isVirtualized && initialChunks ? [] : editor.read.children(root);
  if (!adopt) host.appendChild(editable);
  if (slotView.isVirtualized) {
    slotView.attach?.(
      editable,
      options.scrollContainer ?? (adopt ? editable.parentElement : host)
    );
  }
  if (adopt && !slotView.isVirtualized && slotView.adoptAll) {
    slotView.adoptAll(initialChildren, resolveKey, initialChunks);
  } else {
    slotView.mountAll(initialChildren, resolveKey, initialChunks);
  }
  if (!slotView.isVirtualized) {
    slotView.attach?.(
      editable,
      options.scrollContainer ?? (adopt ? editable.parentElement : host)
    );
  }
  syncForeignSurfaces();
  syncDecorations();

  const inputController = attachInputController(
    editable,
    editor,
    slotView,
    foreignSurfaces,
    options
  );

  const unsubViewport = slotView.onViewportChange?.(() => {
    syncForeignSurfaces();
    syncDecorations();
  });

  const unsubCommit = editor.subscribe((commit) => {
    if (commit.sessionSwapped) {
      inputController.onSessionSwapped();
    }
    // Invalidate any armed native insert on concurrent remote/programmatic commits
    inputController.invalidatePendingNativeInsert();
    const track: DOMSyncTrack = {
      node: inputController.getCachedSelectionAnchor(),
      structural: false,
      written: false,
    };
    const structureChanged = reconcileCommitToDOM(
      slotView,
      editor,
      commit,
      root,
      resolveKey,
      track,
      (blockIdx) => inputController.markDeferredCompositionBlock(blockIdx)
    );
    if (
      commit.sessionSwapped ||
      commit.kitChanged ||
      track.structural === true
    ) {
      syncForeignSurfaces();
    }
    if (activeDecorations) {
      syncDecorations();
    }
    if (
      (commit.selectionChanged || structureChanged) &&
      commit.meta.origin !== 'dom:selection'
    ) {
      inputController.syncSelectionToDOM(track);
    }
  });

  if (options.autoFocus) {
    editable.focus();
  }

  let destroyed = false;

  return {
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      inputController.destroy();
      unsubCommit();
      unsubViewport?.();
      decorationDriver?.destroy();
      decorationDriver = null;
      for (const dispose of autoForeignDisposers.values()) {
        dispose();
      }
      autoForeignDisposers.clear();
      slotView.destroy?.();
      if (!adopt) {
        editable.replaceChildren();
        editable.remove();
      }
    },
    dom: editable,
    flush: () => {
      if (destroyed) return;
      slotView.mountAll(
        editor.read.children(root),
        resolveKey,
        editor.read.chunks(root)
      );
      syncForeignSurfaces();
      syncDecorations();
      inputController.syncSelectionToDOM();
    },
    focus: (focusOpts) => {
      if (!destroyed) editable.focus(focusOpts);
    },
    foreignSurfaces,
    getActiveHoles: () => slotView.getActiveHoles?.() ?? new Map(),
    getBlockElement: (index) => slotView.getBlockElement(index),
    getMountedCount: () => slotView.getMountedCount(),
    getSelection: () => editor.read.selection(),
    highlightsAtPoint: (x, y) =>
      decorationDriver?.highlightsAtPoint?.(x, y) ?? [],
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
    updateOptions: (patch) => {
      if (destroyed) return;
      if ('readOnly' in patch) {
        const ro = Boolean(patch.readOnly);
        editable.setAttribute('contenteditable', ro ? 'false' : 'true');
        inputController.updateReadOnly(ro);
      }
      if ('className' in patch && !adopt) {
        editable.className = patch.className ?? '';
      }
      if ('placeholder' in patch) {
        if (patch.placeholder) {
          editable.setAttribute('data-placeholder', patch.placeholder);
        } else {
          editable.removeAttribute('data-placeholder');
        }
      }
      if ('spellCheck' in patch) {
        if (patch.spellCheck !== undefined) {
          editable.spellcheck = patch.spellCheck;
          editable.setAttribute('spellcheck', String(patch.spellCheck));
        } else {
          editable.removeAttribute('spellcheck');
        }
      }
      if ('attributes' in patch) {
        applyEditableAttrs(patch.attributes);
      }
      if ('onSemanticClick' in patch) {
        inputController.updateSemanticClick(patch.onSemanticClick);
      }
      if ('decorations' in patch) {
        activeDecorations = patch.decorations;
        syncDecorations();
      }
    },
  };
}
