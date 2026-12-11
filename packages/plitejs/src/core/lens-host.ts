import type {
  AnyEditor as Editor,
  EditorUpdateTransaction,
  RootKey,
  Value,
} from '../interfaces/editor';
import { type EditorLens, EditorLensError } from '../interfaces/lens';
import type { Path } from '../interfaces/path';
import type { Point } from '../interfaces/point';
import type { Range } from '../interfaces/range';
import {
  type EditorSelection,
  type NodeSelection,
  type Selection,
  SelectionApi,
} from '../interfaces/selection';
import type { LensProjectionSnapshot, LensSession } from './lens-runtime';
import { toInternalRoot } from './public-root';
import { filterRecordSelectionIds } from './selection-helpers';

export type LensRuntimeHost = Readonly<{
  lensSessionOf: (owner: Editor, lens: EditorLens) => LensSession;
  wrapLensTransaction: <V extends Value>(
    owner: Editor,
    viewTx: EditorUpdateTransaction<V>,
    baseTx: EditorUpdateTransaction<V>,
    session: LensSession,
    viewRoot: RootKey
  ) => EditorUpdateTransaction<V>;
}>;

const LENS_SESSIONS = new WeakMap<object, LensSession>();
const VIEW_LENSES = new WeakMap<object, EditorLens>();

let registeredLensRuntimeHost: LensRuntimeHost | null = null;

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

  const snap = session.projectCurrent('stored');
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
): boolean => {
  const mapped = session.mapSelectionToView(
    SelectionApi.text(canonicalRange),
    defaultRoot,
    snap
  );

  if (!mapped || mapped.kind !== 'text') return false;

  const targetRoot = canonicalRange.anchor.root ?? defaultRoot;
  const mapping = snap.rootMappings.get(targetRoot);

  if (mapping && !mapping.missingSubtree) {
    const baseLen = mapping.basePath.length;
    const aTop = canonicalRange.anchor.path[baseLen];
    const fTop = canonicalRange.focus.path[baseLen];
    const vAnchorTop = mapped.anchor.path[0];
    const vFocusTop = mapped.focus.path[0];

    if (
      aTop !== undefined &&
      fTop !== undefined &&
      vAnchorTop !== undefined &&
      vFocusTop !== undefined &&
      Math.abs(fTop - aTop) !== Math.abs(vFocusTop - vAnchorTop)
    ) {
      return false;
    }
  }

  return true;
};

/**
 * Return `true` when a canonical `Range` is visible in `view` without hitting
 * or spanning hidden roots, hidden blocks, or pruned descendants.
 */
export const isLensRangeVisible = (
  view: Editor,
  canonicalRange: Range,
  root?: RootKey
): boolean => {
  const session = getViewLensSession(view);

  if (!session) return true;

  return isLensRangeVisibleInSnapshot(
    session,
    session.projectCurrent('stored'),
    canonicalRange,
    toInternalRoot(root ?? view.read.view.root())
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
  const lensSession = getViewLensSession(view);

  if (!lensSession || !selection) return selection;

  const viewRoot = toInternalRoot(view.read.view.root());
  const canonicalRoot =
    selectionRoot ?? toInternalRoot(SelectionApi.root(selection));

  if (canonicalRoot !== viewRoot) return null;

  return lensSession.mapSelectionToView(
    selection,
    canonicalRoot,
    lensSession.projectCurrent('stored')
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
        lensSession.projectCurrent('stored')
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
      lensSession.projectCurrent('stored')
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
        lensSession.projectCurrent('stored')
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
      lensSession.projectCurrent('stored')
    );
  } catch (error) {
    if (error instanceof EditorLensError) return null;
    throw error;
  }
};

/** Map a canonical range into `view`'s lens coordinates, or null when either end is hidden. */
const toLensViewRange = (
  view: Editor,
  range: Range,
  defaultRoot?: RootKey
): Range | null => {
  const lensSession = getViewLensSession(view);

  if (!lensSession) return range;

  const snap = lensSession.projectCurrent('stored');
  const resolvedDefaultRoot = lensDefaultRoot(view, defaultRoot);
  const anchorRoot =
    range.anchor.root === undefined
      ? resolvedDefaultRoot
      : toInternalRoot(range.anchor.root);
  const focusRoot =
    range.focus.root === undefined
      ? resolvedDefaultRoot
      : toInternalRoot(range.focus.root);

  if (anchorRoot !== focusRoot) return null;

  const anchor = lensSession.mapCanonicalPointToView(
    range.anchor,
    resolvedDefaultRoot,
    snap
  );
  const focus = lensSession.mapCanonicalPointToView(
    range.focus,
    resolvedDefaultRoot,
    snap
  );

  return anchor && focus ? { ...range, anchor, focus } : null;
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
  defaultRoot?: RootKey,
  baseLane: 'accepted' | 'proposed' | 'stored' = 'stored'
): Range | null => {
  const lensSession = getViewLensSession(view);

  if (!lensSession) return range;

  return liftLensViewRangeInSnapshot(
    lensSession,
    lensSession.projectCurrent(baseLane),
    range,
    lensDefaultRoot(view, defaultRoot)
  );
};

/** Translate a path from `fromEditor`'s coordinate space into `toView`'s coordinate space. */
export const translatePathBetweenViews = (
  fromEditor: Editor,
  toView: Editor,
  path: Path,
  root?: RootKey
): Path | null => {
  if (getViewLensSession(fromEditor) === getViewLensSession(toView)) {
    return path;
  }

  const sourceRoot = lensDefaultRoot(fromEditor, root);
  const canonical = fromLensViewPath(fromEditor, path, sourceRoot);

  return canonical ? toLensViewPath(toView, canonical, sourceRoot) : null;
};

/** Translate a point from `fromEditor`'s coordinate space into `toView`'s coordinate space. */
export const translatePointBetweenViews = (
  fromEditor: Editor,
  toView: Editor,
  point: Point
): Point | null => {
  if (getViewLensSession(fromEditor) === getViewLensSession(toView)) {
    return point;
  }

  const sourceRoot =
    point.root === undefined
      ? toInternalRoot(fromEditor.read.view.root())
      : toInternalRoot(point.root);
  const canonical = fromLensViewPoint(fromEditor, point, sourceRoot);

  return canonical ? toLensViewPoint(toView, canonical, sourceRoot) : null;
};

/** Translate a range from `fromEditor`'s coordinate space into `toView`'s coordinate space. */
export const translateRangeBetweenViews = (
  fromEditor: Editor,
  toView: Editor,
  range: Range
): Range | null => {
  if (getViewLensSession(fromEditor) === getViewLensSession(toView)) {
    return range;
  }

  const sourceRoot = toInternalRoot(fromEditor.read.view.root());
  const canonical = fromLensViewRange(fromEditor, range, sourceRoot);

  return canonical ? toLensViewRange(toView, canonical, sourceRoot) : null;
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
 * Translate any 4-arm `EditorSelection` or `Range` from `fromEditor`'s
 * coordinate space into `toView`'s coordinate space, failing closed when any
 * selected node, cell, or range endpoint is hidden in `toView`.
 */
export const translateSelectionBetweenViews = (
  fromEditor: Editor,
  toView: Editor,
  selection: EditorSelection | Range
): EditorSelection | Range | null => {
  if (getViewLensSession(fromEditor) === getViewLensSession(toView)) {
    return selection;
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

  return translateRangeBetweenViews(fromEditor, toView, selection);
};
