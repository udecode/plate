import {
  deleteRange,
  deleteUnit,
  firstBlock,
  historyOf,
  InsertBreak,
  insertText,
  lastBlock,
  type NodeJSON,
  type NodeKey,
  point,
  rangeOf,
  replace,
  select,
  type Selection,
  selectionOf,
  span,
  textOf,
  valueOf,
  visitBlocks,
} from '../core';
import { selectionRoot } from '../core/tree-selection';
import { focusEditor, type Mounted, resolveDOMNode } from '../dom';
import {
  BROWSER_HANDLE_KEY,
  type BrowserHandle,
  type BrowserHandleElement,
} from './browser-handle/types';
import { createCrashCapsuleRecorder } from './crash-capsule';
import type { TestPath, TestRange } from './hyperscript-core';
import { collectSchemaNodeText, createPhysicsMonitor } from './physics';

export { BROWSER_HANDLE_KEY, type BrowserHandle, type BrowserHandleElement };

function toTestRange(
  mounted: Mounted,
  selection: Selection | null
): TestRange | null {
  const selSpan = rangeOf(selection);
  if (!selSpan) return null;
  const rawSelRoot = selectionRoot(selSpan);
  const selRoot = rawSelRoot === 'main' ? undefined : rawSelRoot;
  const viewRoot = mounted.root === 'main' ? undefined : mounted.root;
  if (selRoot !== viewRoot) return null;
  const { doc } = mounted.editor.state;
  const isTextLeafPath = (path: readonly number[]): boolean => {
    const json = valueOf(mounted.editor);
    const rootChildren =
      viewRoot &&
      viewRoot !== 'main' &&
      json.roots &&
      Object.hasOwn(json.roots, viewRoot)
        ? json.roots[viewRoot]
        : json.children;
    let cur: readonly NodeJSON[] | undefined = rootChildren;
    let node: NodeJSON | undefined;
    for (const idx of path) {
      node = cur?.[idx];
      if (!node) return false;
      cur = 'children' in node ? node.children : undefined;
    }
    return Boolean(node && 'text' in node && typeof node.text === 'string');
  };
  const resolvePath = (
    pt: typeof selSpan.anchor,
    fallbackEdge: 'start' | 'end'
  ) => {
    const direct = doc.path(pt);
    if (direct && isTextLeafPath(direct.path)) return direct;
    const first = firstBlock(mounted.editor, viewRoot);
    const last = lastBlock(mounted.editor, viewRoot);
    if (!first || !last) return null;
    if (pt.pos <= first.start) {
      return doc.path(point(first.start, viewRoot, 1));
    }
    if (pt.pos >= last.end) {
      return doc.path(point(last.end, viewRoot, -1));
    }
    return doc.path(
      fallbackEdge === 'start'
        ? point(first.start, viewRoot, 1)
        : point(last.end, viewRoot, -1)
    );
  };
  const a = resolvePath(selSpan.anchor, 'start');
  const f = resolvePath(selSpan.focus, 'end');
  if (!a || !f) return null;
  return {
    anchor: {
      offset: a.offset,
      path: [...a.path],
      ...(viewRoot !== undefined ? { root: viewRoot } : {}),
    },
    focus: {
      offset: f.offset,
      path: [...f.path],
      ...(viewRoot !== undefined ? { root: viewRoot } : {}),
    },
  };
}

function keyAtPath(mounted: Mounted, path: TestPath): NodeKey | null {
  const { doc } = mounted.editor.state;
  const pt = doc.point(path, 0, mounted.root);
  if (!pt || pt.pos >= doc.size(mounted.root)) return null;
  let match: NodeKey | null = null;
  for (const [key, at] of doc.nodes(span(pt.pos, pt.pos + 1, mounted.root))) {
    if (at.pos === pt.pos) match = key;
  }
  return match;
}

/** Attaches a Wave 2A browser inspection and physics handle to a mounted view host. */
export function browserHandle(mounted: Mounted): () => void {
  const { editor, host, root, view } = mounted;
  const doc = host.ownerDocument;
  let isComposing = false;

  const readDOMSelectionRange = (): TestRange | null => {
    const domSel = doc.defaultView?.getSelection?.();
    if (
      !domSel ||
      domSel.rangeCount === 0 ||
      !domSel.anchorNode ||
      !domSel.focusNode ||
      !host.contains(domSel.anchorNode) ||
      !host.contains(domSel.focusNode)
    ) {
      return null;
    }
    const anchor = view.fromDOM(domSel.anchorNode, domSel.anchorOffset, 1);
    const focus = view.fromDOM(domSel.focusNode, domSel.focusOffset, -1);
    if (!anchor || !focus) return null;
    const a = editor.state.doc.path(anchor);
    const f = editor.state.doc.path(focus);
    if (!a || !f) return null;
    return {
      anchor: {
        offset: a.offset,
        path: [...a.path],
        ...(root !== undefined ? { root } : {}),
      },
      focus: {
        offset: f.offset,
        path: [...f.path],
        ...(root !== undefined ? { root } : {}),
      },
    };
  };

  const getSelection = () => toTestRange(mounted, selectionOf(editor));

  const crashCapsule = createCrashCapsuleRecorder({
    getViewport: () => ({
      height: doc.defaultView?.innerHeight ?? 0,
      width: doc.defaultView?.innerWidth ?? 0,
    }),
    initialDoc: valueOf(editor),
    isVirtualized: false,
    root: root ?? 'main',
  });

  const physicsMonitor = createPhysicsMonitor(
    {
      editable: host,
      editor,
      getDOMSelection: readDOMSelectionRange,
      getInputState: () => ({}),
      getModelRange: getSelection,
      isComposing: () => isComposing,
      isVirtualized: false,
      root,
    },
    (violation) => {
      crashCapsule.push({
        kind: 'physics-violation',
        selectionAfter: getSelection(),
        violation,
      });
    }
  );

  const onCompositionStart = () => {
    isComposing = true;
    crashCapsule.push({ kind: 'compositionstart' });
  };
  const onCompositionEnd = () => {
    isComposing = false;
    crashCapsule.push({ kind: 'compositionend' });
  };
  const onFocus = () => {
    physicsMonitor.noteFocus();
    crashCapsule.push({ kind: 'focus' });
  };
  const onBlur = () => {
    physicsMonitor.noteBlur();
    crashCapsule.push({ kind: 'blur' });
  };

  host.addEventListener('compositionstart', onCompositionStart);
  host.addEventListener('compositionend', onCompositionEnd);
  host.addEventListener('focus', onFocus);
  host.addEventListener('blur', onBlur);

  const stopSubscribe = editor.subscribe((receipt) => {
    physicsMonitor.onCommit(receipt);
    crashCapsule.push(
      {
        kind: 'commit',
        selectionAfter: getSelection(),
        stepKinds: receipt.change.steps.map((s) => s.kind),
      },
      valueOf(editor)
    );
  });

  const handle: BrowserHandle = {
    applyValueChange: (value, policy) => {
      const namedRoot =
        root &&
        root !== 'main' &&
        value.roots &&
        Object.hasOwn(value.roots, root)
          ? value.roots[root]
          : undefined;
      const nextChildren: readonly NodeJSON[] =
        (root && root !== 'main' ? namedRoot : value.children) ?? [];
      const tags =
        typeof policy?.tags === 'string'
          ? [policy.tags]
          : policy?.tags
            ? [...policy.tags]
            : undefined;
      editor.update(
        (tx) => {
          replace(tx, 0, tx.state.doc.size(root), root, nextChildren);
        },
        tags ? { tags } : undefined
      );
      view.flush();
    },
    checkPhysics: (opts) => physicsMonitor.check(opts),
    clearCrashCapsule: () => crashCapsule.clear(valueOf(editor)),
    clearPhysicsViolations: () => physicsMonitor.clearViolations(),
    deleteBackward: () => {
      editor.update((tx) => deleteUnit(tx, -1, 'character'));
      view.flush();
    },
    deleteForward: () => {
      editor.update((tx) => deleteUnit(tx, 1, 'character'));
      view.flush();
    },
    deleteSlice: () => {
      editor.update((tx) => deleteRange(tx));
      view.flush();
    },
    exportCrashCapsule: (opts) =>
      crashCapsule.exportCapsule(valueOf(editor), getSelection(), opts),
    flush: () => view.flush(),
    getBlockTexts: () => {
      const json = valueOf(editor);
      const namedRoot =
        root && root !== 'main' && json.roots && Object.hasOwn(json.roots, root)
          ? json.roots[root]
          : undefined;
      const blocks =
        root && root !== 'main' ? (namedRoot ?? []) : json.children;
      return blocks.map((b) => collectSchemaNodeText(b, editor.state.schema));
    },
    getDOMSelection: readDOMSelectionRange,
    getElementByPath: (path) => {
      const key = keyAtPath(mounted, path);
      return key ? resolveDOMNode(editor, key) : null;
    },
    getModelSelection: () => selectionOf(editor),
    getNodeKey: (path) => keyAtPath(mounted, path),
    getPhysicsViolations: () => physicsMonitor.getViolations(),
    getSelection,
    getText: () => {
      let text = '';
      visitBlocks(editor, root, ({ key }) => {
        text += textOf(editor, key);
      });
      return text;
    },
    getValue: () => valueOf(editor),
    insertBreak: () => {
      editor.update((tx) => tx.run(InsertBreak, { soft: false }));
      view.flush();
    },
    insertText: (text) => {
      editor.update((tx) => insertText(tx, text));
      view.flush();
    },
    redo: () => {
      historyOf(editor)?.redo();
      view.flush();
    },
    selectAll: () => {
      const size = editor.state.doc.size(root);
      editor.update((tx) => select(tx, span(0, size, root)), { save: false });
      view.flush();
    },
    selectRange: (range) => {
      const { anchor: rawAnchor, focus: rawFocus } = range;
      const anchor = editor.state.doc.point(
        rawAnchor.path,
        rawAnchor.offset,
        rawAnchor.root ?? root
      );
      const focus = editor.state.doc.point(
        rawFocus.path,
        rawFocus.offset,
        rawFocus.root ?? root
      );
      if (!anchor || !focus) return;
      editor.update((tx) => select(tx, { anchor, focus }), { save: false });
      focusEditor(editor, root ? { root } : undefined);
      view.flush();
    },
    setModelSelection: (selection, policy) => {
      const tags =
        typeof policy?.tags === 'string'
          ? [policy.tags]
          : policy?.tags
            ? [...policy.tags]
            : undefined;
      editor.update((tx) => select(tx, selection), {
        save: false,
        ...(tags ? { tags } : {}),
      });
      view.flush();
    },
    undo: () => {
      historyOf(editor)?.undo();
      view.flush();
    },
    waitForIdle: async () => {
      await new Promise<void>((resolve) => {
        const raf = doc.defaultView?.requestAnimationFrame;
        if (typeof raf === 'function') raf(() => resolve());
        else setTimeout(resolve, 0);
      });
      view.flush();
    },
  };

  // Expose helper to convert a single pos into a Point if needed by callers
  void point;

  (host as unknown as Record<string, unknown>)[BROWSER_HANDLE_KEY] = handle;

  return () => {
    stopSubscribe();
    host.removeEventListener('compositionstart', onCompositionStart);
    host.removeEventListener('compositionend', onCompositionEnd);
    host.removeEventListener('focus', onFocus);
    host.removeEventListener('blur', onBlur);
    const record = host as unknown as Record<string, unknown>;
    if (record[BROWSER_HANDLE_KEY] === handle) {
      record[BROWSER_HANDLE_KEY] = undefined;
    }
  };
}
