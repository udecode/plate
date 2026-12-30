import type { Editor } from '../core/editor';
import { provide } from '../core/facet';
import {
  contributionFacet,
  type DecorationEntry,
  decorationFacet,
  lifecycleFacet,
  pluginStoreFacet,
} from '../core/facets';
import { definePlugin } from '../core/plugin';
import { ends, isCollapsed, span, widthOf } from '../core/read';
import type { EditorState, NodeKey, Span } from '../core/types';
import { userColorOf } from './color';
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
const isNear = (range: Span, visible: readonly Span[]) => {
  const { from, to, root } = ends(range);
  return visible.some((each) => {
    const near = ends(each);
    return near.root === root && from <= near.to && to >= near.from;
  });
};
/** Paints what others have selected over the text. Nothing in the text changes for it, so it costs no draw. */
const selections: DecorationEntry = {
  pluginKey: KEY,
  *decorate({ editor, state, visible }) {
    const link = linkOf(editor);
    for (const { writer, user } of storeOf(editor).get('peers')) {
      const presence = link?.presences.get(writer);
      const found = presence && locatePresence(state.doc, presence);
      if (!found) continue;
      const highlight = `remote-${userColorOf(user)}`;
      for (const [index, range] of found.ranges.entries()) {
        if (isCollapsed(range) || !isNear(range, visible)) continue;
        const key = found.caret ? null : wholeIn(state, range);
        yield {
          kind: 'remote',
          selection: key
            ? { kind: 'node', keys: [key] }
            : { kind: 'text', range },
          key: `remote:${index}:${writer}`,
          highlight,
        };
      }
    }
  },
  observe: ({ editor, refresh }) => newsOf(editor).presence.subscribe(refresh),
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
      provide(lifecycleFacet, {
        key: KEY,
        mount({ editor }) {
          const link = openLink(editor, options);
          return () => link.release();
        },
      }),
      provide(decorationFacet, selections),
      provide(contributionFacet, { id: 'sync.presence', value: pensOf }),
      provide(contributionFacet, { id: 'sync.events', value: onEvent }),
    ],
  });
