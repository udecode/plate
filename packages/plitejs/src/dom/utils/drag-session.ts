import {
  type Anchor,
  ElementApi,
  type NodeKey,
  type Range,
  SelectionApi,
} from '../..';
import {
  getEditorRuntimeOwner,
  getEditorSchema,
} from '../../core/editor-runtime';
import type { AnyEditor } from '../../interfaces/editor';
import { clearDropIndicators } from './drop-indicator';

const DRAG_SESSION_FORMAT = 'application/x-editor-drag-session';
const FILES_FORMAT = 'Files';
const HTML_FORMAT = 'text/html';
const PLAIN_TEXT_FORMAT = 'text/plain';
const EDITOR_FRAGMENT_ATTRIBUTE = /data-editor-fragment="([^"]+)"/;
const DRAGGING_ATTRIBUTE = 'data-editor-dragging';
const SESSIONS = new WeakMap<Document, ActiveDragSession>();
const ORIGINS = new WeakMap<Document, number>();
const LAST_DRAG_OVER = new WeakMap<
  Document,
  Readonly<{ clientX: number; clientY: number; target: EventTarget | null }>
>();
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
const TAKEN = new WeakMap<Document, PendingSettle>();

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

type PendingSettle = {
  readonly session: ActiveDragSession;
  targetEditor: AnyEditor | null;
  targetVersionBefore: number | null;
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
  const rest = RESTS.get(document);

  if (!rest || (owner && rest.owner !== owner)) return;

  globalThis.clearTimeout(rest.timer);
  RESTS.delete(document);
};

const endSession = (document: Document, session: ActiveDragSession) => {
  if (SESSIONS.get(document) === session) SESSIONS.delete(document);
  if (TAKEN.get(document)?.session === session) TAKEN.delete(document);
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
  const html = readHtml(dataTransfer);
  const fragment = extractEditorFragment(html);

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
      LAST_DRAG_OVER.set(document, {
        clientX: event.clientX,
        clientY: event.clientY,
        target: event.target,
      });
    }
  };
  // Browsers repeat dragover for a held pointer only periodically, so content
  // scrolling under it would leave the indicator at stale viewport coordinates.
  const repaint = () => REPAINTS.get(document)?.repaint();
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
      REPAINTS.delete(document);
      ORIGINS.delete(document);
      LAST_DRAG_OVER.delete(document);
      cancelDragRest(document);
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

// Outlives `takeDragSession` until `settleDragSession`, so WebKit touch drops
// that emit (0, 0) coordinates still land where the last dragover pointed.
export const readLastDragOver = (document: Document) =>
  LAST_DRAG_OVER.get(document) ?? null;

export const noteDropTargetEditor = (document: Document, editor: AnyEditor) => {
  const pending = TAKEN.get(document);

  if (!pending || !pending.session.draggedBlock) return;

  pending.targetEditor = editor;
  pending.targetVersionBefore =
    editor.read((state) => state.lastCommit()?.version) ?? null;
};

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

  SESSIONS.delete(document);
  CONSUMED.set(document, session.id);
  CONSUMED_TRANSFERS.add(dataTransfer);
  TAKEN.set(document, {
    session,
    targetEditor: null,
    targetVersionBefore: null,
  });

  return session;
};

// Cross-editor block drops copy into an editor that may not mount a visual
// NodeSelection highlight; placing a collapsed caret in a non-void text block
// prevents immediate typing from silently replacing the dropped block.
const collapseCrossEditorBlockDropSelection = (
  session: ActiveDragSession,
  targetEditor: AnyEditor | null,
  versionBefore: number | null
) => {
  if (!session.draggedBlock || !targetEditor) return;
  if (
    getEditorRuntimeOwner(targetEditor) ===
    getEditorRuntimeOwner(session.sourceEditor)
  ) {
    return;
  }

  const versionAfter =
    targetEditor.read((state) => state.lastCommit()?.version) ?? null;

  if (versionAfter === versionBefore) return;

  const selection = targetEditor.read.selection.value();

  if (!SelectionApi.isNode(selection) || selection.paths.length === 0) return;

  const landedPath = selection.paths.at(-1);

  if (!landedPath) return;

  const entry = targetEditor.read.nodes.get(landedPath);
  const schema = getEditorSchema(targetEditor);

  if (!entry || !ElementApi.isElement(entry[0]) || schema.isVoid(entry[0])) {
    return;
  }

  const end = targetEditor.read.points.end(landedPath);

  if (!end) return;

  const insideVoid = targetEditor.read.nodes.above({
    at: end.path,
    match: (node) => ElementApi.isElement(node) && schema.isVoid(node),
  });

  if (insideVoid) return;

  targetEditor.update((tx) => {
    tx.selection.set({ anchor: end, focus: end });
  });
};

export const settleDragSession = (session: DragSession) => {
  const active = session as ActiveDragSession;
  const pending = TAKEN.get(active.document);

  if (pending?.session === active) {
    TAKEN.delete(active.document);
    collapseCrossEditorBlockDropSelection(
      active,
      pending.targetEditor,
      pending.targetVersionBefore
    );
  }

  active.release();
};
