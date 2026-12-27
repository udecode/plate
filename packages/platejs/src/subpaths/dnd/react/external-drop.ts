import {
  blockAt as plateBlockAt,
  InsertData,
  type Point,
  selectionGet,
  textInsertAt,
  type TextSelection,
} from '../../../core';
import { elOf } from '../../../dom/dom-tree';
import {
  DRAG_INDEX_MIME,
  DRAG_SESSION_MIME,
  hasActiveDragSession,
} from '../../../dom/drag-registry';
import { fromDOMPoint } from '../../../dom/input/points';
import { caretPointFromCoords } from '../../../dom/pointer';
import {
  isEventOwnedByEditable,
  normalizeRoot,
} from '../../../react/plate-view-shared';
import {
  mountOverlays,
  type OverlayRenderer,
  type ViewFeature,
} from '../../../react/view-features';

const ATTACHED_DROP_EDITABLES =
  /*#__PURE__*/
  new WeakSet<HTMLElement>();

/** ManagedSlotHost overlay handling external HTML/text drops onto an editable (deduplicated per editable). */
export const externalDropOverlay: OverlayRenderer = (_host, view) => {
  const { editable: el, editor } = view;
  const root = normalizeRoot(view.root);
  if (ATTACHED_DROP_EDITABLES.has(el)) return () => {};
  ATTACHED_DROP_EDITABLES.add(el);
  let disposed = false;
  const isReadOnly = () => view.readOnly || editor.state.readOnly;
  const doc = el.ownerDocument;
  const focus = () => {
    if (doc.activeElement !== el) el.focus({ preventScroll: true });
  };
  const prepare = () => {
    const a = doc.activeElement;
    if (a instanceof HTMLElement && a !== el && el.contains(a)) a.blur();
    focus();
  };
  const onDrop = (rawEv: Event) => {
    const ev = rawEv as DragEvent;
    const dt = ev.dataTransfer;
    if (
      ev.defaultPrevented ||
      isReadOnly() ||
      !isEventOwnedByEditable(el, ev.target) ||
      elOf(ev.target)?.closest('[data-foreign-surface]') ||
      !dt ||
      dt.files?.length ||
      hasActiveDragSession(doc) ||
      dt.types.includes(DRAG_SESSION_MIME) ||
      dt.types.includes(DRAG_INDEX_MIME) ||
      dt.types.includes('application/x-editor-fragment')
    ) {
      return;
    }
    const text = dt.getData('text/plain') ?? '';
    if (!text && !dt.getData('text/html')) return;
    // native-override: handle external drag-and-drop HTML or text insertion through model pipeline
    ev.preventDefault();
    if (root !== undefined) ev.stopPropagation();
    const hit =
      ev.clientX || ev.clientY
        ? caretPointFromCoords(doc, ev.clientX, ev.clientY)
        : null;
    const dropPt =
      hit && el.contains(hit.node) && isEventOwnedByEditable(el, hit.node)
        ? fromDOMPoint(
            el,
            (i) => plateBlockAt(editor, i, root),
            hit.node,
            hit.offset
          )
        : null;
    const sel = selectionGet(editor);
    const target = dropPt ??
      (sel?.kind === 'text' && normalizeRoot(sel.root) === root
        ? sel.anchor
        : null) ?? { offset: 0, path: [0, 0] };
    const caret = (pt: Point): TextSelection => ({
      anchor: pt,
      focus: pt,
      kind: 'text',
      ...(root !== undefined && { root }),
    });
    prepare();
    if (dropPt) {
      editor.tx((tx) => tx.setSelection(caret(dropPt)), {
        origin: 'dom:drop',
        save: false,
      });
    }
    const before = editor.state.docVersion;
    const inserted =
      editor.tx((tx) => tx.run(InsertData, dt), {
        origin: 'dom:drop',
        tags: ['drop'],
      }) || editor.state.docVersion !== before;
    if (!inserted && text && !disposed && !isReadOnly()) {
      prepare();
      editor.tx(
        (tx) => {
          textInsertAt(tx, target, text, root);
          tx.setSelection(
            caret({ offset: target.offset + text.length, path: target.path })
          );
        },
        { origin: 'dom:drop', tags: ['drop'] }
      );
    }
    focus();
    queueMicrotask(() => {
      if (el.isConnected) focus();
    });
  };
  el.addEventListener('drop', onDrop);
  return () => {
    disposed = true;
    el.removeEventListener('drop', onDrop);
    ATTACHED_DROP_EDITABLES.delete(el);
  };
};

/** View feature enabling external HTML and plain-text drag-and-drop insertion. */
export const externalDrop = (): ViewFeature => ({
  mount: (view) => mountOverlays([externalDropOverlay], view),
  name: 'externalDrop',
  optionsKey: 'default',
});
