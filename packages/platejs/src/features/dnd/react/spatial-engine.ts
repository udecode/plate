import {
  allowsTransfer,
  chainAt,
  elementOf,
  isElementNode,
  move,
  point,
  removeNode,
  span,
  unwrap,
  type Block,
  type Editor,
  type NodeKey,
  type Transaction,
} from '../../../core';
import { mountedOf } from '../../../dom';
import { containsLocked, isLocked } from '../../lock';
import { getLockRuntime, isRootLockedInRuntime } from '../../lock/state';

/** Placement edge relative to a target block during spatial drag-and-drop. */
export type DropPosition = 'before' | 'after' | 'left' | 'right';

/** Viewport-captured bounding box for one draggable or targetable block. */
export type SpatialBlockEntry = Readonly<{
  key: NodeKey;
  top: number;
  bottom: number;
  left: number;
  right: number;
  columnKey?: NodeKey | null;
}>;

/** Resolved drop target and rendered indicator line geometry for a pointer position. */
export type SpatialDropTarget = Readonly<{
  key: NodeKey;
  position: DropPosition;
  line: Readonly<{
    top: number;
    left: number;
    width: number;
    height: number;
    orientation: 'horizontal' | 'vertical';
  }>;
}>;

type Entry = SpatialBlockEntry & {
  children?: Entry[];
  lanes?: Entry[];
  leading?: boolean;
  trailing?: boolean;
};
type Options = Readonly<{
  columns?: boolean;
  dragged?: ReadonlySet<NodeKey>;
  descendants?: ReadonlySet<NodeKey>;
  locked?: ReadonlySet<NodeKey>;
}>;
type Band = { top: number; bottom: number; cells: Entry[] };
type Index = { options: Options; bands: Band[] };
const indexes = new WeakMap<readonly Entry[], Index>();
const defaults: Options = {};
const heldBoxes = new WeakMap<readonly Entry[], DOMRect[]>();

// Index each viewport once. Overlapping containers have separate indexes.
function bandsOf(entries: readonly Entry[], options: Options) {
  const prior = indexes.get(entries);
  const old = prior?.options;
  if (
    prior &&
    old?.dragged === options.dragged &&
    old?.descendants === options.descendants &&
    old?.locked === options.locked
  ) {
    return prior.bands;
  }
  const bands: Band[] = [];
  const events: Array<{ y: number; cell: Entry }> = [];
  for (const cell of entries) {
    const { top, bottom, left, right, key } = cell;
    if (
      bottom <= top ||
      right <= left ||
      options.dragged?.has(key) ||
      options.descendants?.has(key) ||
      options.locked?.has(key)
    ) {
      continue;
    }
    events.push({ y: top, cell }, { y: bottom, cell });
  }
  events.sort((a, b) => a.y - b.y);
  const open = new Set<Entry>();
  let last = 0;
  for (const { y, cell } of events) {
    if (y > last && open.size) {
      const cells = [...open];
      const prev = bands.at(-1);
      // Flat inputs have no group box. A flush continuation of a lane shares its row with shorter siblings.
      if (
        prev?.bottom === last &&
        prev.cells.length > 1 &&
        cells.some(
          (c) =>
            c.top === last &&
            prev.cells.some(
              (p) =>
                p.bottom === last && p.left === c.left && p.right === c.right
            )
        )
      ) {
        for (const p of prev.cells) {
          if (cells.every((c) => c.left >= p.right || c.right <= p.left)) {
            cells.push(p);
          }
        }
      }
      bands.push({
        top: last,
        bottom: y,
        cells: cells.sort((a, b) => a.left - b.left),
      });
    }
    if (cell.top === y) open.add(cell);
    else open.delete(cell);
    last = y;
  }
  indexes.set(entries, { options, bands });
  return bands;
}

function nearest<T>(items: T[], at: number, start: keyof T, end: keyof T) {
  let lo = 0;
  let hi = items.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (Number(items[mid][end]) <= at) lo = mid + 1;
    else hi = mid;
  }
  if (
    lo &&
    at < Number(items[lo][start]) &&
    at - Number(items[lo - 1][end]) <= Number(items[lo][start]) - at
  ) {
    lo -= 1;
  }
  return items[lo];
}

/** Finds the closest eligible block and indicator in viewport coordinates. */
export function resolveSpatialDrop(
  entries: readonly Entry[],
  x: number,
  y: number,
  scrollDelta = 0,
  options: Options = defaults
): SpatialDropTarget | null {
  const band = nearest(
    bandsOf(entries, options),
    y + scrollDelta,
    'top',
    'bottom'
  );
  if (!band) return null;
  const cell = nearest(band.cells, x, 'left', 'right');
  const { key, left, right, top, bottom, lanes, children } = cell;
  const local = y + scrollDelta;
  if (local >= top && local <= bottom) {
    const outer =
      (cell.leading && local <= top + 3) ||
      (cell.trailing && local >= bottom - 3);
    const inner = lanes?.length
      ? nearest(lanes, x, 'left', 'right').children
      : children;
    if (
      inner?.length &&
      !outer &&
      (lanes ||
        inner.some(
          (c) =>
            c.left <= x && x <= c.right && c.top <= local && local <= c.bottom
        ))
    ) {
      const hit = resolveSpatialDrop(inner, x, y, scrollDelta, options);
      if (hit) return hit;
    }
  }
  const width = right - left;
  const height = bottom - top;
  const fraction = (x - left) / width;
  if (
    !lanes &&
    options.columns !== false &&
    fraction >= 0 &&
    fraction <= 1 &&
    (fraction <= 0.08 || fraction >= 0.92)
  ) {
    const start = fraction < 0.5;
    return {
      key,
      position: start ? 'left' : 'right',
      line: {
        top: top - scrollDelta,
        left: start ? left : right,
        height,
        width: 2,
        orientation: 'vertical',
      },
    };
  }
  const above = y + scrollDelta <= top + height / 2;
  return {
    key,
    position: above ? 'before' : 'after',
    line: {
      top: (above ? top : bottom) - scrollDelta,
      left,
      width,
      height: 2,
      orientation: 'horizontal',
    },
  };
}

function inside(source: Block, target: Block) {
  return (
    source.root === target.root &&
    source.at <= target.at &&
    target.end <= source.end
  );
}

function viewportRows(rows: HTMLCollection, top: number) {
  let lo = 0;
  let hi = rows.length - 1;
  if (hi < 12) return 0;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    let i = mid;
    let box = rows[i].getBoundingClientRect();
    while (i > lo && (!box.width || !box.height)) {
      i -= 1;
      box = rows[i].getBoundingClientRect();
    }
    if (!box.width || !box.height || box.bottom < top) lo = mid + 1;
    else hi = i;
  }
  return lo;
}

/** Measures visible blocks and nested column lanes once per layout. */
export function snapshotSpatialBlocks(
  editor: Editor,
  source?: Block,
  root = source?.root,
  excluded: ReadonlySet<NodeKey> = new Set(source && [source.key]),
  bounds?: DOMRect
): readonly Entry[] {
  const mounted = mountedOf(editor, { root });
  const locks = getLockRuntime(editor);
  if (!mounted || isRootLockedInRuntime(locks, root)) return [];
  const { host } = mounted;
  const height = windowOf(host).innerHeight;
  const start = Math.max(0, bounds?.top ?? 0) - 40;
  const end = Math.min(height, bounds?.bottom ?? height) + 40;
  const { doc, schema } = editor.state;
  const held: DOMRect[] = [];
  function collect(
    parent: Element,
    horizontal = false,
    columnKey?: NodeKey,
    owner?: NodeKey
  ) {
    const rows = parent.children;
    const count = rows.length;
    const result: Entry[] = [];
    for (let i = horizontal ? 0 : viewportRows(rows, start); i < count; i++) {
      const el = rows[i];
      const own = mounted?.closest(el);
      if (owner && own?.[0] === owner) {
        result.push(...collect(el, horizontal, columnKey, owner));
        continue;
      }
      const box = el.getBoundingClientRect();
      const { top, bottom, left, right } = box;
      if (!horizontal && top > end && bottom > top && right > left) break;
      if (el.hasAttribute('data-editor-chunk')) {
        if (bottom >= start) result.push(...collect(el));
        continue;
      }
      if (!own || own[1] !== el) continue;
      const [key] = own;
      if (excluded.has(key)) held.push(box);
      if (excluded.has(key) || locks?.lockedKeys.has(key)) continue;
      const node = doc.node(key)?.value;
      if (
        !node ||
        !isElementNode(node) ||
        node.locked ||
        schema.nodes[node.type]?.inline
      ) {
        continue;
      }
      const cell: Entry = { key, top, bottom, left, right, columnKey };
      if (node.type === 'columnGroup') {
        cell.leading =
          !el.previousElementSibling &&
          (parent === host || !parent.previousElementSibling);
        cell.trailing =
          !el.nextElementSibling &&
          (parent === host || !parent.nextElementSibling);
        cell.lanes = collect(el, true, undefined, key)
          .filter((lane) => lane.children?.length)
          .sort((a, b) => a.left - b.left);
      } else if (node.type === 'column' || node.type === 'blockquote') {
        const from = held.length;
        cell.children = collect(el, false, horizontal ? key : columnKey, key);
        if (held.length > from && !cell.children.length) held.push(box);
      }
      if (bottom > top && right > left) result.push(cell);
    }
    return result;
  }
  const entries = collect(host);
  heldBoxes.set(entries, held);
  return entries;
}

function movable(editor: Editor, key: NodeKey) {
  const block = elementOf(editor, key);
  if (
    !block ||
    editor.readOnly ||
    isLocked(editor, key) ||
    containsLocked(editor, [key])
  ) {
    return null;
  }
  return allowsTransfer(
    editor,
    'move',
    span(block.at, block.end + 1, block.root)
  )
    ? block
    : null;
}

function selected(editor: Editor, key: NodeKey) {
  const s = editor.selection;
  const keys = s?.kind === 'node' && s.keys.includes(key) ? s.keys : [key];
  const blocks: Block[] = [];
  for (const id of keys) {
    const block = movable(editor, id);
    if (!block || (blocks.length && blocks[0].root !== block.root)) return [];
    blocks.push(block);
  }
  blocks.sort((a, b) => a.at - b.at);
  const roots: Block[] = [];
  for (const block of blocks) {
    const last = roots.at(-1);
    if (!last || !inside(last, block)) roots.push(block);
  }
  return roots.map((b) => b.key);
}

function parentOf(reader: Editor | Transaction, child: Block) {
  return chainAt(reader, point(child.at, child.root)).at(-1);
}

function prune(tx: Transaction, key: NodeKey) {
  const col = elementOf(tx, key);
  if (!col || col.start !== col.end) return;
  const group = parentOf(tx, col);
  if (!group || group.node.type !== 'columnGroup') return;
  if (group.node.children.length === 1) {
    removeNode(tx, group.key);
    return;
  }
  removeNode(tx, key);
  if (group.node.children.length !== 2) return;
  const only = tx.state.doc.resolve(point(group.start + 1, group.root)).at(-1);
  if (!only) return;
  const sibling = elementOf(tx, only.key);
  if (sibling && sibling.start === sibling.end) {
    removeNode(tx, group.key);
    return;
  }
  unwrap(tx, only.key);
  unwrap(tx, group.key);
}

function commit(
  editor: Editor,
  keys: NodeKey[],
  hit: SpatialDropTarget,
  rtl: boolean
) {
  const to = elementOf(editor, hit.key);
  if (!to || isLocked(editor, to.key)) return false;
  const side = hit.position === 'left' || hit.position === 'right';
  const before = side
    ? (hit.position === 'left') !== rtl
    : hit.position === 'before';
  const parent = side && parentOf(editor, to);
  const column = parent && parent.node.type === 'column' ? parent : null;
  const anchor = column ?? to;
  const dest = before ? anchor.at : anchor.end + 1;
  if (!allowsTransfer(editor, 'drop', span(dest, dest, to.root))) return false;
  if (
    side &&
    (!editor.state.schema.nodes.columnGroup || containsLocked(editor, [to.key]))
  ) {
    return false;
  }
  const columns = new Set<NodeKey>();
  for (const key of keys) {
    const from = movable(editor, key);
    if (!from || inside(from, to) || from.root !== to.root) return false;
    const owner = parentOf(editor, from);
    if (owner?.node.type === 'column') columns.add(owner.key);
  }
  const result = editor.updateResult(
    (tx) => {
      const block = (key: NodeKey) =>
        elementOf(tx, key) ?? tx.refuse('missing-column-item');
      const wrap = (type: string, a: NodeKey, b = a, offset = 0) =>
        tx.step({
          kind: 'wrap',
          shell: { type, children: [] },
          range: span(block(a).at - offset, block(b).end + 1 + offset, to.root),
        });
      for (const key of before ? keys : [...keys].reverse()) {
        const at = block(anchor.key);
        move(tx, key, point(before ? at.at : at.end + 1, to.root));
      }
      if (side) {
        const first = keys[0];
        const last = keys.at(-1) ?? first;
        wrap('column', first, last);
        if (!column) {
          wrap('column', to.key);
          wrap(
            'columnGroup',
            before ? first : to.key,
            before ? to.key : last,
            1
          );
        }
      }
      for (const key of columns) prune(tx, key);
    },
    { merge: false }
  );
  return result.status === 'committed';
}

type Feedback = {
  onTarget?: (target: SpatialDropTarget | null) => void;
  scroller?: HTMLElement;
  columns?: boolean;
};
type DragOptions = Feedback & {
  source: (event: PointerEvent) => NodeKey | null;
  onCommit?: (success: boolean) => void;
};

function windowOf(host: HTMLElement) {
  const win = host.ownerDocument.defaultView;
  if (!win) throw new Error('Drag targets require a window');
  return win;
}
function scrollerOf(host: HTMLElement) {
  const win = windowOf(host);
  for (let el: HTMLElement | null = host; el; el = el.parentElement) {
    if (
      el.scrollHeight > el.clientHeight + 1 &&
      /^(auto|scroll)$/.test(win.getComputedStyle(el).overflowY)
    ) {
      return el;
    }
  }
  return undefined;
}

function track(
  editor: Editor,
  host: HTMLElement,
  options: Feedback,
  keys?: NodeKey[]
) {
  const win = windowOf(host);
  const scroller = options.scroller ?? scrollerOf(host);
  const excluded = new Set(keys);
  const source = keys ? (elementOf(editor, keys[0]) ?? undefined) : undefined;
  const hitOptions = {
    columns: options.columns ?? !!editor.state.schema.nodes.columnGroup,
  };
  const offset = () => win.scrollY + (scroller?.scrollTop ?? 0);
  let frame = 0;
  let x = 0;
  let y = 0;
  let last = 0;
  let dirty = true;
  let stopped = false;
  let entries: readonly Entry[] = [];
  let bounds: DOMRect | undefined;
  function delta() {
    const top = Math.max(0, bounds?.top ?? 0) + 36;
    const bottom = Math.min(win.innerHeight, bounds?.bottom ?? Infinity) - 36;
    return Math.max(
      -24,
      Math.min(24, y < top ? y - top : Math.max(0, y - bottom))
    );
  }
  function schedule() {
    if (!frame && !stopped) frame = win.requestAnimationFrame(refresh);
  }
  function invalidate() {
    dirty = true;
    schedule();
  }
  function refresh() {
    frame = 0;
    if (dirty || last !== offset()) hitAt(x, y);
    const dy = keys && delta();
    if (!dy || stopped) return;
    if (scroller) scroller.scrollTop += dy;
    else win.scrollBy(0, dy);
  }
  function hitAt(clientX: number, clientY: number) {
    x = clientX;
    y = clientY;
    if (dirty || last !== offset()) {
      dirty = false;
      last = offset();
      const rect = scroller?.getBoundingClientRect();
      bounds = rect?.height ? rect : undefined;
      entries = snapshotSpatialBlocks(
        editor,
        source,
        source?.root,
        excluded,
        bounds
      );
    }
    const home = heldBoxes
      .get(entries)
      ?.some((b) => b.left <= x && x <= b.right && b.top <= y && y <= b.bottom);
    const hit = home ? null : resolveSpatialDrop(entries, x, y, 0, hitOptions);
    if (keys && delta()) schedule();
    options.onTarget?.(hit);
    return hit;
  }
  const off = editor.subscribe(invalidate);
  win.addEventListener('scroll', invalidate, true);
  win.addEventListener('resize', invalidate);
  const mounted = mountedOf(editor, { root: source?.root });
  const changes = new win.ResizeObserver(invalidate);
  if (mounted) changes.observe(mounted.host);
  if (scroller) changes.observe(scroller);
  hitAt.stop = () => {
    stopped = true;
    off();
    changes.disconnect();
    win.cancelAnimationFrame(frame);
    win.removeEventListener('scroll', invalidate, true);
    win.removeEventListener('resize', invalidate);
  };
  return hitAt;
}

/** Tracks a block drag until cancellation or a single undoable drop. */
export function createPointerDragController(
  editor: Editor,
  host: HTMLElement,
  options: DragOptions
) {
  const doc = host.ownerDocument;
  const win = windowOf(host);
  let pointer:
    | { id: number; keys: NodeKey[]; x: number; y: number }
    | undefined;
  let hitAt: ReturnType<typeof track> | undefined;
  function cancel() {
    const old = pointer;
    pointer = undefined;
    hitAt?.stop();
    hitAt = undefined;
    if (!old) return;
    if (host.hasPointerCapture(old.id)) host.releasePointerCapture(old.id);
    options.onTarget?.(null);
  }
  function down(e: PointerEvent) {
    if (pointer || e.button !== 0 || !e.isPrimary) return;
    const key = options.source(e);
    const keys = key && selected(editor, key);
    if (keys?.length) {
      pointer = { id: e.pointerId, keys, x: e.clientX, y: e.clientY };
    }
  }
  function update(e: PointerEvent) {
    if (!pointer || e.pointerId !== pointer.id) return;
    const { clientX: x, clientY: y } = e;
    if (!hitAt) {
      if (Math.hypot(x - pointer.x, y - pointer.y) < 5) return;
      if (!pointer.keys.every((key) => movable(editor, key))) {
        cancel();
        return;
      }
      host.setPointerCapture(e.pointerId);
      hitAt = track(editor, host, options, pointer.keys);
    }
    hitAt(x, y);
  }
  function up(e: PointerEvent) {
    if (!pointer || e.pointerId !== pointer.id) return;
    const { keys } = pointer;
    let hit;
    try {
      hit = hitAt?.(e.clientX, e.clientY);
    } finally {
      cancel();
    }
    if (hit) {
      const ok = commit(
        editor,
        keys,
        hit,
        win.getComputedStyle(host).direction === 'rtl'
      );
      options.onCommit?.(ok);
    }
  }
  function lost(e: PointerEvent) {
    if (pointer?.id === e.pointerId) cancel();
  }
  function escape(e: KeyboardEvent) {
    if (e.key === 'Escape') cancel();
  }
  const events = {
    pointermove: update,
    pointerup: up,
    pointercancel: lost,
    lostpointercapture: lost,
  } as const;
  const names = Object.keys(events) as Array<keyof typeof events>;
  host.addEventListener('pointerdown', down);
  for (const name of names) doc.addEventListener(name, events[name], true);
  doc.addEventListener('keydown', escape, true);
  win.addEventListener('blur', cancel);
  return {
    get phase() {
      return hitAt ? 'dragging' : pointer ? 'pending' : 'idle';
    },
    cancel,
    destroy() {
      cancel();
      host.removeEventListener('pointerdown', down);
      for (const name of names) {
        doc.removeEventListener(name, events[name], true);
      }
      doc.removeEventListener('keydown', escape, true);
      win.removeEventListener('blur', cancel);
    },
  };
}

/** Routes accepted native drags to the same targets as pointer drags. */
export function createExternalDropBridge(
  editor: Editor,
  host: HTMLElement,
  options: Feedback & {
    accept?: (data: DataTransfer) => boolean;
    onDrop: (
      data: DataTransfer,
      target: SpatialDropTarget,
      event: DragEvent
    ) => void;
  }
) {
  let hitAt: ReturnType<typeof track> | undefined;
  function reset() {
    if (!hitAt) return;
    hitAt.stop();
    hitAt = undefined;
    options.onTarget?.(null);
  }
  function handle(e: DragEvent) {
    const data = e.dataTransfer;
    if (
      !data ||
      editor.readOnly ||
      !(
        options.accept?.(data) ??
        (data.types.includes('Files') || data.files.length > 0)
      )
    ) {
      reset();
      return;
    }
    hitAt ??= track(editor, host, options);
    const hit = hitAt(e.clientX, e.clientY);
    const block = hit && elementOf(editor, hit.key);
    if (
      !hit ||
      !block ||
      isLocked(editor, block.key) ||
      !allowsTransfer(editor, 'drop', span(block.at, block.end + 1, block.root))
    ) {
      reset();
      return;
    }
    // native-override: only accepted drops replace native file handling
    e.preventDefault();
    if (e.type === 'drop') {
      reset();
      options.onDrop(data, hit, e);
    }
  }
  function leave(e: DragEvent) {
    if (!host.contains(e.relatedTarget as Node | null)) reset();
  }
  host.addEventListener('dragover', handle);
  host.addEventListener('drop', handle);
  host.addEventListener('dragleave', leave);
  return () => {
    reset();
    host.removeEventListener('dragover', handle);
    host.removeEventListener('drop', handle);
    host.removeEventListener('dragleave', leave);
  };
}
