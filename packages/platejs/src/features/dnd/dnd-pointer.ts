import {
  allowsTransfer,
  chainAt,
  type Editor,
  elementOf,
  type FacetNode,
  getPluginViewStore,
  type StateStore,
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
let activeDrag: ActiveBrowserDrag | null = null;
const dragStore = (
  editor: Editor
): StateStore<{ drag?: DndDropIndicator | null }> =>
  getPluginViewStore(editor, 'dnd');
export const readDropIndicator = (editor: Editor) =>
  dragStore(editor).get('drag') ?? null;
export const setDropIndicator = (
  editor: Editor,
  indicator: DndDropIndicator | null
) => dragStore(editor).set('drag', indicator);
export const subscribeDropIndicator = (editor: Editor, listener: () => void) =>
  dragStore(editor).subscribe((current, prev) => {
    if (current.drag !== prev.drag) listener();
  });

const isVoidBlock = (state: Editor['state'], key: NodeKey): boolean => {
  const block = elementOf(state, key);
  const spec = block && state.schema.nodes[block.node.type];
  return Boolean(spec?.void && !spec.inline);
};
const isForeignControl = (target: EventTarget | null, host: HTMLElement) => {
  const node = target instanceof Node ? target : null;
  const el = node instanceof Element ? node : node?.parentElement;
  return Boolean(
    el?.closest('[data-block-drag], [data-dnd-gutter-for]') ||
    (el && el.closest('[data-editor]') !== host)
  );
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
    if (!isVoidBlock(tx.state, key)) return false;
    select(tx, { kind: 'node', keys: [key], mode: 'block' });
    return true;
  }),
  domEvents({
    pointerdown: ({ editor, event, mounted }) => {
      if (
        event.button !== 0 ||
        editor.readOnly ||
        isForeignControl(event.target, mounted.host)
      ) {
        return false;
      }
      const hit = mounted.closest(event.target);
      if (!hit || !isVoidBlock(editor.state, hit[0])) return false;
      editor.update(
        (tx) => select(tx, { kind: 'node', keys: [hit[0]], mode: 'block' }),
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
      if (
        editor.readOnly ||
        !event.dataTransfer ||
        isForeignControl(event.target, mounted.host)
      ) {
        return;
      }
      const sel = selectionOf(editor.state);
      let keys: readonly NodeKey[] = [];
      if (sel?.kind === 'node' && sel.keys.length > 0) {
        ({ keys } = sel);
      } else {
        const hit = resolveTopLevelBlockKey(mounted, event.target);
        if (hit && isVoidBlock(editor.state, hit[0])) keys = [hit[0]];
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
      writeDataTransferFragment(editor, event.dataTransfer, slice, 'drag');
    },

    dragover: ({ editor, event, mounted }) => {
      if (!activeDrag || editor.readOnly) return false;
      const hit = resolveTopLevelBlockKey(mounted, event.target);
      if (!hit || activeDrag.keys.includes(hit[0])) {
        setDropIndicator(editor, null);
        return false;
      }
      const [key, targetEl] = hit;
      const { height, left, top, width } = targetEl.getBoundingClientRect();
      setDropIndicator(editor, {
        edge: resolveDropEdge(targetEl, event.clientX, event.clientY),
        key,
        rect: { height, left, top, width },
      });
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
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
      if (!hit || drag.editor !== editor || drag.keys.includes(hit[0])) {
        return false;
      }
      const targetBlock = elementOf(editor.state, hit[0]);
      if (!targetBlock || isLocked(editor, hit[0])) return false;
      const edge: DndDropEdge = indicator?.edge ?? 'bottom';
      const dest = point(
        edge === 'top' || edge === 'left'
          ? targetBlock.at
          : targetBlock.end + 1,
        targetBlock.root
      );
      const res = editor.updateResult(
        (tx) => {
          for (const key of drag.keys) {
            if (tx.state.doc.node(key)) move(tx, key, dest);
          }
          select(tx, { kind: 'node', keys: drag.keys, mode: 'block' });
        },
        { merge: false }
      );
      if (res.status === 'refused') return false;
      focusEditor(editor, { root: targetBlock.root });
      return true;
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
