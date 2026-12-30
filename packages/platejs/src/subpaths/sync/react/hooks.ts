import { useCallback, useRef, useSyncExternalStore } from 'react';

import type { Editor } from '../../../core/editor';
import { useOptionalEditor } from '../../../react/context';
import type {
  PeerSelection,
  SyncKept,
  SyncPeer,
  SyncState,
} from '../../../sync';
import { newsOf, STATE, storeOf, syncPeerSelection } from '../../../sync/link';

const nothing = () => () => {};
/** Reads one part of the state. A component outside of an editor gets what an editor starts with. */
function useSyncPart<T>(
  own: Editor | null | undefined,
  select: (state: SyncState) => T
): T {
  const around = useOptionalEditor();
  const editor = own === undefined ? around : own;
  const store = editor && storeOf(editor);
  const read = () => select(store?.get() ?? STATE);
  return useSyncExternalStore(store?.subscribe ?? nothing, read, read);
}
const all = (state: SyncState) => state;
const peersOf = ({ peers }: SyncState) => peers;
const keptOf = ({ kept }: SyncState) => kept;

/**
 * The connection of the editor around this component, or of the one it gets. It renders again with every edit that is
 * sent. Use `usePluginStore(SyncPlugin, 'connection')` to read one value of it.
 */
export const useSyncStatus = (editor?: Editor | null): SyncState =>
  useSyncPart(editor, all);
/** Who else has the document open. A caret that moves renders nothing again. */
export const useSyncPeers = (editor?: Editor | null): readonly SyncPeer[] =>
  useSyncPart(editor, peersOf);
/** Edits that the room refused. `syncDismiss` forgets one. */
export const useSyncKept = (editor?: Editor | null): readonly SyncKept[] =>
  useSyncPart(editor, keptOf);

const placeOf = (found: PeerSelection | null) =>
  JSON.stringify(
    found && [
      found.ranges.map(({ anchor, focus }) => [anchor, focus]),
      found.caret,
    ]
  );
/** Hears of all that can move what somebody else has selected. */
function onSelections(editor: Editor | null | undefined, notify: () => void) {
  const stops = editor && [
    editor.subscribe(notify),
    storeOf(editor).subscribe(notify),
    newsOf(editor).presence.subscribe(notify),
  ];
  return () => {
    for (const stop of stops ?? []) stop?.();
  };
}
/** What somebody else has selected, by the `writer` of a peer. Null while it does not show in this editor. */
export function useSyncSelection(
  writer: string,
  own?: Editor | null
): PeerSelection | null {
  const around = useOptionalEditor();
  const editor = own === undefined ? around : own;
  const last = useRef<PeerSelection | null>(null);
  const subscribe = useCallback(
    (notify: () => void) => onSelections(editor, notify),
    [editor]
  );
  const read = () => {
    const next = editor && syncPeerSelection(editor, writer);
    if (placeOf(next) !== placeOf(last.current)) last.current = next;
    return last.current;
  };
  return useSyncExternalStore(subscribe, read, read);
}
