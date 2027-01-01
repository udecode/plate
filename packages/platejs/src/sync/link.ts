import type { Editor } from '../core/editor';
import { span } from '../core/read';
import { historyOf, hostOf, sessionOf } from '../core/reader';
import { recall } from '../core/recall';
import { schemaFacet } from '../core/schema';
import { isElementNode } from '../core/types';
import type { OpenStore } from './browser-store';
import { type Client, openClient } from './client';
import {
  type Link,
  linkOf,
  links,
  newsOf,
  STATE,
  storeOf,
  SyncContentError,
  type SyncContentErrorCode,
  type SyncContentErrorContext,
  type SyncIssue,
  type SyncKept,
  type SyncOptions,
  type SyncState,
} from './link-state';
import { labelOf, type Store } from './log';
import {
  type PeerSelection,
  type Pen,
  locatePresence,
  type Presence,
  readPresence,
  type SyncPeer,
  writePresence,
} from './presence';
import { userOf, writerOf } from './writer';

export {
  type Link,
  linkOf,
  newsOf,
  STATE,
  storeOf,
  SyncContentError,
  type SyncContentErrorCode,
  type SyncContentErrorContext,
  type SyncIssue,
  type SyncKept,
  type SyncOptions,
  type SyncState,
};

/** Milliseconds between two messages about the caret. */
const PRESENCE = 50;
/** Milliseconds after an edit in which the undo history goes into the store. */
const HISTORY = 1000;
const keptList =
  /*#__PURE__*/
  new WeakMap<Client['kept'], readonly SyncKept[]>();
/** Sends what the tabs that were closed offline could not send any more, until `ending` says that this one closes too. */
async function sendLeft(
  editor: Editor,
  link: Link,
  left: NonNullable<OpenStore['left']>,
  ending: AbortSignal
): Promise<void> {
  const { room } = link;
  for await (const { store, drop } of left()) {
    // Leaving the loop closes the store at hand, so that the next tab can have it.
    if (ending.aborted) return;
    const image = await store.load();
    if (ending.aborted) return;
    if (!image) {
      await drop();
      continue;
    }
    const writer = labelOf(image).owner;
    const { openDetached } = hostOf(editor);
    if (!openDetached) continue;
    const copy = openDetached(writer);
    const client = openClient(sessionOf(copy), {
      room,
      writer,
      image,
      store,
      transport: (...to) => transportOf(link)(...to),
      retry: link.options.retry,
    });
    const stop = () => client.close();
    if (ending.aborted) {
      stop();
      copy.destroy();
      return;
    }
    ending.addEventListener('abort', stop);
    try {
      await client.synced();
      if (!client.kept.length) await drop();
    } finally {
      ending.removeEventListener('abort', stop);
      stop();
      copy.destroy();
    }
  }
}
function transportOf({ options: { transport } }: Pick<Link, 'options'>) {
  if (!transport) throw new Error('SyncPlugin needs a transport');
  return transport;
}

/** Checks the live document against the editor's declared schema (ignoring wildcard preservation). */
function findContentError(editor: Editor): SyncContentError | null {
  const schema = editor.plugins.getFacet(schemaFacet);
  for (const root of [undefined, ...editor.doc.roots()]) {
    const size = editor.doc.size(root);
    if (!size) continue;
    for (const hit of editor.doc.nodes(span(0, size, root))) {
      const node = hit[2];
      if (!isElementNode(node)) continue;
      if (node.type === '*' || !schema.nodes.has(node.type)) {
        return new SyncContentError(
          'unknown-node',
          `Unknown element type "${node.type}".`,
          { nodeType: node.type, root }
        );
      }
      const bad = schema.invalid(schema, node);
      if (bad.length > 0) {
        return new SyncContentError(
          'invalid-content',
          `Invalid properties on "${node.type}": ${bad.join(', ')}.`,
          { nodeType: node.type, properties: bad, root }
        );
      }
      for (const child of node.children) {
        if (isElementNode(child)) continue;
        for (const name of Object.keys(child)) {
          if (name === 'text') continue;
          if (name === '*' || !schema.marks.has(name)) {
            return new SyncContentError(
              'unknown-mark',
              `Unknown mark "${name}".`,
              { mark: name, root }
            );
          }
          const badMark = schema.invalid(schema, child, [name]);
          if (badMark.length > 0) {
            return new SyncContentError(
              'invalid-content',
              `Invalid mark "${name}".`,
              { mark: name, root }
            );
          }
        }
      }
    }
  }
  return null;
}

export function openLink(editor: Editor, options: SyncOptions): Link {
  const state = storeOf(editor);
  const { room, store: storage } = options;
  const known = links.get(state);
  if (known) {
    if (known.room !== room) {
      throw new Error(
        `This editor has the document "${known.room}". Make another one for "${room}".`
      );
    }
    known.options = options;
    known.hold();
    return known;
  }
  if (!room) throw new Error('SyncPlugin needs a room');
  transportOf({ options });

  const session = sessionOf(editor);
  let client: Client | null = null;
  let store: Store | null = null;
  const ending = new AbortController();
  let isClosed = false;
  let isHeld = true;
  let contentError: SyncContentError | null = null;
  let isSyncDisabled = false;

  // Input waits for the document of the room, and stops for those who may not write.
  let wasReadOnly: boolean | null = null;
  const lock = (isOn: boolean) => {
    if (isOn === (wasReadOnly !== null)) return;
    if (isOn) {
      wasReadOnly = editor.readOnly;
      editor.readOnly = true;
    } else {
      editor.readOnly = wasReadOnly ?? false;
      wasReadOnly = null;
    }
  };
  const applyLock = () => {
    if (isClosed) return;
    lock(
      contentError !== null ||
        !client ||
        !client.joined ||
        client.access === 'read' ||
        client.access === 'comment' ||
        (client.connection === 'stopped' && client.error === 'schema-mismatch')
    );
  };
  const disableSync = () => {
    isSyncDisabled = true;
    clearTimeout(timer);
    timer = undefined;
    client?.setOnline(false);
  };
  const detectContentError = (): SyncContentError | null => {
    if (
      client?.connection === 'stopped' &&
      client.error === 'schema-mismatch'
    ) {
      return contentError?.code === 'schema-mismatch'
        ? contentError
        : new SyncContentError(
            'schema-mismatch',
            'Room schema does not match editor schema.'
          );
    }
    if (link.options.onContentError || contentError !== null) {
      return findContentError(editor);
    }
    return null;
  };
  const syncQuarantine = () => {
    if (isClosed) return;
    const next = detectContentError();
    const was = contentError;
    if (next !== null) {
      if (was === null) {
        contentError = next;
        state.set({ contentError });
        applyLock();
        clearTimeout(timer);
        timer = undefined;
        client?.setPresence('');
        link.options.onContentError?.({ editor, error: next, disableSync });
      } else if (was.code !== next.code || was.message !== next.message) {
        contentError = next;
        state.set({ contentError });
        applyLock();
      }
      return;
    }
    if (was !== null) {
      contentError = null;
      state.set({ contentError: null });
      applyLock();
      if (!isSyncDisabled) saySoon();
    }
  };

  // What others do
  const heard = newsOf(editor);
  let messages: ReadonlyMap<string, string> = new Map();
  let presences: ReadonlyMap<string, Presence> = new Map();
  let peers: readonly SyncPeer[] = [];
  const listen = (next: Client['peers']) => {
    if (next === messages) return;
    const before = presences;
    presences = new Map(
      [...next].map(([writer, message]) => {
        const last = before.get(writer);
        if (last && messages.get(writer) === message) return [writer, last];
        const now = readPresence(writer, message);
        const isSame =
          JSON.stringify(last?.peer.data) === JSON.stringify(now.peer.data);
        // The same object, so that a list of who is here does not change with each move of a caret.
        return [writer, last && isSame ? { ...now, peer: last.peer } : now];
      })
    );
    messages = next;
    const all = [...presences.values()].map(({ peer }) => peer);
    const isSameList =
      all.length === peers.length &&
      all.every((peer, at) => peer === peers[at]);
    if (!isSameList) peers = all;
    heard.presence.tell();
  };

  const listKept = (kept: Client['kept']) =>
    recall(keptList, kept, () =>
      kept.map(({ id, code, text }) => ({ id, code, text }))
    );
  const show = () => {
    if (!client || isClosed) return;
    const { connection, error, access, decide, pending, kept, writer } = client;
    const before = peers;
    listen(client.peers);
    state.set({
      connection,
      error,
      access,
      decide,
      pending,
      writer,
      kept: listKept(kept),
      ...(before !== peers && { peers }),
    });
    syncQuarantine();
    applyLock();
    if (
      contentError === null &&
      !isSyncDisabled &&
      said !== null &&
      said !== session.epoch
    ) {
      saySoon();
    }
  };

  // What this copy says about itself
  let source = editor;
  let data = options.presence ?? null;
  let pen: Pen | null = null;
  let last = 0;
  /** The document that the last message was about. In another one its places mean nothing. */
  let said: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const say = () => {
    clearTimeout(timer);
    timer = undefined;
    if (isClosed || contentError !== null || isSyncDisabled) return;
    last = Date.now();
    said = session.epoch;
    client?.setPresence(writePresence(source, data, pen));
  };
  const saySoon = () => {
    if (
      !client ||
      isClosed ||
      contentError !== null ||
      isSyncDisabled ||
      timer !== undefined
    ) {
      return;
    }
    const wait = last + PRESENCE - Date.now();
    if (wait <= 0) say();
    else timer = setTimeout(say, wait);
  };
  const listenTo = (next: Editor, isShown: () => boolean) =>
    next.subscribe(({ before, after, change }) => {
      if (next === editor && change.origin === 'remote') syncQuarantine();
      const hasMoved = before.selection !== after.selection;
      // An anchor stays at its text while others edit.
      if (!hasMoved || change.origin === 'remote' || !isShown()) return;
      source = next;
      saySoon();
    });
  /** The editors on the page. A reading of the document has a caret of its own. */
  const shown: Editor[] = [];
  const follow = (next: Editor) => {
    shown.push(next);
    source = next;
    const stop = listenTo(next, () => true);
    let isActive = true;
    saySoon();
    return () => {
      if (!isActive) return;
      isActive = false;
      stop();
      const index = shown.indexOf(next);
      if (index !== -1) shown.splice(index, 1);
      if (shown.includes(source)) return;
      source = shown.at(-1) ?? editor;
      if (!isClosed && isHeld) saySoon();
    };
  };
  const unfollow = listenTo(editor, () => !shown.length);
  const stopConfigure = editor.onConfigure(() => syncQuarantine());

  // The undo history
  let saving: ReturnType<typeof setTimeout> | undefined;
  const saveHistory = () => {
    clearTimeout(saving);
    saving = undefined;
    const history = client?.joined && historyOf(editor)?.save();
    if (history) store?.write({ history });
  };
  const stopHistory = historyOf(editor)?.subscribe(() => {
    if (store) saving ??= setTimeout(saveHistory, HISTORY);
  });
  const page = typeof window === 'undefined' ? null : window;
  page?.addEventListener('pagehide', saveHistory);

  async function open(): Promise<Client> {
    const { userId } = editor;
    const user = userOf(userId);
    const opened: OpenStore | null =
      typeof storage === 'function'
        ? await storage({ room: room as string, user })
        : storage
          ? { store: storage }
          : null;
    store = opened?.store ?? null;
    if (isClosed) throw new Error('closed');
    const image = await store?.load();
    if (isClosed) throw new Error('closed');
    const label = image && labelOf(image);
    if (label && (userOf(label.owner) !== user || label.room !== room)) {
      throw new Error('The store has the document of another user or room');
    }
    const made = openClient(session, {
      room: room as string,
      writer:
        session.state.version > 0
          ? userId
          : label?.owner || (userId === user ? writerOf(user) : userId),
      store: store ?? undefined,
      image,
      transport: (...to) => transportOf(link)(...to),
      retry: options.retry,
      onChange: show,
      onText(message) {
        link.options.onText?.(message);
        heard.text.tell(message);
      },
      onRestart: (error) => link.options.onIssue?.({ kind: 'restart', error }),
      onRollback: (rollback) =>
        link.options.onIssue?.({ kind: 'rollback', ...rollback }),
      onLost: (error) => link.options.onIssue?.({ kind: 'storage', error }),
    });
    client = made;
    if (isSyncDisabled) made.setOnline(false);
    if (image?.history) {
      try {
        historyOf(editor)?.restore(image.history);
      } catch {
        // It belongs to another state of the document. The document counts, and undo starts anew.
      }
    }
    show();
    say();
    if (opened?.left) {
      const { left } = opened;
      made
        .synced()
        .then(() => sendLeft(editor, link, left, ending.signal))
        // The edits stay where they are, and the next tab tries again.
        .catch(() => {});
    }
    return made;
  }
  function close() {
    if (isClosed) return;
    isClosed = true;
    ending.abort();
    links.delete(state);
    clearTimeout(timer);
    timer = undefined;
    clearTimeout(saving);
    saving = undefined;
    page?.removeEventListener('pagehide', saveHistory);
    unfollow();
    stopConfigure();
    stopHistory?.();
    messages = new Map();
    presences = new Map();
    peers = [];
    client?.close();
    if (hostOf(editor).start !== null) lock(false);
    if (client) store?.close().catch(() => {});
  }
  const link: Link = {
    room,
    options,
    get client() {
      return ready;
    },
    get order() {
      return client?.order ?? 0;
    },
    get presences() {
      return presences;
    },
    follow,
    setPresence(next) {
      data = next;
      saySoon();
    },
    setPen(next) {
      pen = next;
      saySoon();
    },
    async setOnline(isOnline) {
      isSyncDisabled = !isOnline;
      const live = await ready;
      live.setOnline(isOnline);
    },
    async restart() {
      isSyncDisabled = false;
      const live = await ready;
      live.setOnline(true);
      live.restart();
    },
    hold() {
      isHeld = true;
    },
    release() {
      isHeld = false;
      saveHistory();
      if (hostOf(editor).start === null) {
        close();
        return;
      }
      queueMicrotask(() => {
        if (!isHeld) close();
      });
    },
  };
  links.set(state, link);
  lock(true);
  const ready = open();
  ready.catch((error: unknown) => {
    // Nothing writes to it, and another tab may be able to use it.
    store?.close().catch(() => {});
    if (isClosed) return;
    const lost = error as Error;
    state.set({ connection: 'stopped', error: lost.message });
    link.options.onIssue?.({ kind: 'storage', error: lost });
  });
  return link;
}
/** What somebody else has selected, in the document that this editor shows. Null when it does not show there. */
export function syncPeerSelection(
  editor: Editor,
  writer: string
): PeerSelection | null {
  const presence = linkOf(editor)?.presences.get(writer);
  return presence ? locatePresence(editor.state.doc, presence) : null;
}
