import type { Anchor, NodeKey, Range } from '../..';
import type { AnyEditor } from '../../interfaces/editor';
import { clearDropIndicators } from './drop-indicator';

const DRAG_SESSION_FORMAT = 'application/x-editor-drag-session';
const FILES_FORMAT = 'Files';
const PLAIN_TEXT_FORMAT = 'text/plain';
const DRAGGING_ATTRIBUTE = 'data-editor-dragging';
const SESSIONS = new WeakMap<Document, ActiveDragSession>();
const ORIGINS = new WeakMap<Document, number>();
const REPAINTS = new WeakMap<
  Document,
  Readonly<{ owner: object; repaint: () => void }>
>();
const RESTS = new WeakMap<
  Document,
  Readonly<{
    key: string;
    owner: object;
    timer: ReturnType<typeof setTimeout>;
  }>
>();
const CONSUMED = new WeakMap<Document, string>();
const CONSUMED_TRANSFERS = new WeakSet<DataTransfer>();

export type DragSession = Readonly<{
  copyOnly: boolean;
  draggedBlock: boolean;
  id: string;
  source:
    | Readonly<{ kind: 'nodes'; keys: readonly NodeKey[] }>
    | Readonly<{ anchor: Anchor<Range>; kind: 'text' }>;
  sourceEditor: AnyEditor;
}>;

type ActiveDragSession = DragSession & {
  readonly plainText: string | null;
  readonly release: () => void;
};

type ReadableDataTransfer = Pick<DataTransfer, 'types'> &
  Partial<Pick<DataTransfer, 'files' | 'getData' | 'items'>>;

const readToken = (dataTransfer: Pick<DataTransfer, 'getData'>) => {
  try {
    return dataTransfer.getData(DRAG_SESSION_FORMAT) || null;
  } catch {
    return null;
  }
};

const readPlainText = (
  dataTransfer: Pick<DataTransfer, 'getData' | 'types'>
): string | null => {
  try {
    if (!Array.from(dataTransfer.types).includes(PLAIN_TEXT_FORMAT)) {
      return null;
    }

    return dataTransfer.getData(PLAIN_TEXT_FORMAT);
  } catch {
    return null;
  }
};

// Android Chrome <= 148 strips custom MIME types and text/html through its
// ClipData bridge, exposing ['text/plain', 'Files'] (with a text/plain file
// placeholder) on dragover and ['text/plain'] on drop.
const isStrippedPlainTextTransfer = (
  types: readonly string[],
  dataTransfer: ReadableDataTransfer
) => {
  if (!types.includes(PLAIN_TEXT_FORMAT)) return false;

  for (const type of types) {
    if (type !== PLAIN_TEXT_FORMAT && type !== FILES_FORMAT) return false;
  }

  if (!types.includes(FILES_FORMAT)) return true;
  if (dataTransfer.files && dataTransfer.files.length > 0) return false;

  if (dataTransfer.items) {
    for (const item of Array.from(dataTransfer.items)) {
      if (item.kind === 'file' && item.type !== PLAIN_TEXT_FORMAT) {
        return false;
      }
    }
  }

  return true;
};

/** Cancels the pending rest, or only `owner`'s, as when a drag leaves its view. */
export const cancelDragRest = (document: Document, owner?: object) => {
  const rest = RESTS.get(document);

  if (!rest || (owner && rest.owner !== owner)) return;

  globalThis.clearTimeout(rest.timer);
  RESTS.delete(document);
};

const endSession = (document: Document, session: ActiveDragSession) => {
  if (SESSIONS.get(document) === session) SESSIONS.delete(document);
  session.release();
};

/**
 * Listens for the end of the drag only while it runs: `dragend`, or a later
 * press, release or buttonless move when the source unmounted before `dragend`
 * reached it. Firefox on macOS can send the move that started the drag after
 * `dragstart`, with the button still down.
 */
export const beginDragSession = ({
  dataTransfer,
  document,
  hosts = [],
  originX,
  ...session
}: Omit<DragSession, 'id'> & {
  dataTransfer: DataTransfer;
  document: Document;
  hosts?: readonly HTMLElement[];
  originX?: number;
}): DragSession | null => {
  const previous = SESSIONS.get(document);

  if (previous) endSession(document, previous);

  const id = Math.random().toString(36).slice(2);
  const plainText = readPlainText(dataTransfer);

  try {
    dataTransfer.setData(DRAG_SESSION_FORMAT, id);
  } catch {
    if (session.source.kind === 'text') session.source.anchor.release();

    return null;
  }

  CONSUMED_TRANSFERS.delete(dataTransfer);

  for (const host of hosts) host.setAttribute(DRAGGING_ATTRIBUTE, 'true');

  let released = false;
  const end = () => {
    const current = SESSIONS.get(document);

    if (current?.id === id) endSession(document, current);
  };
  const endAfterRelease = (event: PointerEvent) => {
    if (event.buttons === 0) end();
  };
  // Browsers repeat dragover for a held pointer only periodically, so content
  // scrolling under it would leave the indicator at stale viewport coordinates.
  const repaint = () => REPAINTS.get(document)?.repaint();
  const next: ActiveDragSession = {
    ...session,
    id,
    plainText,
    release: () => {
      if (released) return;
      released = true;
      document.removeEventListener('dragend', end, true);
      document.removeEventListener('pointerdown', end, true);
      document.removeEventListener('pointerup', end, true);
      document.removeEventListener('pointermove', endAfterRelease, true);
      document.removeEventListener('scroll', repaint, true);
      REPAINTS.delete(document);
      ORIGINS.delete(document);
      cancelDragRest(document);
      for (const host of hosts) host.removeAttribute(DRAGGING_ATTRIBUTE);
      // A cancelled drag reaches no dragleave on the view it was over.
      clearDropIndicators();
      if (session.source.kind === 'text') session.source.anchor.release();
    },
  };

  document.addEventListener('dragend', end, true);
  document.addEventListener('pointerdown', end, true);
  document.addEventListener('pointerup', end, true);
  document.addEventListener('pointermove', endAfterRelease, true);
  document.addEventListener('scroll', repaint, {
    capture: true,
    passive: true,
  });
  SESSIONS.set(document, next);
  if (originX !== undefined) ORIGINS.set(document, originX);

  return next;
};

/** Sets what the active drag runs after each scroll; does nothing without one. */
export const setDragScrollRepaint = (
  document: Document,
  owner: object,
  repaint: () => void
) => {
  if (SESSIONS.has(document)) REPAINTS.set(document, { owner, repaint });
};

/** Drops `owner`'s repaint, as when the pointer leaves its view. */
export const clearDragScrollRepaint = (document: Document, owner: object) => {
  if (REPAINTS.get(document)?.owner === owner) REPAINTS.delete(document);
};

export const isDragScrollRepaintActive = (
  document: Document,
  sessionId: string,
  owner: object
) =>
  SESSIONS.get(document)?.id === sessionId &&
  REPAINTS.get(document)?.owner === owner;

/**
 * Runs `settle` once the active drag has rested on `key` of `owner` for
 * `delay` ms. A dragover on another key, `null`, or the drag's end cancels it,
 * and a repeated call for the pending key keeps its timer.
 */
export const restDrag = (
  document: Document,
  owner: object,
  key: string | null,
  delay: number,
  settle: (key: string) => void
) => {
  const rest = RESTS.get(document);

  if (rest?.owner === owner && rest.key === key) return;

  cancelDragRest(document);

  if (key === null || !SESSIONS.has(document)) return;

  const timer = globalThis.setTimeout(() => {
    RESTS.delete(document);
    settle(key);
  }, delay);

  RESTS.set(document, { key, owner, timer });
};

// Outlives `takeDragSession`, so the drop resolves the target the hover painted.
export const readDragOriginX = (document: Document) => ORIGINS.get(document);

export const clearDragSession = (
  document: Document,
  sourceEditor?: AnyEditor
) => {
  const session = SESSIONS.get(document);

  if (!session || (sourceEditor && session.sourceEditor !== sourceEditor)) {
    return;
  }

  endSession(document, session);
};

/**
 * Drag data is protected until drop, so this matches the marker type and the
 * document's active session, or Android's stripped plain-text ClipData bridge.
 */
export const readDragSession = (
  document: Document,
  dataTransfer: ReadableDataTransfer | null
): DragSession | null => {
  const session = SESSIONS.get(document);

  if (!session || !dataTransfer) return null;

  const types = Array.from(dataTransfer.types);

  if (types.includes(DRAG_SESSION_FORMAT)) {
    const token = dataTransfer.getData
      ? readToken({ getData: dataTransfer.getData.bind(dataTransfer) })
      : null;

    return !token || token === session.id ? session : null;
  }

  if (
    session.plainText === null ||
    !isStrippedPlainTextTransfer(types, dataTransfer)
  ) {
    return null;
  }

  if (dataTransfer.getData) {
    const plainText = readPlainText({
      getData: dataTransfer.getData.bind(dataTransfer),
      types: dataTransfer.types,
    });

    // Protected dragover reads return ''; on drop, a non-empty mismatch
    // rejects an external plain-text drop before custom drop handlers run.
    if (
      plainText !== null &&
      plainText !== '' &&
      plainText !== session.plainText
    ) {
      return null;
    }
  }

  return session;
};

export const isDragSessionClaimed = (
  document: Document,
  dataTransfer: Pick<DataTransfer, 'getData'>
) => {
  const token = readToken(dataTransfer);

  return !!token && SESSIONS.get(document)?.id === token;
};

export const takeDragSession = ({
  dataTransfer,
  document,
}: {
  dataTransfer: DataTransfer;
  document: Document;
}): DragSession | 'consumed' | null => {
  if (CONSUMED_TRANSFERS.has(dataTransfer)) return 'consumed';

  const session = SESSIONS.get(document);
  const token = readToken(dataTransfer);

  if (token && CONSUMED.get(document) === token) return 'consumed';
  if (!session) return null;

  const matched =
    token === session.id ||
    (!token &&
      session.plainText !== null &&
      isStrippedPlainTextTransfer(
        Array.from(dataTransfer.types),
        dataTransfer
      ) &&
      readPlainText(dataTransfer) === session.plainText);

  if (!matched) return null;

  SESSIONS.delete(document);
  CONSUMED.set(document, session.id);
  CONSUMED_TRANSFERS.add(dataTransfer);

  return session;
};

export const settleDragSession = (session: DragSession) => {
  (session as ActiveDragSession).release();
};
