import type { Editor } from '../core/editor';
import { provide } from '../core/facet';
import {
  contributionFacet,
  invariantFacet,
  lifecycleFacet,
  pluginStoreFacet,
} from '../core/facets';
import { type MountedHost, viewFacet } from '../core/mounted';
import { definePlugin } from '../core/plugin';
import { ends, isCollapsed, span, widthOf } from '../core/read';
import { hostOf } from '../core/reader';
import type { EditorState, NodeKey, Span } from '../core/types';
import { paintOf, userColorOf } from './color';
import { openLink } from './link';
import {
  KEY,
  linkOf,
  newsOf,
  STATE,
  storeOf,
  type SyncOptions,
} from './link-state';
import { locatePresence, type Pen } from './presence';

/** The element that a range covers from its start to its end. */
function wholeIn(state: EditorState, range: Span): NodeKey | null {
  const { from, to, root } = ends(range);
  for (const [key, { pos }, node] of state.doc.nodes(
    span(from, from + 1, root)
  )) {
    if (pos === from && pos + widthOf(state, node) === to) return key;
  }
  return null;
}
/** Draws what others have selected over the text of each view. The view does not draw again for it. */
const selections = (mounted: MountedHost) => {
  const { editor, view } = mounted;
  const stop = mounted.drawOver(function* items() {
    const { state } = editor;
    const link = linkOf(editor);
    for (const { writer, user } of storeOf(editor).get('peers')) {
      const presence = link?.presences.get(writer);
      const found = presence && locatePresence(state.doc, presence);
      if (!found) continue;
      const color = userColorOf(user);
      for (const [index, range] of found.ranges.entries()) {
        if (isCollapsed(range)) continue;
        const key = found.caret ? null : wholeIn(state, range);
        yield {
          key: `remote:${index}:${writer}`,
          selection: key
            ? { kind: 'node', keys: [key] }
            : { kind: 'text', range },
          color: paintOf(color),
          attrs: { 'data-highlight': `remote-${color}` },
        };
      }
    }
  });
  const quiet = newsOf(editor).presence.subscribe(() => view.refresh([]));
  return () => {
    quiet();
    stop();
  };
};

/** The pens of others, for plugins to draw with that do not load this module. */
function pensOf(editor: Editor) {
  let meta: Pen['meta'] | null = null;
  return {
    remotePointers: () =>
      [...(linkOf(editor)?.presences.values() ?? [])].flatMap(
        ({ pen, peer: { user, writer } }) =>
          pen ? [{ ...pen, actor: user, peer: writer }] : []
      ),
    /** What the pen looks like from the next point on. */
    setPresenceMeta(next: Pen['meta'] | null) {
      meta = next;
    },
    setPresencePointer: (pointer: Pen['pointer'] | null) =>
      linkOf(editor)?.setPen(pointer && { pointer, ...(meta && { meta }) }),
    subscribeRemotePointers: newsOf(editor).presence.subscribe,
  };
}
interface RoomEvent {
  readonly name: string;
  readonly payload: unknown;
}
/** Hears each text of the host that is an event, as in `room.broadcast(JSON.stringify({ name, payload }))`. */
const onEvent = (editor: Editor, listener: (event: RoomEvent) => void) =>
  newsOf(editor).text.subscribe((text) => {
    let event: RoomEvent | null;
    try {
      event = JSON.parse(text) as RoomEvent | null;
    } catch {
      return;
    }
    if (typeof event?.name === 'string') listener(event);
  });

const OPTIONS: SyncOptions = {};
/**
 * Connects an editor to a document that others can edit at the same time. Edits apply at once and go to the room by
 * themselves. The editor takes no input until it has the document.
 */
export const SyncPlugin =
  /*#__PURE__*/
  definePlugin({
    key: KEY,
    options: OPTIONS,
    build: ({ options }) => [
      provide(pluginStoreFacet, { key: KEY, initialState: STATE }),
      provide(invariantFacet, {
        pluginKey: KEY,
        blockHistory: true,
        check: (_start, next) => {
          const { editor } = hostOf(next);
          return editor && storeOf(editor).get('contentError') !== null
            ? 'content-error'
            : null;
        },
      }),
      provide(lifecycleFacet, {
        key: KEY,
        mount({ editor }) {
          const link = openLink(editor, options);
          return () => link.release();
        },
      }),
      provide(viewFacet, selections),
      provide(contributionFacet, { id: 'sync.presence', value: pensOf }),
      provide(contributionFacet, { id: 'sync.events', value: onEvent }),
      provide(contributionFacet, {
        id: 'sync.order',
        value: (editor: Editor) => linkOf(editor)?.order,
      }),
    ],
  });
