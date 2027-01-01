import type { Editor } from '../core/editor';
import type { Json } from '../core/types';
import type { Client } from './client';
import { type Link, linkOf, storeOf, type SyncState } from './link-state';

function connected(editor: Editor): Link {
  const link = linkOf(editor);
  if (!link) throw new Error('This editor has no SyncPlugin that is mounted');
  return link;
}
const withClient = async (
  editor: Editor,
  run: (client: Client) => void | Promise<void>
): Promise<void> => run(await connected(editor).client);

/** Returns the current synchronization connection, access, pending-edit, and peer state. */
export const syncStatus = (editor: Editor): Readonly<SyncState> =>
  storeOf(editor).get();
/** Settles once the room has every edit made so far. Rejects when the connection has stopped for good. */
export const syncWhenSynced = (editor: Editor): Promise<void> =>
  withClient(editor, (client) => client.synced());
/** The last edit that the room has confirmed here. What names text of a later one means nothing to others yet. */
export const syncOrder = (editor: Editor): number => connected(editor).order;
/** Works offline, or connects again. */
export const syncSetOnline = (
  editor: Editor,
  isOnline: boolean
): Promise<void> =>
  withClient(editor, (client) => {
    client.setOnline(isOnline);
  });
/** Connects again after `stopped`, as when the user has signed in. */
export const syncRestart = (editor: Editor): Promise<void> =>
  withClient(editor, (client) => {
    client.restart();
  });
/** Forgets an edit that the room refused, once the user has seen it. */
export const syncDismiss = (editor: Editor, id: string): Promise<void> =>
  withClient(editor, (client) => {
    client.dismiss(id);
  });
/** Tells the others something about this copy, such as a name or what an agent is doing. */
export const syncSetPresence = (editor: Editor, data: Json): void =>
  connected(editor).setPresence(data);
