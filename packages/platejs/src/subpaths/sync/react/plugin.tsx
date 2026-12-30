/** @jsxRuntime automatic */
import { type ComponentType, useLayoutEffect, useRef, useState } from 'react';

import type { Editor } from '../../../core/editor';
import { provide } from '../../../core/facet';
import { definePlugin, type PluginHandle } from '../../../core/plugin';
import { span } from '../../../core/read';
import type { Point } from '../../../core/types';
import { viewFacet } from '../../../dom/facets';
import { mountedOf, resolveRangeRect } from '../../../dom/focus';
import type { Mounted } from '../../../dom/mount';
import { slotView } from '../../../react/elements';
import type { SlotProps } from '../../../react/plate-view';
import { usePluginOption } from '../../../react/selectors';
import {
  type SyncPeer,
  SyncPlugin,
  USER_COLOR_COUNT,
  userColorOf,
} from '../../../sync';
import { linkOf, newsOf, syncPeerSelection } from '../../../sync/link';
import { useSyncPeers } from './hooks';

interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}
/** What draws the caret of somebody else gets. Both boxes count from the element around it. */
export interface PeerCaretProps {
  readonly peer: SyncPeer;
  /** The number of the color, as in `::highlight(remote-0)` for what this peer has selected. */
  readonly color: number;
  readonly caret: Box;
  /** The view, for a name that has to stay inside of it. */
  readonly view: Box;
}
const nameOf = ({ data, user }: SyncPeer): string => {
  const { name } = (data ?? {}) as Readonly<Record<string, unknown>>;
  return typeof name === 'string' && name ? name : user;
};
/** A bar with a name on top of it. `--remote-0` to `--remote-7` set the colors. */
export function PeerCaret({ peer, color, caret, view }: PeerCaretProps) {
  const paint = `var(--remote-${color}, hsl(${(color * 360) / USER_COLOR_COUNT} 65% 40%))`;
  const isRight = caret.left - view.left > view.width / 2;
  return (
    <span
      data-remote-caret={peer.writer}
      style={{
        position: 'absolute',
        left: caret.left - 1,
        top: caret.top,
        width: 2,
        height: caret.height,
        background: paint,
      }}
    >
      <span
        style={{
          position: 'absolute',
          [isRight ? 'right' : 'left']: 0,
          // The first line has no room above it.
          [caret.top - view.top < 18 ? 'top' : 'bottom']: '100%',
          padding: '0 4px',
          background: paint,
          color: '#fff',
          font: '500 11px/16px system-ui, sans-serif',
          whiteSpace: 'nowrap',
        }}
      >
        {nameOf(peer)}
      </span>
    </span>
  );
}

/** The box of a caret in one view. The main view of a root also has one where browsers give none. */
function caretIn(mounted: Mounted, { pos, root }: Point) {
  if (mounted.root !== root) return null;
  const { editor, view } = mounted;
  const at = span(pos, undefined, root);
  return mountedOf(editor, { root }) === mounted
    ? resolveRangeRect(editor, at)
    : (view.rects(at)[0] ?? null);
}
interface Shown extends Omit<PeerCaretProps, 'color'> {}
function measure(
  mounted: Mounted,
  layer: HTMLElement,
  peers: readonly SyncPeer[]
): readonly Shown[] {
  const from = layer.getBoundingClientRect();
  const host = mounted.host.getBoundingClientRect();
  const inLayer = ({ left, top, width, height }: Box): Box => ({
    left: left - from.left,
    top: top - from.top,
    width,
    height,
  });
  const view = inLayer(host);
  return peers.flatMap((peer) => {
    const at = syncPeerSelection(mounted.editor, peer.writer)?.caret;
    const box = at && caretIn(mounted, at);
    if (!box) return [];
    const middle = box.top + box.height / 2;
    // A view that scrolls its own content hides what is outside of it.
    const isInside =
      middle >= host.top &&
      middle <= host.bottom &&
      box.left >= host.left - 1 &&
      box.left <= host.right + 1;
    return isInside ? [{ peer, caret: inLayer(box), view }] : [];
  });
}
/** Hears of all that can move a caret in this view. */
function onMoves(editor: Editor, { view }: Mounted, notify: () => void) {
  const stops = [
    view.subscribe(notify),
    newsOf(editor).presence.subscribe(notify),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
const isSame = (a: readonly Shown[], b: readonly Shown[]) =>
  JSON.stringify(a) === JSON.stringify(b);

function Layer({
  editor,
  mounted,
  peers,
  Caret,
}: {
  editor: Editor;
  mounted: Mounted;
  peers: readonly SyncPeer[];
  Caret: ComponentType<PeerCaretProps>;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<readonly Shown[]>([]);
  useLayoutEffect(() => {
    const draw = () => {
      const el = layer.current;
      if (!el) return;
      const next = measure(mounted, el, peers);
      setShown((last) => (isSame(last, next) ? last : next));
    };
    draw();
    return onMoves(editor, mounted, draw);
  }, [editor, mounted, peers]);
  return (
    <div
      ref={layer}
      aria-hidden
      data-remote-carets=""
      style={{ position: 'relative', height: 0, pointerEvents: 'none' }}
    >
      {shown.map(({ peer, ...boxes }) => (
        <Caret
          key={peer.writer}
          peer={peer}
          color={userColorOf(peer.user)}
          {...boxes}
        />
      ))}
    </div>
  );
}
function Carets({ editor, mounted }: SlotProps) {
  const peers = useSyncPeers(editor);
  const Caret = usePluginOption(SyncReactPlugin, 'caret');
  return mounted && Caret && peers.length > 0 ? (
    <Layer editor={editor} mounted={mounted} peers={peers} Caret={Caret} />
  ) : null;
}

/** Options configuring remote peer caret rendering in SyncReactPlugin. */
export interface SyncReactOptions {
  /** Draws the caret of somebody else. Null draws none. */
  readonly caret: ComponentType<PeerCaretProps> | null;
}
const OPTIONS: SyncReactOptions = { caret: PeerCaret };
/** Shows the carets of others in React views, and shares the caret of the view that the user is in. */
export const SyncReactPlugin: PluginHandle<SyncReactOptions> = definePlugin({
  key: 'syncReact',
  requires: [SyncPlugin],
  options: OPTIONS,
  build: () => [
    provide(viewFacet, ({ editor }) => linkOf(editor)?.follow(editor)),
    slotView('afterEditable', Carets),
  ],
});
