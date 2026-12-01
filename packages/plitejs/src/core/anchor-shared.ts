import type {
  AnyEditor as Editor,
  NamedRootKey,
  RootKey,
} from '../interfaces/editor';
import { LocationApi } from '../interfaces/location';
import type { Path } from '../interfaces/path';
import { PointApi, type Point } from '../interfaces/point';
import type { Range } from '../interfaces/range';
import {
  assertDocumentRootKey,
  readDocumentRootChildren,
} from '../internal/root-location';
import { DocumentIndex } from './change/document-index';
import type { JsonEditorValue } from './change/tokens';
import { getDocumentViewDocument, isDocumentView } from './document-view-read';
import {
  getEditorRuntime,
  getEditorRuntimeOwner,
  getEditorRuntimeRoot,
} from './editor-runtime';

export type AnchorValue = Path | Point | Range;
export type AnchorAssociation = 'backward' | 'forward';
export type RangeAnchorAssociation = AnchorAssociation | 'inward' | 'outward';
export type AnchorDeletionPolicy = 'drop' | 'nearest';

/** Stored range snapshot paired with its document value for exact history effect rebasing. */
export type HistoryRangeAnchor = Readonly<{
  association: RangeAnchorAssociation;
  deletion: AnchorDeletionPolicy;
  range: Range;
  root?: NamedRootKey;
  value: JsonEditorValue;
  voidTypes?: readonly string[];
}>;

export type AnchorOptions<
  TValue extends AnchorValue,
  TRoot extends RootKey = RootKey,
> = Readonly<{
  association?: TValue extends Range
    ? RangeAnchorAssociation
    : AnchorAssociation;
  deletion: AnchorDeletionPolicy;
  root?: NamedRootKey<TRoot>;
}>;

/**
 * An anchor as a reader that does not own it sees it: the same handle as its
 * owner's `Anchor`, without `release()`.
 */
export interface ReadonlyAnchor<TValue extends AnchorValue> {
  readonly association: TValue extends Range
    ? RangeAnchorAssociation
    : AnchorAssociation;
  readonly deletion: AnchorDeletionPolicy;
  readonly kind: TValue extends Range
    ? 'range'
    : TValue extends Point
      ? 'point'
      : 'path';
  readonly root: NamedRootKey | undefined;
  /**
   * Resolve in the view that captured this anchor, or as `view` reads it.
   * `view` must be a view of the same editor whose root is the anchor's root
   * or the page.
   */
  resolve(view?: Editor): TValue | null;
}

export interface Anchor<
  TValue extends AnchorValue,
> extends ReadonlyAnchor<TValue> {
  release(): TValue | null;
}

export const ANCHOR_RUNTIME_IDS = new WeakMap<object, number>();
export const ANCHOR_STORED_RESOLVERS = new WeakMap<
  object,
  () => AnchorValue | null
>();

/** The runtime ID that history's anchor records name this anchor by. */
export const getAnchorRuntimeId = (anchor: object) =>
  ANCHOR_RUNTIME_IDS.get(anchor) ?? null;

/**
 * Resolve an anchor in stored document coordinates regardless of the capture
 * view's authored preview mode.
 */
export const resolveStoredAnchor = <TValue extends AnchorValue>(
  anchor: ReadonlyAnchor<TValue>
): TValue | null => {
  const resolver = ANCHOR_STORED_RESOLVERS.get(anchor);

  return resolver ? (resolver() as TValue | null) : anchor.resolve();
};

export const anchorOwnerOf = (editor: Editor): object =>
  isDocumentView(editor)
    ? (getDocumentViewDocument(editor) ?? getEditorRuntime(editor))
    : getEditorRuntimeOwner(editor);

export const assertAnchorView = (
  editor: Editor,
  root: string,
  view?: Editor
) => {
  if (!view) return;
  const viewRoot = getEditorRuntimeRoot(view);
  if (
    getEditorRuntimeOwner(view) !== getEditorRuntimeOwner(editor) ||
    (isDocumentView(editor) && anchorOwnerOf(view) !== anchorOwnerOf(editor)) ||
    (viewRoot !== root && viewRoot !== 'main')
  ) {
    throw new Error(
      "Resolve an anchor in a view of the same editor, in the anchor's root or the page."
    );
  }
};

export const rootNodes = (value: JsonEditorValue, root: string) =>
  readDocumentRootChildren(value, root) ?? [];

export const hasRoot = (value: JsonEditorValue, root: string) =>
  root === 'main' || Object.hasOwn(value.roots ?? {}, root);

export const indexedRoot = (value: JsonEditorValue, root: string) =>
  DocumentIndex.fromValue(rootNodes(value, root));

export const pointRoot = (point: Point, fallback: RootKey) =>
  point.root ?? fallback;

export const resolveAnchorRoot = (
  explicitRoot: RootKey | undefined,
  optionRoot: RootKey | undefined,
  defaultRoot: RootKey,
  pointValue: Point | null,
  rangeValue: Range | null
): RootKey => {
  if (
    rangeValue &&
    (rangeValue.anchor.root ?? 'main') !== (rangeValue.focus.root ?? 'main')
  ) {
    throw new Error('A range anchor cannot cross document roots.');
  }

  const rangeRoot = rangeValue?.anchor.root;
  const root =
    explicitRoot ?? rangeRoot ?? pointValue?.root ?? optionRoot ?? defaultRoot;

  assertDocumentRootKey(root);

  if (
    rangeValue &&
    (pointRoot(rangeValue.anchor, root) !== root ||
      pointRoot(rangeValue.focus, root) !== root)
  ) {
    throw new Error('A range anchor cannot cross document roots.');
  }

  return root;
};

export const withPublicPointRoot = (
  point: Point,
  root: RootKey,
  includeRoot: boolean
): Point => ({
  offset: point.offset,
  path: [...point.path],
  ...(includeRoot ? { root } : {}),
});

export const normalizeCapturedRangeRoot = (
  range: Range,
  root: RootKey
): Range => {
  const includeRoot =
    range.anchor.root !== undefined || range.focus.root !== undefined;

  if (!includeRoot) return range;

  return {
    anchor: withPublicPointRoot(range.anchor, root, true),
    focus: withPublicPointRoot(range.focus, root, true),
  };
};

export const freezeAnchorValue = <T extends AnchorValue | null>(
  anchorValue: T
): T => {
  if (anchorValue == null) return anchorValue;
  if (LocationApi.isPath(anchorValue)) {
    return Object.isFrozen(anchorValue)
      ? anchorValue
      : Object.freeze(anchorValue);
  }
  if (PointApi.isPoint(anchorValue)) {
    if (!Object.isFrozen(anchorValue.path)) Object.freeze(anchorValue.path);
    return Object.isFrozen(anchorValue)
      ? anchorValue
      : Object.freeze(anchorValue);
  }
  if (!Object.isFrozen(anchorValue.anchor.path)) {
    Object.freeze(anchorValue.anchor.path);
  }
  if (!Object.isFrozen(anchorValue.anchor)) Object.freeze(anchorValue.anchor);
  if (!Object.isFrozen(anchorValue.focus.path)) {
    Object.freeze(anchorValue.focus.path);
  }
  if (!Object.isFrozen(anchorValue.focus)) Object.freeze(anchorValue.focus);
  return Object.isFrozen(anchorValue)
    ? anchorValue
    : Object.freeze(anchorValue);
};

export const cloneAnchorValue = (
  anchorValue: AnchorValue | null
): AnchorValue | null => {
  if (anchorValue == null) return null;
  if (LocationApi.isPath(anchorValue)) return [...anchorValue];
  if (PointApi.isPoint(anchorValue)) {
    return { ...anchorValue, path: [...anchorValue.path] };
  }

  return {
    ...anchorValue,
    anchor: { ...anchorValue.anchor, path: [...anchorValue.anchor.path] },
    focus: { ...anchorValue.focus, path: [...anchorValue.focus.path] },
  };
};
