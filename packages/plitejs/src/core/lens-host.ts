import type { AnyEditor as Editor, RootKey } from '../interfaces/editor';
import { type EditorLens, EditorLensError } from '../interfaces/lens';
import { type Path, PathApi } from '../interfaces/path';
import { type Point, PointApi } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import {
  type EditorSelection,
  type NodeSelection,
  type Selection,
  SelectionApi,
} from '../interfaces/selection';
import { installKernelCapability } from '../kernel/editor-kernel';
import { getEditorRuntimeOwner } from './editor-runtime';
import type { LensProjectionSnapshot, LensSession } from './lens-runtime';
import { toInternalRoot } from './public-root';
import { filterRecordSelectionIds } from './selection-helpers';

export type LensRuntimeHost = Readonly<{
  lensSessionOf: (owner: Editor, lens: EditorLens) => LensSession;
}>;

export type ViewProjectionBridge = Readonly<{
  getDocumentIdentity: (view: Editor) => unknown;
  isDocumentView: (view: Editor) => boolean;
  mapFromAuthoredView: <T extends Path | Point | Range>(
    view: Editor,
    root: string,
    value: T
  ) => T | null;
  mapToAuthoredView: <T extends Path | Point | Range>(
    view: Editor,
    root: string,
    value: T
  ) => T | null;
  projectAuthoredSelection: (
    view: Editor,
    root: string,
    selection: Selection
  ) => Selection;
  projectLensSnapshot: (
    view: Editor,
    session: LensSession
  ) => LensProjectionSnapshot;
  readPreviewLane: (view: Editor) => 'accepted' | 'proposed' | undefined;
}>;

const LENS_SESSIONS = new WeakMap<object, LensSession>();
const VIEW_LENSES = new WeakMap<object, EditorLens>();

let registeredLensRuntimeHost: LensRuntimeHost | null = null;
let registeredViewProjectionBridge: ViewProjectionBridge | null = null;

/** Register the view-projection bridge (authored preview + document views) without SCC cycles. */
export const registerViewProjectionBridge = (
  bridge: ViewProjectionBridge
): void => {
  registeredViewProjectionBridge = bridge;
};

/** Resolve the current lens projection snapshot for `view` (honoring document and authored preview lanes). */
export const projectLensSnapshotForView = (
  view: Editor,
  session: LensSession
): LensProjectionSnapshot =>
  registeredViewProjectionBridge
    ? registeredViewProjectionBridge.projectLensSnapshot(view, session)
    : session.projectCurrent('stored');

const readViewPreviewLane = (
  view: Editor
): 'accepted' | 'proposed' | undefined =>
  registeredViewProjectionBridge?.readPreviewLane(view);

const isDetachedDocumentView = (view: Editor): boolean =>
  registeredViewProjectionBridge?.isDocumentView(view) === true;

const readDetachedDocumentIdentity = (view: Editor): unknown =>
  registeredViewProjectionBridge?.getDocumentIdentity(view);

/** Register the lens runtime implementation without adding SCC cycles into core. */
export const registerLensRuntimeHost = (host: LensRuntimeHost): void => {
  registeredLensRuntimeHost = host;
};

/** Return the registered lens runtime host. */
export const getLensRuntimeHost = (): LensRuntimeHost => {
  if (!registeredLensRuntimeHost) {
    throw new Error(
      'Lens runtime host is not registered before creating a lens view.'
    );
  }

  return registeredLensRuntimeHost;
};

/** Register a view editor's associated `EditorLens` and `LensSession`. */
export const registerViewLensSession = (
  viewEditor: object,
  viewRuntime: object,
  lens: EditorLens,
  session: LensSession
): void => {
  VIEW_LENSES.set(viewEditor, lens);
  VIEW_LENSES.set(viewRuntime, lens);
  LENS_SESSIONS.set(viewEditor, session);
  LENS_SESSIONS.set(viewRuntime, session);
  installKernelCapability(viewEditor, 'lens', {
    enabled: true,
    getSession: getViewLensSession,
  });
};

/** Return the `EditorLens` bound to `editor`, if any. */
export const getEditorViewLens = (editor: unknown): EditorLens | undefined =>
  typeof editor === 'object' && editor !== null
    ? VIEW_LENSES.get(editor)
    : undefined;

/** Return whether `editor` is a view bound to an `EditorLens`. */
export const isEditorLensView = (editor: unknown): boolean =>
  getEditorViewLens(editor) !== undefined;

/**
 * Return `true` when `path` (in `view`'s projected coordinates) targets a block
 * that had descendants pruned by `elements.where` (an opaque read-only container).
 */
export const isLensPathPrunedContainer = (
  view: Editor,
  path: Path,
  root?: RootKey
): boolean => {
  const session = getViewLensSession(view);

  if (!session) return false;

  const snap = projectLensSnapshotForView(view, session);
  const targetRoot = toInternalRoot(root ?? view.read.view.root());
  const mapping = snap.rootMappings.get(targetRoot);

  if (!mapping || mapping.missingSubtree) return false;
  if (path.length === 0) return mapping.prunedCanonicalIndices.size > 0;

  const v0 = path[0];

  if (v0 === undefined) return false;
  const c0 = mapping.viewToCanonical[v0];

  return c0 !== undefined && mapping.prunedCanonicalIndices.has(c0);
};

/**
 * Return `true` when a `Range` in `snap`'s base coordinates is visible in the
 * lens snapshot without hitting or spanning hidden roots, hidden blocks, or
 * pruned descendants.
 */
export const isLensRangeVisibleInSnapshot = (
  session: LensSession,
  snap: LensProjectionSnapshot,
  canonicalRange: Range,
  defaultRoot: RootKey
): boolean =>
  session.mapCanonicalRangeConfinedToView(canonicalRange, defaultRoot, snap) !==
  null;

/**
 * Return `true` when a canonical `Range` is visible in `view` without hitting
 * or spanning hidden roots, hidden blocks, pruned descendants, or masked text.
 */
export const isLensRangeVisible = (
  view: Editor,
  canonicalRange: Range,
  root?: RootKey
): boolean => {
  const session = getViewLensSession(view);

  if (!session) return true;

  const defaultRoot = toInternalRoot(root ?? view.read.view.root());
  const rangeInBase =
    readViewPreviewLane(view) !== undefined && registeredViewProjectionBridge
      ? registeredViewProjectionBridge.mapToAuthoredView(
          view,
          defaultRoot,
          canonicalRange
        )
      : canonicalRange;

  if (!rangeInBase) return false;

  return isLensRangeVisibleInSnapshot(
    session,
    projectLensSnapshotForView(view, session),
    rangeInBase,
    defaultRoot
  );
};

/** Return the `LensSession` bound to a view editor or runtime, if any. */
export const getViewLensSession = (editor: unknown): LensSession | undefined =>
  typeof editor === 'object' && editor !== null
    ? LENS_SESSIONS.get(editor)
    : undefined;

/**
 * Maps a canonical selection into `view`'s lens paths, or returns it as is
 * for a view without a lens. Null when the selection lives on another root or
 * the lens hides it.
 */
export const toLensViewSelection = (
  view: Editor,
  selection: Selection,
  selectionRoot?: RootKey
): Selection => {
  if (isDetachedDocumentView(view)) return null;
  const lensSession = getViewLensSession(view);

  if (!lensSession || !selection) return selection;

  const viewRoot = toInternalRoot(view.read.view.root());
  const canonicalRoot =
    selectionRoot ?? toInternalRoot(SelectionApi.root(selection));

  if (canonicalRoot !== viewRoot) return null;

  const authoredSelection =
    readViewPreviewLane(view) !== undefined && registeredViewProjectionBridge
      ? registeredViewProjectionBridge.projectAuthoredSelection(
          view,
          canonicalRoot,
          selection
        )
      : selection;

  if (!authoredSelection) return null;

  return lensSession.mapSelectionToView(
    authoredSelection,
    canonicalRoot,
    projectLensSnapshotForView(view, lensSession)
  );
};

const lensDefaultRoot = (view: Editor, explicitRoot?: RootKey): RootKey =>
  explicitRoot ?? toInternalRoot(view.read.view.root());

/** Map a canonical path into `view`'s lens coordinates, or null when hidden. */
const toLensViewPath = (
  view: Editor,
  path: Path,
  root?: RootKey
): Path | null => {
  const lensSession = getViewLensSession(view);

  return lensSession
    ? lensSession.mapCanonicalPathToView(
        path,
        lensDefaultRoot(view, root),
        projectLensSnapshotForView(view, lensSession)
      )
    : path;
};

/** Lift a lens-local path from `view` to canonical coordinates, or null if outside. */
const fromLensViewPath = (
  view: Editor,
  path: Path,
  root?: RootKey
): Path | null => {
  const lensSession = getViewLensSession(view);

  if (!lensSession) return path;

  try {
    return lensSession.liftViewPath(
      path,
      'existing',
      lensDefaultRoot(view, root),
      projectLensSnapshotForView(view, lensSession)
    );
  } catch (error) {
    if (error instanceof EditorLensError) return null;
    throw error;
  }
};

/** Map a canonical point into `view`'s lens coordinates, or null when hidden. */
const toLensViewPoint = (
  view: Editor,
  point: Point,
  defaultRoot?: RootKey
): Point | null => {
  const lensSession = getViewLensSession(view);

  return lensSession
    ? lensSession.mapCanonicalPointToView(
        point,
        lensDefaultRoot(view, defaultRoot),
        projectLensSnapshotForView(view, lensSession)
      )
    : point;
};

/** Lift a lens-local point from `view` to canonical coordinates, or null if outside. */
const fromLensViewPoint = (
  view: Editor,
  point: Point,
  defaultRoot?: RootKey
): Point | null => {
  const lensSession = getViewLensSession(view);

  if (!lensSession) return point;

  try {
    return lensSession.liftViewPoint(
      point,
      lensDefaultRoot(view, defaultRoot),
      projectLensSnapshotForView(view, lensSession)
    );
  } catch (error) {
    if (error instanceof EditorLensError) return null;
    throw error;
  }
};

/** Map a canonical range into `view`'s lens coordinates, failing closed on hidden endpoints or pruned descendants. */
const toLensViewRange = (
  view: Editor,
  range: Range,
  defaultRoot?: RootKey
): Range | null => {
  const lensSession = getViewLensSession(view);

  if (!lensSession) return range;

  return lensSession.mapCanonicalRangeConfinedToView(
    range,
    lensDefaultRoot(view, defaultRoot),
    projectLensSnapshotForView(view, lensSession),
    { allowTopLevelGaps: true }
  );
};

/** Lift a lens-local range using an explicit projection snapshot, or null if outside. */
export const liftLensViewRangeInSnapshot = (
  session: LensSession,
  snap: LensProjectionSnapshot,
  range: Range,
  defaultRoot: RootKey
): Range | null => {
  try {
    const lifted = session.liftViewRange(range, defaultRoot, snap);

    return {
      ...range,
      anchor: lifted.range.anchor,
      focus: lifted.range.focus,
    };
  } catch (error) {
    if (error instanceof EditorLensError) return null;
    throw error;
  }
};

/** Lift a lens-local range from `view` to canonical coordinates, or null if outside. */
const fromLensViewRange = (
  view: Editor,
  range: Range,
  defaultRoot?: RootKey
): Range | null => {
  const lensSession = getViewLensSession(view);

  if (!lensSession) return range;

  return liftLensViewRangeInSnapshot(
    lensSession,
    projectLensSnapshotForView(view, lensSession),
    range,
    lensDefaultRoot(view, defaultRoot)
  );
};

export const hasSameViewCoordinateSpace = (
  fromEditor: Editor,
  toView: Editor
): boolean => {
  if (fromEditor === toView) return true;
  if (getEditorRuntimeOwner(fromEditor) !== getEditorRuntimeOwner(toView)) {
    return false;
  }
  const fromDoc = isDetachedDocumentView(fromEditor);
  const toDoc = isDetachedDocumentView(toView);

  if (fromDoc !== toDoc) return false;
  if (
    fromDoc &&
    readDetachedDocumentIdentity(fromEditor) !==
      readDetachedDocumentIdentity(toView)
  ) {
    return false;
  }

  return (
    getViewLensSession(fromEditor) === getViewLensSession(toView) &&
    readViewPreviewLane(fromEditor) === readViewPreviewLane(toView)
  );
};

const hasSameCoordinateSpace = hasSameViewCoordinateSpace;

const hasIncompatibleDocumentIdentity = (
  fromEditor: Editor,
  toView: Editor
): boolean => {
  if (getEditorRuntimeOwner(fromEditor) !== getEditorRuntimeOwner(toView)) {
    return true;
  }
  const fromDoc = isDetachedDocumentView(fromEditor);
  const toDoc = isDetachedDocumentView(toView);

  if (fromDoc !== toDoc) return true;

  return (
    fromDoc &&
    readDetachedDocumentIdentity(fromEditor) !==
      readDetachedDocumentIdentity(toView)
  );
};

const isOutOfBoundsLocationError = (error: unknown): boolean =>
  error instanceof RangeError ||
  (error instanceof Error &&
    (error.message.startsWith('Node at [') ||
      error.message.startsWith('Point path [') ||
      error.message.startsWith('Cannot resolve token range at [') ||
      error.message === 'The document root does not have a node entry.'));

const hasValidLocationShape = (value: Path | Point | Range): boolean =>
  PathApi.isPath(value) || PointApi.isPoint(value) || RangeApi.isRange(value);

const translateAuthoredBetweenViews = <T extends Path | Point | Range>(
  fromEditor: Editor,
  toView: Editor,
  root: string,
  value: T
): T | null => {
  const fromPreview = readViewPreviewLane(fromEditor);
  const toPreview = readViewPreviewLane(toView);

  if (fromPreview === toPreview || !registeredViewProjectionBridge) {
    return value;
  }
  if (!hasValidLocationShape(value)) {
    return null;
  }

  let current: T | null = value;

  try {
    if (fromPreview !== undefined) {
      current = registeredViewProjectionBridge.mapFromAuthoredView(
        fromEditor,
        root,
        current
      );
      if (current === null) return null;
    }

    if (toPreview !== undefined) {
      current = registeredViewProjectionBridge.mapToAuthoredView(
        toView,
        root,
        current
      );
    }
  } catch (error) {
    if (isOutOfBoundsLocationError(error)) return null;
    throw error;
  }

  return current;
};

const tryResolvePublicRoot = (
  editor: Editor,
  root: RootKey | undefined
): string | null => {
  if (root === undefined) {
    return toInternalRoot(editor.read.view.root());
  }
  try {
    return toInternalRoot(root);
  } catch {
    return null;
  }
};

/** Translate a path from `fromEditor`'s coordinate space into `toView`'s coordinate space. */
export const translatePathBetweenViews = (
  fromEditor: Editor,
  toView: Editor,
  path: Path,
  root?: RootKey
): Path | null => {
  if (hasSameCoordinateSpace(fromEditor, toView)) {
    return path;
  }
  if (hasIncompatibleDocumentIdentity(fromEditor, toView)) {
    return null;
  }
  if (!PathApi.isPath(path)) return null;

  const sourceRoot = lensDefaultRoot(fromEditor, root);
  const fromBase = fromLensViewPath(fromEditor, path, sourceRoot);

  if (!fromBase) return null;

  const toBase = translateAuthoredBetweenViews(
    fromEditor,
    toView,
    sourceRoot,
    fromBase
  );

  return toBase ? toLensViewPath(toView, toBase, sourceRoot) : null;
};

/** Translate a point from `fromEditor`'s coordinate space into `toView`'s coordinate space. */
export const translatePointBetweenViews = (
  fromEditor: Editor,
  toView: Editor,
  point: Point
): Point | null => {
  if (hasSameCoordinateSpace(fromEditor, toView)) {
    return point;
  }
  if (hasIncompatibleDocumentIdentity(fromEditor, toView)) {
    return null;
  }
  if (!PointApi.isPoint(point)) return null;

  const sourceRoot = tryResolvePublicRoot(fromEditor, point.root);

  if (sourceRoot === null) return null;

  const fromBase = fromLensViewPoint(fromEditor, point, sourceRoot);

  if (!fromBase) return null;

  const toBase = translateAuthoredBetweenViews(
    fromEditor,
    toView,
    sourceRoot,
    fromBase
  );

  return toBase ? toLensViewPoint(toView, toBase, sourceRoot) : null;
};

/** Translate a range from `fromEditor`'s coordinate space into `toView`'s coordinate space. */
export const translateRangeBetweenViews = (
  fromEditor: Editor,
  toView: Editor,
  range: Range
): Range | null => {
  if (hasSameCoordinateSpace(fromEditor, toView)) {
    return range;
  }
  if (hasIncompatibleDocumentIdentity(fromEditor, toView)) {
    return null;
  }
  if (!RangeApi.isRange(range)) return null;

  const anchorRoot = tryResolvePublicRoot(fromEditor, range.anchor.root);
  const focusRoot = tryResolvePublicRoot(fromEditor, range.focus.root);

  if (anchorRoot === null || focusRoot === null || anchorRoot !== focusRoot) {
    return null;
  }

  const sourceRoot = toInternalRoot(fromEditor.read.view.root());
  const fromBase = fromLensViewRange(fromEditor, range, sourceRoot);

  if (!fromBase) return null;

  const toBase = translateAuthoredBetweenViews(
    fromEditor,
    toView,
    anchorRoot,
    fromBase
  );

  return toBase ? toLensViewRange(toView, toBase, anchorRoot) : null;
};

const translateNodeSelectionBetweenViews = (
  fromEditor: Editor,
  toView: Editor,
  selection: NodeSelection
): NodeSelection | null => {
  const root =
    selection.root === undefined
      ? toInternalRoot(fromEditor.read.view.root())
      : toInternalRoot(selection.root);
  const paths: Path[] = [];

  for (const path of selection.paths) {
    const mapped = translatePathBetweenViews(fromEditor, toView, path, root);

    if (!mapped) return null;
    paths.push(mapped);
  }

  const anchorPath = translatePathBetweenViews(
    fromEditor,
    toView,
    selection.anchorPath,
    root
  );
  const focusPath = translatePathBetweenViews(
    fromEditor,
    toView,
    selection.focusPath,
    root
  );
  const firstPath = paths[0];

  if (!anchorPath || !focusPath || !firstPath) return null;

  return SelectionApi.nodes([firstPath, ...paths.slice(1)], {
    anchorPath,
    focusPath,
    mode: selection.mode,
    ...(selection.root !== undefined ? { root: selection.root } : {}),
  });
};

/**
 * Translate any 5-arm `EditorSelection` or `Range` from `fromEditor`'s
 * coordinate space into `toView`'s coordinate space, failing closed when any
 * selected node, cell, or range endpoint is hidden in `toView`.
 */
export const translateSelectionBetweenViews = (
  fromEditor: Editor,
  toView: Editor,
  selection: EditorSelection | Range
): EditorSelection | Range | null => {
  if (hasSameCoordinateSpace(fromEditor, toView)) {
    return selection;
  }
  if (hasIncompatibleDocumentIdentity(fromEditor, toView)) {
    return null;
  }

  if (SelectionApi.isNode(selection)) {
    return translateNodeSelectionBetweenViews(fromEditor, toView, selection);
  }

  if (SelectionApi.isGrid(selection)) {
    const grid = fromEditor.read.selection.grid(selection);

    if (!grid) return null;

    const root =
      selection.root === undefined
        ? toInternalRoot(fromEditor.read.view.root())
        : toInternalRoot(selection.root);
    const anchorCellPath = translatePathBetweenViews(
      fromEditor,
      toView,
      selection.anchorCellPath,
      root
    );
    const focusCellPath = translatePathBetweenViews(
      fromEditor,
      toView,
      selection.focusCellPath,
      root
    );

    if (!anchorCellPath || !focusCellPath) return null;

    for (const cellPath of grid.cellPaths) {
      if (!translatePathBetweenViews(fromEditor, toView, cellPath, root)) {
        return null;
      }
    }

    const translated = SelectionApi.grid({
      anchorCellPath,
      focusCellPath,
      ...(selection.root !== undefined ? { root: selection.root } : {}),
    });
    const targetGrid = toView.read.selection.grid(translated);

    if (!targetGrid || targetGrid.cellPaths.length !== grid.cellPaths.length) {
      return null;
    }

    return translated;
  }

  if (SelectionApi.isMultiRange(selection)) {
    const mappedRanges: Range[] = [];

    for (const range of selection.ranges) {
      const mapped = translateRangeBetweenViews(fromEditor, toView, range);

      if (!mapped) return null;
      mappedRanges.push(mapped);
    }

    if (mappedRanges.length < 2) return null;

    return SelectionApi.multiRange(mappedRanges as [Range, Range, ...Range[]], {
      primaryIndex: Math.min(selection.primaryIndex, mappedRanges.length - 1),
    });
  }

  if (SelectionApi.isRecord(selection)) {
    const visibleInFrom = filterRecordSelectionIds(selection, (id) =>
      fromEditor.read.records.has(selection.recordSet, id)
    );

    if (!visibleInFrom) return null;

    return filterRecordSelectionIds(visibleInFrom, (id) =>
      toView.read.records.has(visibleInFrom.recordSet, id)
    );
  }

  const mapped = translateRangeBetweenViews(fromEditor, toView, selection);

  if (!mapped) return null;

  return SelectionApi.isText(selection)
    ? SelectionApi.text(mapped, {
        ...(selection.affinity !== undefined
          ? { affinity: selection.affinity }
          : {}),
        ...(selection.marks !== undefined ? { marks: selection.marks } : {}),
      })
    : mapped;
};
