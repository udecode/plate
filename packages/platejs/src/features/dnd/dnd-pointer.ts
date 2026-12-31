import {
  allowsTransfer,
  chainAt,
  type Editor,
  elementOf,
  type FacetNode,
  move,
  type NodeKey,
  point,
  pressFacet,
  provide,
  select,
  selectionOf,
  span,
} from '../../core';
import { textblockOf } from '../../core/read';
import {
  domEvents,
  focusEditor,
  type Mounted,
  writeDataTransferFragment,
} from '../../dom';
import { isLocked } from '../lock';

export type DndDropEdge = 'bottom' | 'left' | 'right' | 'top';

export type DndDropIndicator = Readonly<{
  edge: DndDropEdge;
  key: NodeKey;
  rect: Readonly<{
    height: number;
    left: number;
    top: number;
    width: number;
  }>;
}>;

interface ActiveBrowserDrag {
  readonly editor: Editor;
  readonly keys: readonly NodeKey[];
  readonly root?: string;
}

const DRAG_KEY_MIME = 'application/x-editor-block-keys';
const indicatorByEditor = new WeakMap<Editor, DndDropIndicator | null>();
const indicatorListeners = new WeakMap<Editor, Set<() => void>>();
let activeDrag: ActiveBrowserDrag | null = null;

const notifyIndicator = (editor: Editor): void => {
  const listeners = indicatorListeners.get(editor);
  if (!listeners) return;
  for (const listener of listeners) listener();
};

export const readDropIndicator = (editor: Editor): DndDropIndicator | null =>
  indicatorByEditor.get(editor) ?? null;

export const setDropIndicator = (
  editor: Editor,
  indicator: DndDropIndicator | null
): void => {
  indicatorByEditor.set(editor, indicator);
  notifyIndicator(editor);
};

export const subscribeDropIndicator = (
  editor: Editor,
  listener: () => void
): (() => void) => {
  let set = indicatorListeners.get(editor);
  if (!set) {
    set = new Set();
    indicatorListeners.set(editor, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
  };
};

const isVoidBlock = (editor: Editor, key: NodeKey): boolean => {
  const block = elementOf(editor.state, key);
  if (!block) return false;
  const spec = editor.state.schema.nodes[block.node.type];
  return Boolean(spec?.void && !spec.inline);
};

const resolveDropEdge = (
  host: HTMLElement,
  clientX: number,
  clientY: number
): DndDropEdge => {
  const rect = host.getBoundingClientRect();
  const relY = rect.height > 0 ? (clientY - rect.top) / rect.height : 0.5;
  const relX = rect.width > 0 ? (clientX - rect.left) / rect.width : 0.5;
  if (relX < 0.08 && rect.width > 120) return 'left';
  if (relX > 0.92 && rect.width > 120) return 'right';
  return relY < 0.5 ? 'top' : 'bottom';
};

const resolveTopLevelBlockKey = (
  mounted: Mounted,
  target: EventTarget | null
): readonly [NodeKey, HTMLElement] | null => {
  let cur = mounted.closest(target);
  if (!cur) return null;
  const { state } = mounted.editor;
  const isTop = (key: NodeKey): boolean => {
    const block = textblockOf(state, key);
    return (
      !!block && chainAt(state, point(block.start, block.root)).length === 1
    );
  };
  while (cur && !isTop(cur[0])) {
    const parent = cur[1].parentElement;
    if (!parent || !mounted.host.contains(parent)) break;
    const next = mounted.closest(parent);
    if (!next || next[0] === cur[0]) break;
    cur = next;
  }
  return cur;
};

/** Pointer selection and void-block click handling without raw DOM selection writes. */
export const pointerInputSlots: readonly FacetNode[] = [
  provide(pressFacet, (tx, key) => {
    const block = elementOf(tx.state, key);
    if (!block) return false;
    const spec = tx.state.schema.nodes[block.node.type];
    if (spec?.void && !spec.inline) {
      select(tx, { kind: 'node', keys: [key], mode: 'block' });
      return true;
    }
    return false;
  }),
  domEvents({
    pointerdown: ({ editor, event, mounted }) => {
      if (event.button !== 0 || editor.readOnly) return false;
      const hit = mounted.closest(event.target);
      if (!hit) return false;
      const [key] = hit;
      if (!isVoidBlock(editor, key)) return false;
      editor.update(
        (tx) => {
          select(tx, { kind: 'node', keys: [key], mode: 'block' });
        },
        { save: false }
      );
      focusEditor(editor, { root: mounted.root });
      return true;
    },
  }),
];

/** Native HTML5 block drag-and-drop handlers using Wave 2A domEvents and core verbs. */
export const dndInputSlots: readonly FacetNode[] = [
  ...pointerInputSlots,
  domEvents({
    dragstart: ({ editor, event, mounted }) => {
      if (editor.readOnly || !event.dataTransfer) return;
      const sel = selectionOf(editor.state);
      let keys: readonly NodeKey[] = [];
      if (sel?.kind === 'node' && sel.keys.length > 0) {
        ({ keys } = sel);
      } else {
        const hit = resolveTopLevelBlockKey(mounted, event.target);
        if (hit && isVoidBlock(editor, hit[0])) {
          keys = [hit[0]];
        }
      }
      if (keys.length === 0) return;
      if (keys.some((k) => isLocked(editor, k))) {
        // native-override: cancel dragging locked blocks before browser starts drag session
        event.preventDefault();
        return;
      }
      const firstKey = keys[0];
      const lastKey = keys.at(-1);
      if (!firstKey || !lastKey) return;
      const first = elementOf(editor.state, firstKey);
      const last = elementOf(editor.state, lastKey);
      if (!first || !last) return;
      const range = span(first.at, last.end + 1, first.root);
      if (!allowsTransfer(editor, 'move', range)) return;

      activeDrag = { editor, keys, root: first.root };
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData(DRAG_KEY_MIME, JSON.stringify(keys));
      const slice = editor.state.doc.slice(range);
      writeDataTransferFragment(editor, event.dataTransfer, slice);
    },

    dragover: ({ editor, event, mounted }) => {
      if (!activeDrag || editor.readOnly) return false;
      const hit = resolveTopLevelBlockKey(mounted, event.target);
      if (!hit) {
        setDropIndicator(editor, null);
        return false;
      }
      const [targetKey, targetEl] = hit;
      if (activeDrag.keys.includes(targetKey)) {
        setDropIndicator(editor, null);
        return false;
      }
      const rect = targetEl.getBoundingClientRect();
      const edge = resolveDropEdge(targetEl, event.clientX, event.clientY);
      setDropIndicator(editor, {
        key: targetKey,
        edge,
        rect: {
          top: rect.top,
          left: rect.left,
          width: rect.width,
          height: rect.height,
        },
      });
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'move';
      }
      return true;
    },

    dragleave: ({ editor, event, mounted }) => {
      const related = event.relatedTarget as Node | null;
      if (related && mounted.host.contains(related)) return;
      setDropIndicator(editor, null);
    },

    drop: ({ editor, event, mounted }) => {
      const drag = activeDrag;
      const indicator = readDropIndicator(editor);
      activeDrag = null;
      setDropIndicator(editor, null);
      if (!drag || editor.readOnly) return false;

      const hit = indicator
        ? ([indicator.key, null] as const)
        : resolveTopLevelBlockKey(mounted, event.target);
      if (!hit) return false;
      const targetKey = hit[0];
      if (drag.editor !== editor || drag.keys.includes(targetKey)) return false;

      const targetBlock = elementOf(editor.state, targetKey);
      if (!targetBlock || isLocked(editor, targetKey)) return false;

      const edge: DndDropEdge = indicator?.edge ?? 'bottom';
      const destPos =
        edge === 'top' || edge === 'left'
          ? targetBlock.at
          : targetBlock.end + 1;
      const dest = point(destPos, targetBlock.root);

      const res = editor.updateResult(
        (tx) => {
          for (const key of drag.keys) {
            if (tx.state.doc.node(key)) {
              move(tx, key, dest);
            }
          }
          select(tx, { kind: 'node', keys: drag.keys, mode: 'block' });
        },
        { merge: false }
      );
      if (res.status !== 'refused') {
        focusEditor(editor, { root: targetBlock.root });
        return true;
      }
      return false;
    },

    dragend: ({ editor }) => {
      activeDrag = null;
      setDropIndicator(editor, null);
    },
  }),
];

/** Browser drag runtime controller for drop-indicator subscriptions and active drag state. */
export function dragRuntime() {
  return {
    clearIndicator: (editor: Editor) => setDropIndicator(editor, null),
    readIndicator: readDropIndicator,
    subscribeIndicator: subscribeDropIndicator,
  };
}
