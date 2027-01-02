'use client';

import { cn } from 'cn';
import { GripVertical, LockIcon, PlusIcon } from 'lucide-react';
import {
  blocksIn,
  span,
  byId,
  CalloutPlugin,
  chainAt,
  definePlugin,
  DetailsPlugin,
  elementOf,
  type ElementNode,
  FootnoteDefinitionPlugin,
  hasPlugin,
  inject,
  isElementNode,
  keymap,
  lifecycleFacet,
  type NodeKey,
  pluginElementType,
  point,
  provide,
  replace,
  valueOf,
  select,
  selectionOf,
  widthOf,
} from 'platejs';
import {
  BLOCK_LINK_KEYS,
  dndBlockSelection,
  dndHasTableCellSelection,
  dndInsertBlockBelow,
  dndIsDraggable,
  dndSelectBlocks,
} from 'platejs/dnd';
import {
  createExternalDropBridge,
  createPointerDragController,
  DndPlugin,
  resolveSpatialDrop,
  setDndDropIndicatorState,
  setExternalDragGhost as setGhost,
  snapshotSpatialBlocks,
  startNativeBlockDrag,
  useDndDropIndicator,
  useExternalDropHandler,
} from 'platejs/dnd/react';
import {
  blurEditor,
  focusEditor,
  mountedOf,
  mountsOf,
  type Mounted,
} from 'platejs/dom';
import { LockPlugin, isLocked, isOwnLocked } from 'platejs/lock';
import {
  type Editor,
  openComboboxTrigger,
  slotView,
  type SlotProps,
  useEditorFocused,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import { TablePlugin, tableSelection } from 'platejs/table';
import * as React from 'react';
import { createPortal } from 'react-dom';

import {
  BlockMenuFooter,
  dropBlocks,
  HandleActionsMenu,
  listDepth as depth,
  placeBlockHandle,
} from '@/registry/components/editor/block-handle-menu';
import {
  copyBlockLink,
  formatBlockTypeLabel,
  readMenuBlocks,
} from '@/registry/components/editor/block-meta';
import {
  useCoarsePointer,
  useEditorOverlayOpen,
  useFloatingToolbarYielded,
  useYieldFloatingToolbar,
} from '@/registry/components/editor/toolbar-overlay';
import { observeResize } from '@/registry/lib/resize-observer';

export { BLOCK_LINK_KEYS, DUPLICATE_BLOCK_KEYS } from 'platejs/dnd';
export {
  DndPlugin,
  DndExternalDropProvider,
  type ExternalDropEdge,
  type ExternalDropHandler,
} from 'platejs/dnd/react';
export * from '@/registry/components/editor/block-handle-menu';
export {
  type BlockMenuMetadata,
  BlockMenuMetadataProvider,
  copyBlockLink,
  formatBlockTypeLabel,
  useBlockMenuMetadata,
} from '@/registry/components/editor/block-meta';
export const BLOCK_MENU_KEYS = 'mod+/';

function ghost(doc: Document, label: string, snippet?: string) {
  const card = doc.createElement('div');
  card.className =
    'pointer-events-none fixed top-0 left-0 z-50 max-w-64 truncate rounded-lg border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md';
  card.inert = true;
  card.style.transform = 'translateY(-200%)';
  card.textContent = label;
  if (snippet !== undefined) {
    card.dataset.compactDragPreview = '';
    const line = doc.createElement('div');
    line.className = 'truncate text-xs text-muted-foreground';
    line.textContent = snippet;
    card.append(line);
  }
  doc.body.append(card);
  return card;
}

export function setExternalDragGhost(
  event: React.DragEvent | DragEvent,
  { icon, label }: { icon?: string | null; label: string }
) {
  if (!event.dataTransfer) return;
  const doc =
    event.currentTarget instanceof Node
      ? (event.currentTarget.ownerDocument ?? document)
      : document;
  const card = ghost(doc, icon ? `${icon} ${label}` : label);
  setGhost(event.dataTransfer, card);
  requestAnimationFrame(() => card.remove());
}

export function startBlockDrag(
  editor: Editor,
  event: React.DragEvent,
  element: ElementNode,
  knownKey?: NodeKey
) {
  if (!event.dataTransfer) return;
  const handle = event.currentTarget as HTMLElement;
  const host = handle.closest('[data-editor]');
  // Another view of the editor can have the focus, and it does not show this handle.
  const own = [...mountsOf(editor)].find((view) => view.host === host);
  const key = knownKey ?? own?.closest(handle)?.[0];
  startNativeBlockDrag(editor, event as React.DragEvent<HTMLElement>, element, {
    key,
  });
  const snippet = (node: ElementNode): string =>
    node.children
      .slice(0, 8)
      .map((child) => (isElementNode(child) ? snippet(child) : child.text))
      .join(' ')
      .slice(0, 120);
  const card = ghost(
    event.currentTarget.ownerDocument,
    formatBlockTypeLabel(element),
    snippet(element)
  );
  setGhost(event.dataTransfer, card, { offsetX: 16, offsetY: 16 });
  requestAnimationFrame(() => card.remove());
}

// The trailing handle moves an entire list branch. Its horizontal travel
// changes nesting in the same transaction as the move.
function touchDrag(
  mounted: Mounted,
  key: NodeKey,
  down: PointerEvent,
  tap: () => void
) {
  const { editor, host, view, root } = mounted;
  const source = elementOf(editor, key);
  const win = host.ownerDocument.defaultView;
  if (!source || !win) return undefined;
  const keys = [...(dndBlockSelection(editor, key)?.keys ?? [key])];
  const base = depth(source.node);
  if (base && keys.length === 1) {
    let pos = source.end + 1;
    while (pos < editor.doc.size(source.root)) {
      const next = chainAt(editor, point(pos + 1, source.root)).at(-1);
      if (!next || next.at !== pos || depth(next.node) <= base) break;
      keys.push(next.key);
      pos += widthOf(editor.state, next.node);
    }
  }
  const rtl = win.getComputedStyle(host).direction === 'rtl';
  let scroller: HTMLElement | null = host;
  while (
    scroller &&
    (scroller.scrollHeight <= scroller.clientHeight + 1 ||
      !/^(auto|scroll)$/.test(win.getComputedStyle(scroller).overflowY))
  ) {
    scroller = scroller.parentElement;
  }
  const signalOwner = new AbortController();
  const options = { signal: signalOwner.signal, capture: true };
  let frame = 0;
  let preview: HTMLElement | undefined;
  let entries: ReturnType<typeof snapshotSpatialBlocks> = [];
  let bounds: DOMRect | undefined;
  let hit: ReturnType<typeof resolveSpatialDrop> = null;
  let delta = 0;
  let pointer = down;
  const blocks = keys.map((k) => view.elementOf(k));
  const paint = () => {
    const { clientX: x, clientY: y } = pointer;
    if (!preview) return;
    preview.style.transform = `translate(${x - 110}px,${y - 54}px)`;
    hit = resolveSpatialDrop(entries, x, y, 0, { columns: false });
    if (!hit || keys.includes(hit.key)) {
      hit = null;
      setDndDropIndicatorState(editor, null);
      return;
    }
    const { line } = hit;
    const target = elementOf(editor, hit.key);
    const previous =
      hit.position === 'after'
        ? target
        : target && target.at > 0
          ? chainAt(editor, point(target.at - 1, target.root)).at(-1)
          : null;
    const steps = Math.trunc(((x - down.clientX) * (rtl ? -1 : 1)) / 24);
    const indent = base
      ? Math.max(1, Math.min(depth(previous?.node) + 1, base + steps))
      : 0;
    delta = indent - base;
    const shift = Math.max(0, Math.min(line.width - 48, (indent - 1) * 24));
    setDndDropIndicatorState(editor, {
      ...line,
      left: line.left + (rtl ? 0 : shift),
      width: line.width - shift,
    });
  };
  const measure = () => {
    bounds = scroller?.getBoundingClientRect();
    entries = snapshotSpatialBlocks(editor, undefined, root, undefined, bounds);
    paint();
  };
  const scroll = () => {
    if (!preview) return;
    const y = pointer.clientY;
    const top = Math.max(0, bounds?.top ?? 0) + 48;
    const bottom = Math.min(win.innerHeight, bounds?.bottom ?? Infinity) - 48;
    const dy = y < top ? y - top : Math.max(0, y - bottom);
    if (dy) (scroller ?? win).scrollBy(0, Math.max(-14, Math.min(14, dy)));
    frame = win.requestAnimationFrame(scroll);
  };
  const stop = () => {
    signalOwner.abort();
    win.cancelAnimationFrame(frame);
    preview?.remove();
    preview = undefined;
    for (const block of blocks) block?.removeAttribute('data-editor-dragging');
    setDndDropIndicatorState(editor, null);
  };
  const move = (event: PointerEvent) => {
    if (event.pointerId !== down.pointerId) return;
    pointer = event;
    if (preview) {
      paint();
      return;
    }
    const dx = event.clientX - down.clientX;
    if (Math.hypot(dx, event.clientY - down.clientY) < 5) return;
    if (!keys.every((k) => dndIsDraggable(editor, k))) {
      stop();
      return;
    }
    blurEditor(editor);
    const label = formatBlockTypeLabel(source.node);
    const snippet = blocks[0]?.textContent?.slice(0, 120);
    preview = ghost(host.ownerDocument, label, snippet);
    preview.dataset.mobileDragGhost = 'live';
    for (const block of blocks) block?.setAttribute('data-editor-dragging', '');
    measure();
    win.addEventListener('scroll', measure, options);
    win.addEventListener('resize', measure, options);
    frame = win.requestAnimationFrame(scroll);
  };
  const up = (event: PointerEvent) => {
    if (event.pointerId !== down.pointerId) return;
    const moved = !!preview;
    stop();
    if (!moved) tap();
    else if (hit) dropBlocks(editor, keys, editor, hit, rtl, delta);
  };
  win.addEventListener('pointermove', move, options);
  win.addEventListener('pointerup', up, options);
  win.addEventListener('blur', stop, { signal: signalOwner.signal });
  win.addEventListener('pointercancel', stop, options);
  return stop;
}
const DND_BLOCK_STYLES = `
html[data-block-dragging] * { cursor: grabbing !important; }
[data-editor="true"] [data-editor-node="element"][data-actions-open] { --node-selection-tint: transparent; }
[data-editor="true"] [data-editor-node="element"] {
  &[data-editor-dragging] { opacity: 0.5; }
  &:is([data-actions-open], [data-gutter-active], [data-block-link-target]) {
    border-radius: var(--radius-md);
    background-color: color-mix(in oklab, var(--accent) 70%, transparent);
    outline: 1px solid var(--ring);
    outline-offset: 2px;
  }
  &[data-block-link-target] {
    background-color: color-mix(in oklab, var(--primary) 12%, transparent);
    outline-color: var(--primary);
  }
}
`;

function gutterKey(editor: Editor, key: NodeKey) {
  const block = elementOf(editor, key);
  if (!block) return null;
  const path = chainAt(editor, point(block.start, block.root));
  const parent = path.at(-2);
  if (
    parent &&
    block.at === parent.start &&
    [CalloutPlugin, DetailsPlugin, FootnoteDefinitionPlugin].some(
      (plugin) =>
        hasPlugin(editor, plugin) &&
        parent.node.type === pluginElementType(editor, plugin)
    )
  ) {
    return parent.key;
  }
  const cell = path.find((item) => item.node.type === 'tableCell');
  if (
    cell &&
    cell.at === path.find((item) => item.node.type === 'tableRow')?.start &&
    !block.node.indent &&
    !block.node.listType
  ) {
    return null;
  }
  return dndIsDraggable(editor, key) || isLocked(editor, key) ? key : null;
}

const panes = new Map<HTMLElement, Mounted>();
const openers = new WeakMap<HTMLElement, (key: NodeKey) => void>();

function Gutter(props: {
  mounted: Mounted;
  nodeKey: NodeKey;
  mobile: boolean;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  onHover: () => void;
  onLeave: () => void;
  held: React.RefObject<boolean>;
  onTouch: (event: PointerEvent) => void;
}) {
  const { mounted, nodeKey, mobile, open, onClose, held } = props;
  const { host, editor, view } = mounted;
  const gutter = React.useRef<HTMLDivElement>(null);
  const handle = React.useRef<HTMLButtonElement>(null);
  const external = useExternalDropHandler();
  const block = useEditorSelector((current) => elementOf(current, nodeKey), {
    equalityFn: (a, b) =>
      a === b || !!(a && b && a.node === b.node && a.at === b.at),
  });
  const locked = useEditorSelector((current) => isLocked(current, nodeKey));
  const own = useEditorSelector((current) => isOwnLocked(current, nodeKey));
  const top =
    block && chainAt(editor, point(block.start, block.root)).length === 1;
  const el = view.elementOf(nodeKey);
  const rtl = !!el && getComputedStyle(el).direction === 'rtl';

  React.useLayoutEffect(() => {
    const box = gutter.current;
    if (!box || !el) return undefined;
    const place = () => {
      if (!held.current) placeBlockHandle(box, el, mobile, rtl);
    };
    place();
    el.toggleAttribute('data-actions-open', open);
    // The gutter is a sibling of the editable, outside the plugin's drop listeners.
    const detach =
      external &&
      !block?.root &&
      createExternalDropBridge(editor, box, {
        columns: false,
        accept: external.canDrop,
        onTarget: (hit) => setDndDropIndicatorState(editor, hit?.line ?? null),
        onDrop: (dataTransfer, { key, position }, event) =>
          external.onDrop({
            dataTransfer,
            editor,
            event,
            target: {
              key,
              position: position === 'before' ? 'before' : 'after',
            },
          }),
      });
    const stop = observeResize([host, el], place);
    const win = host.ownerDocument.defaultView;
    win?.addEventListener('scroll', place, true);
    return () => {
      if (detach) detach();
      stop();
      win?.removeEventListener('scroll', place, true);
      el.removeAttribute('data-actions-open');
      el.removeAttribute('data-gutter-active');
    };
  }, [block, editor, external, el, held, host, mobile, open, rtl]);

  if (!block || !el) return null;
  const label = own
    ? 'Locked block actions'
    : locked
      ? 'Locked by parent actions'
      : 'Drag block';
  const active = (value: boolean) =>
    el.toggleAttribute('data-gutter-active', value);
  return (
    <div
      ref={gutter}
      className={cn(
        'absolute z-50 flex select-none print:hidden',
        mobile
          ? 'w-8'
          : 'editor-gutterLeft flex! max-sm:hidden! pointer-coarse:hidden! [@media(hover:none)]:hidden!',
        mobile === rtl && '-translate-x-full'
      )}
      data-slot={mobile ? 'mobile-block-handle' : 'block-gutter'}
      data-dnd-gutter-for={nodeKey}
      data-editor-selectable=""
      contentEditable={false}
      onPointerEnter={props.onHover}
      onPointerLeave={props.onLeave}
    >
      <div
        className="flex items-center"
        onPointerEnter={() => active(true)}
        onPointerLeave={() => active(false)}
        onFocus={() => active(true)}
        onBlur={() => active(false)}
      >
        {!mobile && top && !locked && (
          <button
            type="button"
            className="flex h-6 w-4.5 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent"
            aria-label="Add block below"
            data-editor-prevent-deselect=""
            onClick={() => {
              if (!dndInsertBlockBelow(editor, nodeKey)) return;
              focusEditor(editor);
              if (hasPlugin(editor, 'slashCommand')) {
                openComboboxTrigger(editor, '/', { insertTrigger: false });
              }
            }}
          >
            <PlusIcon className="size-4" />
          </button>
        )}
        <button
          ref={handle}
          className={cn(
            'flex touch-none items-center justify-center rounded-sm text-muted-foreground hover:bg-accent aria-expanded:bg-accent',
            mobile ? 'size-8' : 'h-6 w-4.5',
            locked ? 'text-amber-700' : 'cursor-grab'
          )}
          type="button"
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={mobile ? 'Block actions' : label}
          title="Drag to move, click for actions"
          draggable={own}
          data-block-drag={nodeKey}
          data-editor-prevent-deselect=""
          data-editor-selectable=""
          onClick={(event) => {
            if (!mobile || event.detail === 0) {
              (open ? onClose : props.onOpen)();
            }
          }}
          onContextMenu={(event) => {
            dndSelectBlocks(editor, nodeKey);
            const popup = new MouseEvent('contextmenu', event.nativeEvent);
            if (host.parentElement?.dispatchEvent(popup) === false) {
              event.preventDefault();
            }
          }}
          onPointerDown={(event) => {
            if (mobile && event.button === 0) {
              event.preventDefault();
              props.onTouch(event.nativeEvent);
            }
          }}
          onDragStart={(event) => {
            active(false);
            onClose();
            startBlockDrag(editor, event, block.node, nodeKey);
          }}
        >
          {locked ? (
            <LockIcon className="size-3.5" />
          ) : (
            <GripVertical className="size-4" />
          )}
        </button>
      </div>
      {open && (
        <HandleActionsMenu
          className="inset-0"
          footer={<BlockMenuFooter />}
          nodeKey={nodeKey}
          open
          rtl={rtl}
          triggerRef={handle}
          onOpenChange={(next) => {
            if (!next) onClose();
          }}
        />
      )}
    </div>
  );
}

function DropIndicator({ mounted }: { mounted: Mounted }) {
  const { activeEdgeDrop: edge, indicator: line } = useDndDropIndicator();
  if ((!line && !edge) || mountedOf(mounted.editor) !== mounted) return null;
  const { host } = mounted;
  if (edge) {
    return createPortal(
      <div
        data-external-edge-drop={edge.side}
        className="pointer-events-none fixed z-50 rounded-xl border-2 border-dashed border-editor-primary/60 bg-editor-primary/10 p-3"
        style={{
          ...edge.rect,
          width: 144,
          left: edge.rect.left - (edge.side === 'right' ? 144 : 0),
        }}
      >
        {edge.label ?? 'Open beside'}
      </div>,
      host.ownerDocument.body
    );
  }
  if (!line) return null;
  const horizontal = line.orientation === 'horizontal';
  return createPortal(
    <div
      className="pointer-events-none fixed top-0 left-0 z-50 rounded-full bg-editor-primary/70"
      data-drop-indicator={horizontal ? 'y' : 'x'}
      style={{
        height: line.height,
        width: line.width,
        transform: `translate(${line.left}px, ${line.top}px)`,
      }}
    >
      <div
        className="absolute -top-1 -left-1 size-2 rounded-full border-2 border-editor-primary bg-background"
        data-drop-indicator-terminal=""
      />
    </div>,
    host.ownerDocument.body
  );
}

function useHash({ editor, host, view }: Mounted) {
  React.useEffect(() => {
    const win = host.ownerDocument.defaultView;
    if (!win) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active: Element | null = null;
    const clear = () => {
      clearTimeout(timer);
      active?.removeAttribute('data-block-link-target');
    };
    const show = () => {
      clear();
      const id = decodeHash(win.location.hash.slice(1));
      if (!id) return;
      const key =
        byId(editor, id) ??
        byId(editor, id.replace(/^heading-/, '')) ??
        (id as NodeKey);
      active = view.elementOf(key);
      if (active) {
        active.scrollIntoView({ block: 'center' });
        active.setAttribute('data-block-link-target', '');
        timer = setTimeout(clear, 2200);
      }
    };
    const frame = win.requestAnimationFrame(show);
    win.addEventListener('hashchange', show);
    return () => {
      clear();
      win.cancelAnimationFrame(frame);
      win.removeEventListener('hashchange', show);
    };
  }, [editor, host, view]);
}
const decodeHash = (raw: string) => {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
};

function Handles({ mounted }: { mounted: Mounted }) {
  const { editor, host, view, root } = mounted;
  const mobile = useCoarsePointer(host.ownerDocument);
  const focused = useEditorFocused();
  const held = React.useRef(false);
  const touch = React.useRef<(() => void) | undefined>(undefined);
  React.useEffect(() => () => touch.current?.(), []);
  const [hover, setHover] = React.useState<NodeKey | null>(null);
  const [menu, setMenu] = React.useState<NodeKey | null>(null);
  const [grace, setGrace] = React.useState(false);
  const { yielded } = useFloatingToolbarYielded('desktop');
  const hidden = useEditorOverlayOpen() || yielded;
  useYieldFloatingToolbar(!!menu);
  useHash(mounted);
  const frozen = React.useSyncExternalStore(
    (cb) => {
      host.addEventListener('editor-dom-freeze-change', cb);
      return () => host.removeEventListener('editor-dom-freeze-change', cb);
    },
    () =>
      host.dataset.inkFrozen === 'true' ||
      host.dataset.editorDrawActive === 'true',
    () => false
  );
  const selected = useEditorSelector(
    (current) => {
      const sel = selectionOf(current);
      if (sel?.kind === 'node') return sel.keys;
      if (
        dndHasTableCellSelection(current) ||
        (hasPlugin(current, TablePlugin) &&
          (tableSelection(current)?.cells.length ?? 0) > 1)
      ) {
        return null;
      }
      if (mobile && sel?.kind === 'text') {
        const key = chainAt(current, sel.range.anchor).at(-1)?.key;
        if (key) return [key];
      }
      return [];
    },
    {
      dependsOn: 'selection',
      equalityFn: (a, b) =>
        a === b ||
        !!(a && b && a.length === b.length && a.every((k, i) => b[i] === k)),
    }
  );
  const [locked, setLocked] = React.useState(() =>
    hasPlugin(editor, LockPlugin)
      ? blocksIn(editor, span(0, editor.doc.size(root), root))
          .filter((b) => b.node.locked)
          .map((b) => b.key)
      : []
  );
  React.useLayoutEffect(() => {
    if (!hasPlugin(editor, LockPlugin)) return undefined;
    const keys = new Set(locked);
    return editor.subscribe(({ dirty, after }) => {
      let changed = false;
      for (const key of dirty) {
        const node = elementOf(after, key);
        const own = !!node?.node.locked && node.root === root;
        if (keys.has(key) === own) continue;
        if (own) keys.add(key);
        else keys.delete(key);
        changed = true;
      }
      if (changed) setLocked([...keys]);
    });
  }, [editor, root, locked]);
  const open = (key: NodeKey) => {
    view.elementOf(key)?.scrollIntoView({ block: 'nearest' });
    dndSelectBlocks(editor, key);
    setMenu(key);
  };
  const keyboard = React.useEffectEvent(open);
  React.useLayoutEffect(() => {
    openers.set(host, keyboard);
    return () => {
      openers.delete(host);
    };
  }, [host]);
  React.useLayoutEffect(() => {
    if (hidden) host.setAttribute('data-editor-overlay-open', 'true');
    return () => host.removeAttribute('data-editor-overlay-open');
  }, [hidden, host]);
  const enter = (key: NodeKey | null) => {
    setHover(key);
    setGrace(false);
  };
  const leave = () => {
    if (!held.current) setGrace(true);
  };
  React.useEffect(() => {
    if (!grace) return undefined;
    const timer = setTimeout(() => {
      if (!held.current) setHover(null);
    }, 175);
    return () => clearTimeout(timer);
  }, [grace]);
  React.useLayoutEffect(() => {
    if (!hover || hidden || frozen) return undefined;
    const el = view.elementOf(hover);
    el?.setAttribute('data-hovered', '');
    el?.toggleAttribute('data-hover-grace', grace);
    return () => {
      el?.removeAttribute('data-hovered');
      el?.removeAttribute('data-hover-grace');
    };
  }, [hover, hidden, frozen, view, grace]);
  const moving = React.useEffectEvent((event: PointerEvent) => {
    if (held.current || event.buttons || hidden || frozen || menu) return;
    if (event.pointerType === 'touch' || !(event.target instanceof Element)) {
      return;
    }
    let target: Element | null = event.target;
    if (target === host || !host.contains(target)) {
      if (target.closest('[data-dnd-gutter-for]')) return;
      if (target !== host && target.closest('[data-editor=true]')) return;
      const style = getComputedStyle(host);
      const sign = style.direction === 'rtl' ? -1 : 1;
      const box = host.getBoundingClientRect();
      const edge =
        (sign < 0 ? box.right : box.left) +
        sign * (Number.parseFloat(style.paddingInlineStart) || 0);
      const distance = (edge - event.clientX) * sign;
      if (distance < 0 || distance > 45) {
        leave();
        return;
      }
      target = host.ownerDocument.elementFromPoint(edge + sign, event.clientY);
    }
    const entry = mounted.closest(target);
    if (entry) enter(gutterKey(editor, entry[0]));
  });
  React.useLayoutEffect(() => {
    const owner = host.parentElement;
    if (!owner || mobile) return undefined;
    const ctrl = new AbortController();
    const opts = { capture: true, signal: ctrl.signal };
    let last: PointerEvent | undefined;
    let muted: PointerEvent | undefined;
    const track = (event: PointerEvent) => {
      if (muted) {
        const dx = event.clientX - muted.clientX;
        if (Math.hypot(dx, event.clientY - muted.clientY) < 4) return;
      }
      muted = undefined;
      last = event;
      moving(event);
    };
    const hide = () => {
      muted = last;
      setHover(null);
    };
    owner.addEventListener('pointerover', track, opts);
    owner.addEventListener('pointermove', track, opts);
    owner.addEventListener('pointerleave', leave, opts);
    host.addEventListener('keydown', hide, opts);
    const doc = host.ownerDocument;
    const html = doc.documentElement;
    let pointer: number;
    let keys: readonly NodeKey[] = [];
    let cursor = '';
    let other: Mounted | undefined;
    // Pointer capture keeps event.target on the source even over another view.
    const route = (event: PointerEvent) => {
      const { clientX: x, clientY: y, pointerId, type } = event;
      if (controller.phase === 'idle' || pointerId !== pointer) return;
      if (panes.size === 1 && !other) return;
      const next = [...panes.values()].find(({ host: el }) => {
        if (el.ownerDocument !== doc || el.contains(host)) return false;
        const r = el.getBoundingClientRect();
        return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
      });
      if (other && other !== next) setDndDropIndicatorState(other.editor, null);
      other = next;
      const pane = other ?? mounted;
      const { editor: dest, host: target } = pane;
      const writable = !dest.readOnly && target.contentEditable !== 'false';
      // The spatial engine measures the focused view of a shared root.
      if (writable && mountedOf(dest, pane) !== pane) {
        target.focus({ preventScroll: true });
      }
      if (!other) return;
      setDndDropIndicatorState(editor, null);
      const exclude = dest === editor ? new Set(keys) : undefined;
      const rows = writable
        ? snapshotSpatialBlocks(dest, undefined, other.root, exclude)
        : [];
      const columns = !!dest.state.schema.nodes.columnGroup;
      const hit = resolveSpatialDrop(rows, x, y, 0, { columns });
      if (type === 'pointerup' && controller.phase === 'dragging') {
        controller.cancel();
        const rtl = getComputedStyle(target).direction === 'rtl';
        if (hit) dropBlocks(editor, keys, dest, hit, rtl);
      } else setDndDropIndicatorState(dest, hit?.line ?? null);
    };
    doc.addEventListener('pointermove', route, opts);
    doc.addEventListener('pointerup', route, opts);
    const controller = createPointerDragController(editor, owner, {
      source: ({ target, pointerId }) => {
        if (!(target instanceof Element)) return null;
        const button = target.closest<HTMLElement>('[data-block-drag]');
        const key = button?.dataset.blockDrag as NodeKey | undefined;
        if (!key || !view.elementOf(key)) return null;
        if (!dndIsDraggable(editor, key)) return null;
        pointer = pointerId;
        keys = dndBlockSelection(editor, key)?.keys ?? [];
        return key;
      },
      onTarget: (hit) => {
        const dragging = controller.phase === 'dragging';
        if (held.current !== dragging) {
          held.current = dragging;
          if (dragging) {
            ({ cursor } = html.style);
            setMenu(null);
          }
          html.style.cursor = dragging ? 'grabbing' : cursor;
          html.toggleAttribute('data-block-dragging', dragging);
          for (const key of keys) {
            view
              .elementOf(key)
              ?.toggleAttribute('data-editor-dragging', dragging);
          }
        }
        if (!dragging && other) {
          setDndDropIndicatorState(other.editor, null);
          other = undefined;
        }
        if (!other) setDndDropIndicatorState(editor, hit?.line ?? null);
      },
    });
    return () => {
      ctrl.abort();
      controller.destroy();
    };
  }, [editor, host, mobile, view, mounted]);
  if (!selected || frozen) return null;
  const visible = new Set<NodeKey>();
  if (menu) visible.add(menu);
  if (!mobile) {
    if (hover && !hidden) visible.add(hover);
    for (const key of [...selected, ...locked]) visible.add(key);
  } else if (focused && selected[0]) visible.add(selected[0]);
  return [...visible].map((key) => (
    <Gutter
      key={key}
      mounted={mounted}
      mobile={mobile}
      nodeKey={key}
      open={key === menu}
      onOpen={() => open(key)}
      onClose={() => setMenu(null)}
      onHover={() => enter(key)}
      onLeave={leave}
      held={held}
      onTouch={(event) => {
        touch.current = touchDrag(mounted, key, event, () => open(key));
      }}
    />
  ));
}

function DndAfterEditable({ mounted }: SlotProps) {
  const readOnly = useEditorReadOnly();
  React.useLayoutEffect(() => {
    if (!mounted) return undefined;
    panes.set(mounted.host, mounted);
    return () => {
      panes.delete(mounted.host);
    };
  }, [mounted]);
  if (!mounted) return null;
  return (
    <>
      {createPortal(
        <style data-dnd-styles="">{DND_BLOCK_STYLES}</style>,
        mounted.host.ownerDocument.head
      )}
      {!readOnly && <Handles mounted={mounted} />}
      {!mounted.root && <DropIndicator mounted={mounted} />}
    </>
  );
}
function ensureBlockIds({ editor }: { editor: Editor }) {
  if (editor.readOnly || hasPlugin(editor, 'sync')) return;
  const { children } = valueOf(editor);
  if (!children.some((node) => isElementNode(node) && !node.id)) return;
  const selection = selectionOf(editor);
  editor.update(
    (tx) => {
      let at = 0;
      for (const node of children) {
        const end = at + widthOf(tx.state, node);
        if (isElementNode(node) && !node.id) {
          replace(tx, at, end, undefined, [
            { ...node, id: crypto.randomUUID().slice(0, 10) },
          ]);
        }
        at = end;
      }
      if (selection) select(tx, selection);
    },
    { save: false }
  );
}

const dndUiPlugin = definePlugin({
  key: 'dnd-ui',
  build: () => [
    provide(lifecycleFacet, { mount: ensureBlockIds }),
    inject(() => ({ attrs: { 'data-node-type': 'callout' } }), ['callout'], []),
    keymap(DndPlugin.key, {
      copyBlockLink: {
        keys: [BLOCK_LINK_KEYS.apple, BLOCK_LINK_KEYS.other],
        handler: ({ editor }) => {
          const block = readMenuBlocks(editor)[0]?.[0];
          if (!block) return false;

          void copyBlockLink(editor, block);
          return true;
        },
      },
      openBlockMenu: {
        keys: BLOCK_MENU_KEYS,
        handler: ({ editor }) => {
          if (editor.readOnly) return false;

          const key = readMenuBlocks(editor)[0]?.[1];
          if (!key) return false;
          const host = mountedOf(editor, {
            root: elementOf(editor, key)?.root,
          })?.host;
          const show = host && openers.get(host);
          const active = host?.ownerDocument.activeElement;
          if (!show || active?.closest('.cm-editor, input, textarea, select')) {
            return false;
          }
          show(key);
          return true;
        },
      },
    }),
    slotView('afterEditable', DndAfterEditable),
  ],
});

export const DndKit = [DndPlugin, dndUiPlugin];
