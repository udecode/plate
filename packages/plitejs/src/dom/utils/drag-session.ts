import type { Anchor, NodeKey, Range } from '../..';
import type { AnyEditor } from '../../interfaces/editor';
import { clearDropIndicators } from './drop-indicator';

const DRAG_SESSION_FORMAT = 'application/x-editor-drag-session';
const FILES_FORMAT = 'Files';
const HTML_FORMAT = 'text/html';
const PLAIN_TEXT_FORMAT = 'text/plain';
const EDITOR_FRAGMENT_ATTRIBUTE = /data-editor-fragment="([^"]+)"/;
const DRAGGING_ATTRIBUTE = 'data-editor-dragging';

type LastDragOver = Readonly<{
  clientX: number;
  clientY: number;
  target: EventTarget | null;
}>;

type DocumentDragState = {
  active: ActiveDragSession | null;
  consumedId: string | null;
  lastDragOver: LastDragOver | null;
  originX: number | undefined;
  ownerId: string | null;
  repaint: Readonly<{ owner: object; repaint: () => void }> | null;
  rest: Readonly<{
    key: string;
    owner: object;
    timer: ReturnType<typeof setTimeout>;
  }> | null;
};

const DRAG_STATES = new WeakMap<Document, DocumentDragState>();
const CONSUMED_TRANSFERS = new WeakSet<DataTransfer>();

const readDragState = (document: Document): DocumentDragState | undefined =>
  DRAG_STATES.get(document);

const getOrCreateDragState = (document: Document): DocumentDragState => {
  let state = DRAG_STATES.get(document);

  if (!state) {
    state = {
      active: null,
      consumedId: null,
      lastDragOver: null,
      originX: undefined,
      ownerId: null,
      repaint: null,
      rest: null,
    };
    DRAG_STATES.set(document, state);
  }

  return state;
};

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
  readonly document: Document;
  readonly fragment: string | null;
  readonly html: string | null;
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

const readTransferText = (
  dataTransfer: Pick<DataTransfer, 'getData' | 'types'>,
  format: string
): string | null => {
  try {
    if (!Array.from(dataTransfer.types).includes(format)) {
      return null;
    }

    return dataTransfer.getData(format);
  } catch {
    return null;
  }
};

const readPlainText = (
  dataTransfer: Pick<DataTransfer, 'getData' | 'types'>
): string | null => readTransferText(dataTransfer, PLAIN_TEXT_FORMAT);

const readHtml = (
  dataTransfer: Pick<DataTransfer, 'getData' | 'types'>
): string | null => readTransferText(dataTransfer, HTML_FORMAT);

const extractEditorFragment = (html: string | null): string | null => {
  if (!html) return null;

  return EDITOR_FRAGMENT_ATTRIBUTE.exec(html)?.[1] ?? null;
};

const isSourceEditorConnected = (editor: AnyEditor) =>
  Boolean(
    (
      editor as AnyEditor & {
        api?: { dom?: { root?: () => HTMLElement | null } };
      }
    ).api?.dom?.root?.()?.isConnected
  );

// Android Chrome <= 148 strips custom MIME types and text/html through its
// ClipData bridge (['text/plain', 'Files'] on dragover, ['text/plain'] on
// drop), while iOS/iPadOS Safari UIDragInteraction can strip custom
// application/x-* MIME types while preserving text/plain and text/html.
const isStrippedNativeTransfer = (
  types: readonly string[],
  dataTransfer: ReadableDataTransfer,
  session: ActiveDragSession
) => {
  const hasPlain = types.includes(PLAIN_TEXT_FORMAT);
  const hasHtml = types.includes(HTML_FORMAT);

  if (!hasPlain && !hasHtml) return false;
  if (hasHtml && session.html === null) return false;
  if (!hasHtml && session.plainText === null) return false;

  for (const type of types) {
    if (
      type !== PLAIN_TEXT_FORMAT &&
      type !== FILES_FORMAT &&
      !(type === HTML_FORMAT && session.html !== null)
    ) {
      return false;
    }
  }

  if (!types.includes(FILES_FORMAT)) return true;
  if (dataTransfer.files && dataTransfer.files.length > 0) return false;

  if (dataTransfer.items) {
    for (const item of Array.from(dataTransfer.items)) {
      if (
        item.kind === 'file' &&
        item.type !== PLAIN_TEXT_FORMAT &&
        item.type !== HTML_FORMAT
      ) {
        return false;
      }
    }
  }

  return true;
};

const matchesSessionHtml = (
  html: string,
  plainText: string | null,
  session: ActiveDragSession
) => {
  if (session.html === null) return false;
  if (html === session.html) return true;
  if (
    session.fragment !== null &&
    extractEditorFragment(html) === session.fragment
  ) {
    return true;
  }

  // iPadOS/iOS Safari can sanitize custom data-editor-fragment attributes out
  // of text/html during a live text drag; match only while the source editor
  // stays mounted and text/plain matches the dragged text.
  return (
    !session.draggedBlock &&
    session.source.kind === 'text' &&
    session.plainText !== null &&
    session.plainText !== '' &&
    plainText === session.plainText &&
    isSourceEditorConnected(session.sourceEditor)
  );
};

/** Cancels the pending rest, or only `owner`'s, as when a drag leaves its view. */
export const cancelDragRest = (document: Document, owner?: object) => {
  const state = readDragState(document);
  const rest = state?.rest;

  if (!rest || (owner && rest.owner !== owner)) return;

  globalThis.clearTimeout(rest.timer);
  state.rest = null;
};

const endSession = (document: Document, session: ActiveDragSession) => {
  const state = readDragState(document);

  if (state?.active === session) state.active = null;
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
  const state = getOrCreateDragState(document);
  const previous = state.active;

  if (previous) endSession(document, previous);

  const id = Math.random().toString(36).slice(2);
  const plainText = readPlainText(dataTransfer);
  const html = readHtml(dataTransfer);
  const fragment = extractEditorFragment(html);

  try {
    dataTransfer.setData(DRAG_SESSION_FORMAT, id);
  } catch {
    if (session.source.kind === 'text') session.source.anchor.release();

    return null;
  }

  CONSUMED_TRANSFERS.delete(dataTransfer);
  state.consumedId = null;

  for (const host of hosts) host.setAttribute(DRAGGING_ATTRIBUTE, 'true');

  let released = false;
  const end = () => {
    const current = readDragState(document)?.active;

    if (current?.id === id) endSession(document, current);
  };
  // Touch lifts on iOS/iPadOS Safari can dispatch pointerup or buttonless
  // pointermove before drop; dragend and the next pointerdown still settle it.
  const endAfterPointerUp = (event: PointerEvent) => {
    if (event.pointerType !== 'touch') end();
  };
  const endAfterRelease = (event: PointerEvent) => {
    if (event.pointerType !== 'touch' && event.buttons === 0) end();
  };
  const trackDragOver = (event: DragEvent) => {
    if (event.clientX !== 0 || event.clientY !== 0) {
      const current = readDragState(document);

      if (current?.ownerId === id) {
        current.lastDragOver = {
          clientX: event.clientX,
          clientY: event.clientY,
          target: event.target,
        };
      }
    }
  };
  // Browsers repeat dragover for a held pointer only periodically, so content
  // scrolling under it would leave the indicator at stale viewport coordinates.
  const repaint = () => {
    const current = readDragState(document);

    if (current?.ownerId === id) current.repaint?.repaint();
  };
  const next: ActiveDragSession = {
    ...session,
    document,
    fragment,
    html,
    id,
    plainText,
    release: () => {
      if (released) return;
      released = true;
      document.removeEventListener('dragend', end, true);
      document.removeEventListener('dragover', trackDragOver, true);
      document.removeEventListener('pointerdown', end, true);
      document.removeEventListener('pointerup', endAfterPointerUp, true);
      document.removeEventListener('pointermove', endAfterRelease, true);
      document.removeEventListener('scroll', repaint, true);
      // Only clear transient session fields while this session still owns the
      // document state, and preserve `consumedId` so bubbling drops with a
      // distinct `DataTransfer` wrapper still see `'consumed'`.
      if (state.ownerId === id) {
        state.repaint = null;
        state.originX = undefined;
        state.lastDragOver = null;
        cancelDragRest(document);
        state.ownerId = null;
      }
      for (const host of hosts) host.removeAttribute(DRAGGING_ATTRIBUTE);
      // A cancelled drag reaches no dragleave on the view it was over.
      clearDropIndicators();
      if (session.source.kind === 'text') session.source.anchor.release();
    },
  };

  document.addEventListener('dragend', end, true);
  document.addEventListener('dragover', trackDragOver, {
    capture: true,
    passive: true,
  });
  document.addEventListener('pointerdown', end, true);
  document.addEventListener('pointerup', endAfterPointerUp, true);
  document.addEventListener('pointermove', endAfterRelease, true);
  document.addEventListener('scroll', repaint, {
    capture: true,
    passive: true,
  });
  cancelDragRest(document);
  state.active = next;
  state.ownerId = id;
  state.originX = originX;
  state.lastDragOver = null;
  state.repaint = null;

  return next;
};

/** Sets what the active drag runs after each scroll; does nothing without one. */
export const setDragScrollRepaint = (
  document: Document,
  owner: object,
  repaint: () => void
) => {
  const state = readDragState(document);

  if (state?.active) state.repaint = { owner, repaint };
};

/** Drops `owner`'s repaint, as when the pointer leaves its view. */
export const clearDragScrollRepaint = (document: Document, owner: object) => {
  const state = readDragState(document);

  if (state?.repaint?.owner === owner) state.repaint = null;
};

export const isDragScrollRepaintActive = (
  document: Document,
  sessionId: string,
  owner: object
) => {
  const state = readDragState(document);

  return state?.active?.id === sessionId && state.repaint?.owner === owner;
};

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
  const state = readDragState(document);
  const rest = state?.rest;

  if (rest?.owner === owner && rest.key === key) return;

  cancelDragRest(document);

  if (key === null || !state?.active) return;

  const timer = globalThis.setTimeout(() => {
    if (state.rest?.timer === timer) state.rest = null;
    settle(key);
  }, delay);

  state.rest = { key, owner, timer };
};

// Outlives `takeDragSession`, so the drop resolves the target the hover painted.
export const readDragOriginX = (document: Document) =>
  readDragState(document)?.originX;

// Outlives `takeDragSession` until `settleDragSession`, so WebKit touch drops
// that emit (0, 0) coordinates still land where the last dragover pointed.
export const readLastDragOver = (document: Document) =>
  readDragState(document)?.lastDragOver ?? null;

export const clearDragSession = (
  document: Document,
  sourceEditor?: AnyEditor
) => {
  const session = readDragState(document)?.active;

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
  const session = readDragState(document)?.active;

  if (!session || !dataTransfer) return null;

  const types = Array.from(dataTransfer.types);

  if (types.includes(DRAG_SESSION_FORMAT)) {
    const token = dataTransfer.getData
      ? readToken({ getData: dataTransfer.getData.bind(dataTransfer) })
      : null;

    return !token || token === session.id ? session : null;
  }

  if (!isStrippedNativeTransfer(types, dataTransfer, session)) {
    return null;
  }

  if (dataTransfer.getData) {
    const reader = {
      getData: dataTransfer.getData.bind(dataTransfer),
      types: dataTransfer.types,
    };
    const plainText = readPlainText(reader);

    // Protected dragover reads return ''; on drop, a non-empty mismatch
    // rejects an external plain-text drop before custom drop handlers run.
    if (
      plainText !== null &&
      plainText !== '' &&
      plainText !== session.plainText
    ) {
      return null;
    }

    if (types.includes(HTML_FORMAT)) {
      const html = readHtml(reader);

      if (
        html !== null &&
        html !== '' &&
        !matchesSessionHtml(html, plainText, session)
      ) {
        return null;
      }
    }
  }

  return session;
};

export const isDragSessionClaimed = (
  document: Document,
  dataTransfer: Pick<DataTransfer, 'getData'>
) => {
  const token = readToken(dataTransfer);

  return !!token && readDragState(document)?.active?.id === token;
};

export const takeDragSession = ({
  dataTransfer,
  document,
}: {
  dataTransfer: DataTransfer;
  document: Document;
}): DragSession | 'consumed' | null => {
  if (CONSUMED_TRANSFERS.has(dataTransfer)) return 'consumed';

  const state = readDragState(document);
  const session = state?.active ?? null;
  const token = readToken(dataTransfer);

  if (token && state?.consumedId === token) return 'consumed';
  if (!state || !session) return null;

  const types = Array.from(dataTransfer.types);
  let matched = token === session.id;

  if (
    !matched &&
    !token &&
    isStrippedNativeTransfer(types, dataTransfer, session)
  ) {
    const hasPlain = types.includes(PLAIN_TEXT_FORMAT);
    const hasHtml = types.includes(HTML_FORMAT);
    const plainText = hasPlain ? readPlainText(dataTransfer) : null;
    const html = hasHtml ? readHtml(dataTransfer) : null;
    const plainOk = !hasPlain || plainText === session.plainText;
    const htmlOk =
      !hasHtml ||
      (html !== null && matchesSessionHtml(html, plainText, session));

    matched = plainOk && htmlOk;
  }

  if (!matched) return null;

  state.active = null;
  state.consumedId = session.id;
  CONSUMED_TRANSFERS.add(dataTransfer);

  return session;
};

export const settleDragSession = (session: DragSession) => {
  (session as ActiveDragSession).release();
};
