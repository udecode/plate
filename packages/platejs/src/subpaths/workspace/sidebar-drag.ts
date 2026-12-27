import { isRecord } from '../../workspace/values';

/** Visual options for rendering an off-screen HTML5 drag ghost pill for a dragged workspace row. */
export type WorkspaceTreeDragGhostOptions = {
  className?: string;
  icon?: string | null;
  label: string;
  offsetX?: number;
  offsetY?: number;
};

/** Pointer drop intent distinguishing between inserting at a sibling gap (`slot`) and reparenting into a row (`nest`). */
export type WorkspaceTreeDropTarget =
  | { index: number; kind: 'nest' }
  | { kind: 'slot'; slot: number };

/** Vertical viewport bounds of a sidebar tree row and its expanded subtree block used for drop hit-testing. */
export type WorkspaceTreeRowGeometry = {
  blockBottom: number;
  childrenTop?: number | null;
  rowBottom: number;
  rowTop: number;
};

/** Context checked to validate a sidebar tree drop against ancestor cycles, no-op moves, and nesting permissions. */
export type ResolveWorkspaceTreeDropOptions = {
  ancestorIds: readonly string[];
  canNest?: (index: number) => boolean;
  draggedId: string;
  siblingIds: readonly string[];
  target: WorkspaceTreeDropTarget;
};

/** Validated mutation produced for a sidebar tree drop: either reparenting into `parentId` or reordering to `index`. */
export type WorkspaceTreeDropResolution =
  | { index: number; kind: 'reorder' }
  | { kind: 'nest'; parentId: string };

/** Document metadata serialized into HTML5 `DataTransfer` when dragging a workspace sidebar row. */
export type WorkspaceTreeDragPayload = {
  icon?: string | null;
  id: string;
  isDatabase?: boolean;
  parentDocumentId?: string;
  title?: string | null;
};

/** Minimal `DataTransfer` write surface needed to serialize a dragged workspace document payload. */
export type WorkspaceTreeDragWriter = {
  effectAllowed: DataTransfer['effectAllowed'];
  setData: (format: string, data: string) => void;
};

/** Minimal `DataTransfer` read surface used to inspect dragged types during `dragover` and parse payloads on `drop`. */
export type WorkspaceTreeDragReader = {
  getData: (format: string) => string;
  types: ArrayLike<string>;
};

/** MIME type configuration for encoding workspace drag payloads and exposing dragged IDs during `dragover`. */
export type WorkspaceTreeDragCodecOptions = {
  idPrefix?: string;
  mimeType: string;
  treeMimeType?: string;
};

/** Bound `DataTransfer` reader/writer for dragging workspace rows within the sidebar tree or into editor surfaces. */
export type WorkspaceTreeDragCodec = {
  has: (dataTransfer: Pick<WorkspaceTreeDragReader, 'types'>) => boolean;
  idPrefix: string;
  isTree: (dataTransfer: Pick<WorkspaceTreeDragReader, 'types'>) => boolean;
  mimeType: string;
  parse: (
    dataTransfer: WorkspaceTreeDragReader
  ) => WorkspaceTreeDragPayload | null;
  readId: (
    dataTransfer: Pick<WorkspaceTreeDragReader, 'types'>
  ) => string | undefined;
  treeMimeType: string;
  write: (
    dataTransfer: WorkspaceTreeDragWriter,
    payload: WorkspaceTreeDragPayload,
    options?: { tree?: boolean }
  ) => void;
};

/**
 * Computes whether a pointer Y coordinate drops before a row, nests into a row,
 * or drops after a row based on quarter-height edge zones.
 */
export const computeWorkspaceTreeDropTarget = (
  rows: readonly WorkspaceTreeRowGeometry[],
  clientY: number
): WorkspaceTreeDropTarget => {
  for (const [index, row] of rows.entries()) {
    const edge = (row.rowBottom - row.rowTop) / 4;
    const nestBottom =
      row.childrenTop !== null && row.childrenTop !== undefined
        ? row.childrenTop
        : row.rowBottom - edge;

    if (clientY < row.rowTop + edge) return { kind: 'slot', slot: index };
    if (clientY < nestBottom) return { index, kind: 'nest' };
    if (clientY < row.blockBottom) return { kind: 'slot', slot: index + 1 };
  }

  return { kind: 'slot', slot: rows.length };
};

/**
 * Validates a tree drop target against cycle guards, no-op drops, and nesting
 * rules, returning the concrete nest or reorder action.
 */
export const resolveWorkspaceTreeDrop = ({
  ancestorIds,
  canNest,
  draggedId,
  siblingIds,
  target,
}: ResolveWorkspaceTreeDropOptions): WorkspaceTreeDropResolution | null => {
  const normalizedDragged = draggedId.toLowerCase();

  if (
    !normalizedDragged ||
    ancestorIds.some((id) => id.toLowerCase() === normalizedDragged)
  ) {
    return null;
  }

  const from = siblingIds.findIndex(
    (id) => id.toLowerCase() === normalizedDragged
  );

  if (target.kind === 'nest') {
    if (target.index === from) return null;
    if (canNest && !canNest(target.index)) return null;

    const parentId = siblingIds[target.index];

    return parentId ? { kind: 'nest', parentId } : null;
  }

  if (from !== -1 && (target.slot === from || target.slot === from + 1)) {
    return null;
  }

  return {
    index: from !== -1 && from < target.slot ? target.slot - 1 : target.slot,
    kind: 'reorder',
  };
};

/**
 * Computes the insertion slot for a flat reorderable sidebar list (such as
 * Favorites), returning `null` for a no-op adjacent drop.
 */
export const computeWorkspaceListDropSlot = (
  rowMidpoints: readonly number[],
  clientY: number,
  draggedIndex: number
): number | null => {
  let slot = 0;

  for (const midpoint of rowMidpoints) {
    if (clientY > midpoint) slot += 1;
  }

  if (
    draggedIndex !== -1 &&
    (slot === draggedIndex || slot === draggedIndex + 1)
  ) {
    return null;
  }

  return slot;
};

const parseDragPayloadObject = (
  value: unknown
): WorkspaceTreeDragPayload | null => {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || value.id.length === 0) return null;
  if (
    value.title !== undefined &&
    value.title !== null &&
    typeof value.title !== 'string'
  ) {
    return null;
  }
  if (
    value.icon !== undefined &&
    value.icon !== null &&
    typeof value.icon !== 'string'
  ) {
    return null;
  }
  if (value.isDatabase !== undefined && typeof value.isDatabase !== 'boolean') {
    return null;
  }
  if (
    value.parentDocumentId !== undefined &&
    typeof value.parentDocumentId !== 'string'
  ) {
    return null;
  }

  const payload: WorkspaceTreeDragPayload = { id: value.id };

  if (value.icon !== undefined) payload.icon = value.icon;
  if (value.isDatabase !== undefined) payload.isDatabase = value.isDatabase;
  if (value.parentDocumentId !== undefined) {
    payload.parentDocumentId = value.parentDocumentId;
  }
  if (value.title !== undefined) payload.title = value.title;

  return payload;
};

/**
 * Creates a DataTransfer codec for dragging workspace documents within a
 * sidebar tree and out into editor canvases while exposing the dragged ID
 * during `dragover`.
 */
export const createWorkspaceTreeDragCodec = ({
  idPrefix,
  mimeType,
  treeMimeType,
}: WorkspaceTreeDragCodecOptions): WorkspaceTreeDragCodec => {
  const normalizedMime = mimeType.toLowerCase();
  const resolvedIdPrefix = (idPrefix ?? `${normalizedMime}-id-`).toLowerCase();
  const resolvedTreeMime = (
    treeMimeType ?? `${normalizedMime}-tree`
  ).toLowerCase();

  return {
    has: (dataTransfer) =>
      Array.from(dataTransfer.types).includes(normalizedMime),
    idPrefix: resolvedIdPrefix,
    isTree: (dataTransfer) =>
      Array.from(dataTransfer.types).includes(resolvedTreeMime),
    mimeType: normalizedMime,
    parse: (dataTransfer) => {
      const raw = dataTransfer.getData(normalizedMime);

      if (!raw) return null;

      try {
        return parseDragPayloadObject(JSON.parse(raw));
      } catch {
        return null;
      }
    },
    readId: (dataTransfer) =>
      Array.from(dataTransfer.types)
        .find((type) => type.startsWith(resolvedIdPrefix))
        ?.slice(resolvedIdPrefix.length),
    treeMimeType: resolvedTreeMime,
    write: (dataTransfer, payload, { tree = false } = {}) => {
      dataTransfer.effectAllowed = 'all';
      dataTransfer.setData(normalizedMime, JSON.stringify(payload));
      dataTransfer.setData(
        `${resolvedIdPrefix}${payload.id.toLowerCase()}`,
        payload.id
      );
      if (tree) {
        dataTransfer.setData(resolvedTreeMime, payload.id);
      }
    },
  };
};

const SVG_NS = 'http://www.w3.org/2000/svg';

const DEFAULT_DRAG_GHOST_CLASS =
  'inline-flex max-w-[220px] items-center gap-2 rounded-lg border border-border/80 bg-popover px-2.5 py-1.5 font-medium text-popover-foreground text-sm shadow-md';

/** Renders a transient off-screen drag preview pill for a workspace sidebar row and cleans it up next frame. */
export const attachWorkspaceTreeDragGhost = (
  event: {
    currentTarget?: EventTarget | null;
    dataTransfer: Pick<DataTransfer, 'setDragImage'> | null;
  },
  {
    className = DEFAULT_DRAG_GHOST_CLASS,
    icon,
    label,
    offsetX = 14,
    offsetY = 14,
  }: WorkspaceTreeDragGhostOptions
): void => {
  const { dataTransfer } = event;
  const target =
    event.currentTarget instanceof Element ? event.currentTarget : null;
  const doc =
    target?.ownerDocument ??
    (typeof document !== 'undefined' ? document : null);

  if (!dataTransfer?.setDragImage || !doc?.body) return;

  const ghost = doc.createElement('div');

  ghost.className = className;
  ghost.style.cssText =
    'position:fixed;top:-1000px;left:-1000px;pointer-events:none;';
  ghost.inert = true;
  ghost.setAttribute('aria-hidden', 'true');

  const glyph = icon?.trim();

  if (glyph) {
    const emoji = doc.createElement('span');

    emoji.className = 'shrink-0 leading-none';
    emoji.textContent = glyph;
    ghost.append(emoji);
  } else {
    const svg = doc.createElementNS(SVG_NS, 'svg');

    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('class', 'size-4 shrink-0 text-muted-foreground');

    for (const d of [
      'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z',
      'M14 2v6h6M8 13h8M8 17h5',
    ]) {
      const path = doc.createElementNS(SVG_NS, 'path');

      path.setAttribute('d', d);
      svg.append(path);
    }

    ghost.append(svg);
  }

  const text = doc.createElement('span');

  text.className = 'min-w-0 truncate';
  text.textContent = label;
  ghost.append(text);

  doc.body.append(ghost);
  dataTransfer.setDragImage(ghost, offsetX, offsetY);
  globalThis.requestAnimationFrame?.(() => ghost.remove());
};
