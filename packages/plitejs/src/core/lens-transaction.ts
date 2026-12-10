import type {
  AnyEditor as Editor,
  EditorDocumentValue,
  EditorSelectionTarget,
  EditorStateRecordsApi,
  EditorUpdateTransaction,
  NodeKey,
  NodeTarget,
  ReadValue,
  RootKey,
  SnapshotInput,
  Value,
} from '../interfaces/editor';
import { ElementApi, type Element } from '../interfaces/element';
import { EditorLensError } from '../interfaces/lens';
import type { Descendant } from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import { type Point, PointApi } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import { type Selection, SelectionApi } from '../interfaces/selection';
import { TextApi } from '../interfaces/text';
import { getDefined } from '../internal/get-defined';
import { readNamedRootChildren } from '../internal/root-location';
import {
  type ActiveLensProjection,
  withActiveScopeFrame,
} from './active-scope';
import type { DocumentChange } from './change/document-change';
import { DocumentIndex } from './change/document-index';
import type { V4PropDelta } from './change/v4/types';
import {
  readStoredDocumentRevision,
  readStoredElementRevision,
} from './document-revisions';
import { copyCompiledEditorSchemaApi, getEditorSchema } from './editor-runtime';
import { liftProjectedDocumentChange } from './lens-change-lift';
import type {
  ActiveLensDraftScope,
  LensProjectionSnapshot,
  LensSession,
} from './lens-runtime';
import {
  collectOwnedRootsInChildren,
  getActiveLensDraftScope,
  toIndexRecordsApi,
} from './lens-runtime';
import { getActiveDocumentChangeBuilder } from './owner-store';
import { MAIN_ROOT_KEY, toInternalRoot, toPublicRoot } from './public-root';
import { EditorReadOnlyError } from './refusal';
import { snapshotIndexOf } from './snapshot-index';
import { readStateFieldFromDocumentValue } from './state-field-runtime';
import { getLiveSelection, getLiveSelectionRoot } from './state-view';
import {
  EMPTY_LENS_FIELD_DOC,
  isIterableIterator,
  stepIteratorInFrame,
  VIEW_SCHEMA_READ_METHODS,
} from './view-read-policy';

const asNodeArray = <T extends Descendant>(value: T | readonly T[]): T[] =>
  Array.isArray(value) ? [...value] : [value as T];

const isAtBlockStart = (
  children: readonly Descendant[],
  canonicalPath: Path,
  offset: number,
  basePath: Path
): boolean => {
  if (offset !== 0) return false;
  const blockPath = canonicalPath.slice(0, basePath.length + 1);
  const index = DocumentIndex.fromValue(children);
  const blockNode = index.node(blockPath);

  if (!blockNode || !ElementApi.isElement(blockNode)) return false;

  // Walk from blockPath to canonicalPath checking every intermediate child index is 0.
  for (let i = blockPath.length; i < canonicalPath.length; i += 1) {
    if (canonicalPath[i] !== 0) return false;
  }

  return true;
};

const isAtBlockEnd = (
  children: readonly Descendant[],
  canonicalPath: Path,
  offset: number,
  basePath: Path
): boolean => {
  const index = DocumentIndex.fromValue(children);
  const leaf = index.node(canonicalPath);

  if (!leaf || !TextApi.isText(leaf) || offset !== leaf.text.length) {
    return false;
  }

  // Walk from blockPath to canonicalPath checking every intermediate child is the last child.
  for (let i = basePath.length + 1; i < canonicalPath.length; i += 1) {
    const parentPath = canonicalPath.slice(0, i);
    const parent = index.node(parentPath);

    if (!parent || !ElementApi.isElement(parent)) return false;
    if (canonicalPath[i] !== parent.children.length - 1) return false;
  }

  return true;
};

const extractCanonicalTopIndex = (path: Path, basePath: Path): number =>
  getDefined(path[basePath.length]);

type UntypedTxFn = (...args: readonly unknown[]) => unknown;
type UntypedTxGroup = Readonly<Record<string, UntypedTxFn>>;
type UntypedBaseTx = Readonly<{
  blocks: UntypedTxGroup;
  break: UntypedTxGroup;
  marks: UntypedTxGroup;
  nodes: UntypedTxGroup;
  roots: UntypedTxGroup;
  selection: UntypedTxGroup;
  slice: UntypedTxGroup;
  text: UntypedTxGroup;
}>;

const LENS_TX_ALLOWED_READS = {
  marks: new Set<string>(),
  nodes: new Set([
    'above',
    'block',
    'blocks',
    'children',
    'elementReadOnly',
    'entries',
    'find',
    'first',
    'get',
    'has',
    'isContent',
    'isEmpty',
    'isSelectable',
    'last',
    'leaf',
    'levels',
    'next',
    'parent',
    'path',
    'previous',
    'revision',
    'some',
    'toArray',
    'void',
  ]),
  points: new Set([
    'after',
    'before',
    'end',
    'get',
    'isEdge',
    'isEnd',
    'isStart',
    'isWordEnd',
    'positions',
    'start',
  ]),
  ranges: new Set(['edges', 'fromEntries', 'get', 'isEmpty', 'unhang']),
  selection: new Set([
    'contains',
    'grid',
    'intersects',
    'isAcrossBlocks',
    'isAtBlockEnd',
    'isAtBlockStart',
    'isCollapsed',
    'isExpanded',
    'isValid',
    'isWithinBlock',
    'nodeMode',
    'nodes',
    'ranges',
    'value',
  ]),
  slice: new Set(['get']),
  text: new Set(['string']),
} as const;

/**
 * Wrap a view-scoped `EditorUpdateTransaction` with full bidirectional lens
 * coordinate lifting, live projected draft reads, record ACL lifting, subtree
 * containment, gap-spanning protection, and post-delete selection clamping.
 */
export const wrapLensTransaction = <V extends Value>(
  owner: Editor,
  viewTx: EditorUpdateTransaction<V>,
  baseTx: EditorUpdateTransaction<V>,
  session: LensSession,
  viewRoot: RootKey
): EditorUpdateTransaction<V> => {
  const rawTx = baseTx as unknown as UntypedBaseTx;
  const txIndexSession = { txDraft: true, session };
  let txDraftIndexRevision = 0;
  let lastDraftDoc: EditorDocumentValue | null = null;
  let lastDraftSession: unknown = null;
  const liveSnap = (): LensProjectionSnapshot =>
    session.projectCurrent('stored');
  // The canonical caret: lens frames read the caret in lens paths.
  const canonicalSelection = () =>
    withActiveScopeFrame(
      owner,
      { lensProjection: undefined, readSelection: undefined },
      () => getLiveSelection(owner)
    );
  const canonicalSelectionRoot = () =>
    withActiveScopeFrame(
      owner,
      { lensProjection: undefined, readSelection: undefined },
      () => getLiveSelectionRoot(owner)
    );
  const mapLiveSelectionForView = (snap: LensProjectionSnapshot) => {
    const selRoot = canonicalSelectionRoot();

    return selRoot === viewRoot
      ? session.mapSelectionToView(canonicalSelection(), selRoot, snap)
      : null;
  };

  const runInLiveLensReadFrame = <T>(fn: () => T): T => {
    const snap = liveSnap();

    if (
      snap.document !== lastDraftDoc ||
      snap.sessionRecords !== lastDraftSession
    ) {
      txDraftIndexRevision += 1;
      lastDraftDoc = snap.document;
      lastDraftSession = snap.sessionRecords;
    }

    const activeLens: ActiveLensProjection = Object.freeze({
      document: snap.document,
      indexRevision: txDraftIndexRevision,
      readRecords: toIndexRecordsApi(snap.recordsApi),
      session: txIndexSession,
      sessionRecords: snap.sessionRecords,
    });

    return withActiveScopeFrame(
      owner,
      {
        activeChildrenRoot: viewRoot,
        lensProjection: activeLens,
        readProjection: { lane: 'stored', value: snap.document },
        readProjectionRoot: viewRoot,
        readSelection: {
          root: canonicalSelectionRoot(),
          selection: () => mapLiveSelectionForView(snap),
        },
      },
      fn
    );
  };

  const wrapReadGroup = <T extends Record<PropertyKey, unknown>>(
    groupName: keyof typeof LENS_TX_ALLOWED_READS,
    group: T,
    overrides?: Record<PropertyKey, unknown>
  ): T => {
    const allowedReads = LENS_TX_ALLOWED_READS[groupName];
    const out: Record<PropertyKey, unknown> = {};

    for (const key of Object.keys(group)) {
      if (overrides && Object.hasOwn(overrides, key)) continue;
      const val = group[key];

      if (typeof val === 'function') {
        if (!allowedReads.has(key)) {
          out[key] = () => {
            throw new EditorLensError(
              'confinement-violation',
              `tx.${groupName}.${key}() is not allowed in a lens transaction.`
            );
          };
          continue;
        }
        out[key] = (...args: unknown[]) => {
          const result = runInLiveLensReadFrame(() =>
            (val as (...a: unknown[]) => unknown).apply(group, args)
          );

          return isIterableIterator(result)
            ? stepIteratorInFrame(result, runInLiveLensReadFrame)
            : result;
        };
      } else {
        out[key] = val;
      }
    }
    if (overrides) {
      for (const key of Reflect.ownKeys(overrides)) {
        out[key] = overrides[key];
      }
    }

    return Object.freeze(out) as T;
  };

  const getDraftScope = (): ActiveLensDraftScope => {
    const scope = getActiveLensDraftScope(owner);

    if (!scope) {
      throw new EditorLensError(
        'non-interference',
        'Missing active lens draft scope.'
      );
    }

    return scope;
  };

  const assertBlocksWritableHere = () => {
    if (session.isBlocksReadOnly()) {
      throw new EditorReadOnlyError(
        'Cannot edit blocks through a read-only lens view.'
      );
    }
  };

  const getActiveViewRange = (snap: LensProjectionSnapshot): Range | null => {
    const sel = mapLiveSelectionForView(snap);

    if (!sel) return null;
    if (SelectionApi.isText(sel)) {
      return { anchor: sel.anchor, focus: sel.focus };
    }

    return null;
  };

  const clampSelectionIfHidden = () => {
    const postSnap = liveSnap();
    const liveSel = canonicalSelection();
    const selRoot = canonicalSelectionRoot();

    if (!liveSel || selRoot !== viewRoot) return;
    const mapped = session.mapSelectionToView(liveSel, selRoot, postSnap);

    if (mapped) return;
    if (SelectionApi.isText(liveSel)) {
      const clamped = session.clampCanonicalPointToVisible(
        liveSel.focus,
        viewRoot,
        postSnap
      );

      baseTx.selection.set(
        clamped ? { anchor: clamped, focus: clamped } : null
      );
    } else if (SelectionApi.isMultiRange(liveSel)) {
      const clamped = session.clampCanonicalPointToVisible(
        liveSel.ranges[liveSel.primaryIndex].focus,
        viewRoot,
        postSnap
      );

      baseTx.selection.set(
        clamped ? { anchor: clamped, focus: clamped } : null
      );
    } else {
      baseTx.selection.set(null);
    }
  };

  const liftExplicitAt = (
    at: unknown,
    mode: 'existing' | 'insert',
    snap: LensProjectionSnapshot
  ): unknown => {
    if (at === undefined) return undefined;
    if (PathApi.isPath(at)) {
      return session.liftViewPath(at, mode, viewRoot, snap);
    }
    if (PointApi.isPoint(at)) {
      return session.liftViewPoint(at, viewRoot, snap);
    }
    if (RangeApi.isRange(at)) {
      return session.liftViewRange(at, viewRoot, snap).range;
    }
    if (
      SelectionApi.isNode(at) ||
      SelectionApi.isGrid(at) ||
      SelectionApi.isMultiRange(at)
    ) {
      const lifted = session.liftSelectionTarget(at, viewRoot, snap);

      if (!lifted) {
        throw new EditorLensError(
          'hidden-target',
          'Selection targets a hidden node.'
        );
      }

      return lifted;
    }

    // NodeKey | Descendant | { id }
    const viewPath = session.resolveVisibleNodePath(
      at as NodeTarget,
      viewRoot,
      snap
    );

    return session.liftViewPath(viewPath, mode, viewRoot, snap);
  };

  const assertLocationWritable = (
    target: unknown,
    snap: LensProjectionSnapshot,
    options?: Readonly<{ allowGap?: boolean; removing?: boolean }>
  ) => {
    assertBlocksWritableHere();

    if (RangeApi.isRange(target)) {
      const targetRoot = toInternalRoot(target.anchor.root) || viewRoot;
      const mapping = snap.rootMappings.get(targetRoot);

      if (!mapping || mapping.missingSubtree) {
        throw new EditorLensError(
          'subtree-missing',
          'Focused subtree container is missing.'
        );
      }

      const lifted = session.liftViewRange(target, targetRoot, snap);

      if (!lifted.contiguous && !options?.allowGap) {
        throw new EditorLensError(
          'gap-spanning-write',
          'Cannot perform a destructive or structural write across a hidden block gap.'
        );
      }

      const canonicalIndices: number[] = [];

      for (let v = lifted.vStart; v <= lifted.vEnd; v += 1) {
        canonicalIndices.push(getDefined(mapping.viewToCanonical[v]));
      }
      if (options?.removing) {
        session.assertBlocksRemovable(canonicalIndices, targetRoot, snap);
      } else {
        session.assertBlocksWritable(canonicalIndices, targetRoot, snap);
      }

      return;
    }

    if (PointApi.isPoint(target)) {
      const targetRoot = toInternalRoot(target.root) || viewRoot;
      const mapping = snap.rootMappings.get(targetRoot);

      if (!mapping || mapping.missingSubtree) {
        throw new EditorLensError(
          'subtree-missing',
          'Focused subtree container is missing.'
        );
      }

      const lifted = session.liftViewPoint(target, targetRoot, snap);
      const cIdx = extractCanonicalTopIndex(lifted.path, mapping.basePath);

      if (options?.removing) {
        session.assertBlocksRemovable([cIdx], targetRoot, snap);
      } else {
        session.assertBlocksWritable([cIdx], targetRoot, snap);
      }

      return;
    }

    const mapping = snap.rootMappings.get(viewRoot);

    if (!mapping || mapping.missingSubtree) {
      throw new EditorLensError(
        'subtree-missing',
        'Focused subtree container is missing.'
      );
    }

    if (PathApi.isPath(target) && target.length > 0) {
      const lifted = session.liftViewPath(target, 'existing', viewRoot, snap);
      const cIdx = extractCanonicalTopIndex(lifted, mapping.basePath);

      if (options?.removing) {
        session.assertBlocksRemovable([cIdx], viewRoot, snap);
      } else {
        session.assertBlocksWritable([cIdx], viewRoot, snap);
      }
    }
  };

  const runForTargetOrSelection = <T>(
    options: { at?: unknown } | undefined,
    opts: Readonly<{
      allowGapDecompose?: boolean;
      mode?: 'existing' | 'insert';
      removing?: boolean;
    }>,
    invoke: (liftedOptions: Record<string, unknown> | undefined) => T
  ): T | undefined => {
    const snap = liveSnap();
    const mode = opts.mode ?? 'existing';

    const runDecomposed = (subRanges: readonly Range[]): T | undefined => {
      let result: T | undefined;

      for (const subRange of subRanges) {
        const next = invoke({ ...options, at: subRange });

        result =
          typeof result === 'boolean' && typeof next === 'boolean'
            ? result || next
            : next;
      }

      return result;
    };

    if (options?.at !== undefined) {
      if (RangeApi.isRange(options.at)) {
        const lifted = session.liftViewRange(options.at, viewRoot, snap);

        assertLocationWritable(options.at, snap, {
          allowGap: opts.allowGapDecompose,
          removing: opts.removing,
        });

        if (!lifted.contiguous && opts.allowGapDecompose) {
          return runDecomposed(lifted.visibleRanges);
        }

        return invoke({ ...options, at: lifted.range });
      }

      const liftedAt = liftExplicitAt(options.at, mode, snap);

      if (mode === 'existing') {
        if (SelectionApi.isNode(options.at)) {
          for (const p of options.at.paths) {
            assertLocationWritable(p, snap, {
              allowGap: opts.allowGapDecompose,
              removing: opts.removing,
            });
          }
        } else {
          const viewTarget =
            PathApi.isPath(options.at) || PointApi.isPoint(options.at)
              ? options.at
              : session.resolveVisibleNodePath(
                  options.at as NodeTarget,
                  viewRoot,
                  snap
                );

          assertLocationWritable(viewTarget, snap, {
            allowGap: opts.allowGapDecompose,
            removing: opts.removing,
          });
        }
      } else {
        assertBlocksWritableHere();
      }

      return invoke({ ...options, at: liftedAt });
    }

    // Implicit selection
    const activeRange = getActiveViewRange(snap);

    if (!activeRange) {
      const sel = mapLiveSelectionForView(snap);

      if (!sel) return undefined;
      if (SelectionApi.isNode(sel)) {
        for (const p of sel.paths) {
          assertLocationWritable(p, snap, {
            allowGap: opts.allowGapDecompose,
            removing: opts.removing,
          });
        }
        return invoke(options);
      }
      if (SelectionApi.isGrid(sel)) {
        assertLocationWritable(sel.anchorCellPath, snap, {
          allowGap: opts.allowGapDecompose,
          removing: opts.removing,
        });
        assertLocationWritable(sel.focusCellPath, snap, {
          allowGap: opts.allowGapDecompose,
          removing: opts.removing,
        });
        return invoke(options);
      }
      if (SelectionApi.isMultiRange(sel)) {
        for (const range of sel.ranges) {
          assertLocationWritable(range, snap, {
            allowGap: opts.allowGapDecompose,
            removing: opts.removing,
          });
        }
        return invoke(options);
      }

      return undefined;
    }

    assertLocationWritable(activeRange, snap, {
      allowGap: opts.allowGapDecompose,
      removing: opts.removing,
    });

    const lifted = session.liftViewRange(activeRange, viewRoot, snap);

    if (!lifted.contiguous && opts.allowGapDecompose) {
      return runDecomposed(lifted.visibleRanges);
    }

    return invoke(options);
  };

  // Guard collapsed directional deletes next to hidden blocks (without blocking
  // normal Backspace at canonical doc start or Delete at canonical doc end).
  const isBlockedBoundaryDelete = (
    direction: 'backward' | 'forward',
    snap: LensProjectionSnapshot,
    explicitPoint?: Point
  ): boolean => {
    let targetPoint: Point | null = explicitPoint ?? null;

    if (!targetPoint) {
      const activeRange = getActiveViewRange(snap);

      if (!activeRange || !RangeApi.isCollapsed(activeRange)) return false;
      targetPoint = activeRange.anchor;
    }

    const targetRoot = toInternalRoot(targetPoint.root) || viewRoot;
    const mapping = snap.rootMappings.get(targetRoot);

    if (!mapping || mapping.missingSubtree) return true;

    const v0 = targetPoint.path[0];

    if (v0 === undefined || v0 < 0 || v0 >= mapping.viewToCanonical.length) {
      return true;
    }

    const liftedPoint = session.liftViewPoint(targetPoint, targetRoot, snap);
    const canonicalRootChildren =
      targetRoot === MAIN_ROOT_KEY
        ? snap.baseDoc.children
        : (readNamedRootChildren(snap.baseDoc.roots, targetRoot) ?? []);

    if (direction === 'backward') {
      if (
        !isAtBlockStart(
          canonicalRootChildren,
          liftedPoint.path,
          liftedPoint.offset,
          mapping.basePath
        )
      ) {
        return false;
      }
      const curC = getDefined(mapping.viewToCanonical[v0]);

      if (v0 === 0) return curC > 0;
      const prevC = getDefined(mapping.viewToCanonical[v0 - 1]);

      return curC !== prevC + 1;
    }

    if (
      !isAtBlockEnd(
        canonicalRootChildren,
        liftedPoint.path,
        liftedPoint.offset,
        mapping.basePath
      )
    ) {
      return false;
    }
    const curC = getDefined(mapping.viewToCanonical[v0]);

    if (v0 === mapping.viewToCanonical.length - 1) {
      return curC < mapping.canonicalChildren.length - 1;
    }
    const nextC = getDefined(mapping.viewToCanonical[v0 + 1]);

    return nextC !== curC + 1;
  };

  const applyPrepareInsertToNewTailBlock = (
    beforeCount: number,
    root: string,
    explicitNewCanonicalIndex?: number
  ) => {
    const hasPrepare = session.internal.stages.some(
      (s) =>
        s.blocks?.prepareInsert !== undefined ||
        s.blocks?.canInsert !== undefined
    );

    if (!hasPrepare) return;

    const afterSnap = liveSnap();
    const mapping = afterSnap.rootMappings.get(root);

    if (!mapping || mapping.canonicalChildren.length <= beforeCount) return;

    let blockPath: Path | null = null;

    if (
      explicitNewCanonicalIndex !== undefined &&
      explicitNewCanonicalIndex >= 0 &&
      explicitNewCanonicalIndex < mapping.canonicalChildren.length
    ) {
      blockPath = [...mapping.basePath, explicitNewCanonicalIndex];
    } else {
      const liveSel = canonicalSelection();

      if (liveSel && SelectionApi.isText(liveSel)) {
        blockPath = liveSel.focus.path.slice(0, mapping.basePath.length + 1);
      }
    }
    if (!blockPath) return;

    const canonicalRoot =
      root === MAIN_ROOT_KEY
        ? afterSnap.baseDoc.children
        : (readNamedRootChildren(afterSnap.baseDoc.roots, root) ?? []);
    const node = DocumentIndex.fromValue(canonicalRoot).node(blockPath);

    if (!node || !ElementApi.isElement(node)) return;

    const [prepared] = session.prepareInsertedBlocks([node], root, afterSnap);

    if (!prepared) return;

    const propPatch: Record<string, unknown> = {};
    const unsetKeys: string[] = [];

    for (const [k, v] of Object.entries(prepared)) {
      if (k === 'children') continue;
      if ((node as Record<string, unknown>)[k] !== v) {
        propPatch[k] = v;
      }
    }
    for (const k of Object.keys(node)) {
      if (k === 'children' || k === 'id' || k === 'type') continue;
      if (!Object.hasOwn(prepared, k)) {
        unsetKeys.push(k);
      }
    }
    if (Object.keys(propPatch).length > 0) {
      rawTx.nodes.set(propPatch, { at: blockPath });
    }
    if (unsetKeys.length > 0) {
      rawTx.nodes.unset(unsetKeys, { at: blockPath });
    }
  };

  const OVERRIDDEN_KEYS = new Set<PropertyKey>([
    'blocks',
    'break',
    'changes',
    'children',
    'getField',
    'index',
    'marks',
    'nodes',
    'plugins',
    'points',
    'ranges',
    'records',
    'revision',
    'roots',
    'schema',
    'selection',
    'setField',
    'slice',
    'text',
    'value',
  ]);
  const wrapped: Record<PropertyKey, unknown> = Object.create(
    Object.getPrototypeOf(viewTx)
  );

  for (const key of Reflect.ownKeys(viewTx)) {
    if (OVERRIDDEN_KEYS.has(key)) continue;
    const desc = Object.getOwnPropertyDescriptor(viewTx, key);

    if (desc) Object.defineProperty(wrapped, key, desc);
  }

  // Wrap read-only transaction sub-surfaces against `baseTx` so draft reads stay
  // strictly projected without re-entering `withRootRead` (preventing double projection).
  if (Object.hasOwn(baseTx, 'points')) {
    wrapped.points = wrapReadGroup(
      'points',
      baseTx.points as unknown as Record<PropertyKey, unknown>
    );
  }
  if (Object.hasOwn(baseTx, 'ranges')) {
    wrapped.ranges = wrapReadGroup(
      'ranges',
      baseTx.ranges as unknown as Record<PropertyKey, unknown>
    );
  }
  if (Object.hasOwn(baseTx, 'schema')) {
    const baseSchema = baseTx.schema as unknown as Record<PropertyKey, unknown>;
    const wrappedSchema: Record<PropertyKey, unknown> = {};

    for (const key of Reflect.ownKeys(baseSchema)) {
      const value = baseSchema[key];

      if (
        typeof key === 'string' &&
        VIEW_SCHEMA_READ_METHODS.has(key) &&
        typeof value === 'function'
      ) {
        wrappedSchema[key] = (...args: unknown[]) =>
          runInLiveLensReadFrame(() =>
            Reflect.apply(
              value as (...innerArgs: unknown[]) => unknown,
              baseSchema,
              args
            )
          );
      } else {
        wrappedSchema[key] = value;
      }
    }

    const frozenSchema = Object.freeze(wrappedSchema);

    copyCompiledEditorSchemaApi(
      baseTx.schema,
      frozenSchema as unknown as typeof baseTx.schema
    );
    wrapped.schema = frozenSchema;
  }
  if (Object.hasOwn(baseTx, 'index')) {
    const baseIndex = (
      baseTx as unknown as { index: (...a: unknown[]) => unknown }
    ).index;

    wrapped.index = (...args: unknown[]) =>
      runInLiveLensReadFrame(() => baseIndex(...args));
  }
  wrapped.revision = () =>
    readStoredDocumentRevision(owner, liveSnap().document);

  // Override read surfaces on `tx` to always reflect live draft projection
  wrapped.children = () => {
    const snap = liveSnap();
    const mapping = snap.rootMappings.get(viewRoot);

    return (mapping?.projectedChildren ?? Object.freeze([])) as ReadValue<V>;
  };

  const valueRead = () =>
    liveSnap().document as unknown as EditorDocumentValue<ReadValue<V>>;

  wrapped.value = Object.hasOwn(viewTx.value, 'replace')
    ? Object.assign(valueRead, {
        replace: (input: SnapshotInput<V>) => {
          assertBlocksWritableHere();
          const snap = liveSnap();
          const mapping = snap.rootMappings.get(viewRoot);

          if (!mapping || mapping.missingSubtree) {
            throw new EditorLensError(
              'subtree-missing',
              'Focused subtree container is missing.'
            );
          }
          if (mapping.hiddenIndices.length > 0) {
            throw new EditorLensError(
              'non-interference',
              'Cannot replace the entire root of a lens with hidden blocks.'
            );
          }
          if (mapping.viewToCanonical.length > 0) {
            session.assertBlocksRemovable(
              mapping.viewToCanonical,
              viewRoot,
              snap
            );
          }
          const rawChildren = Array.isArray(input)
            ? (input as readonly Descendant[])
            : typeof input === 'object' &&
                input !== null &&
                'children' in input &&
                Array.isArray((input as { children?: unknown }).children)
              ? (input as { children: readonly Descendant[] }).children
              : [];
          const prepared = session.prepareInsertedBlocks(
            rawChildren,
            viewRoot,
            snap
          );

          if (mapping.basePath.length > 0) {
            rawTx.nodes.replaceChildren(prepared, {
              at: mapping.basePath,
            });
            return;
          }
          const preparedInput = Array.isArray(input)
            ? (prepared as unknown as SnapshotInput<V>)
            : ({
                ...(input as Record<string, unknown>),
                children: prepared,
              } as unknown as SnapshotInput<V>);

          viewTx.value.replace(preparedInput);
        },
      })
    : valueRead;

  // `tx.plugins.reconfigure` blocked on lens views
  if (Object.hasOwn(viewTx, 'plugins')) {
    wrapped.plugins = Object.freeze({
      has: viewTx.plugins.has,
      reconfigure: () => {
        throw new EditorLensError(
          'write-denied',
          'Cannot reconfigure plugins through a lens view.'
        );
      },
    });
  }

  // `tx.setField` & `tx.getField`
  wrapped.getField = (field: Parameters<typeof viewTx.getField>[0]) => {
    if (session.getStateFieldsPolicy() === 'deny') {
      return readStateFieldFromDocumentValue(
        owner,
        field,
        EMPTY_LENS_FIELD_DOC
      );
    }

    return viewTx.getField(field);
  };
  wrapped.setField = (
    field: Parameters<typeof viewTx.setField>[0],
    value: Parameters<typeof viewTx.setField>[1]
  ) => {
    if (session.getStateFieldsPolicy() !== 'passthrough') {
      throw new EditorLensError(
        'write-denied',
        'Lens forbids mutating editor stateFields.'
      );
    }

    viewTx.setField(field, value);
  };

  // `tx.changes.apply` lifts projected changes instead of passing raw canonical steps
  wrapped.changes = Object.freeze({
    apply: (rawChange: DocumentChange) => {
      const snap = liveSnap();
      const draftScope = getDraftScope();
      const lifted = liftProjectedDocumentChange(
        owner,
        session,
        snap.baseDoc,
        snap.baseSessionRecords,
        rawChange,
        draftScope
      );

      if (!lifted.empty) {
        baseTx.changes.apply(lifted);
      }
    },
  });

  // `tx.roots`
  wrapped.roots = Object.assign(
    () => {
      const snap = liveSnap();

      return viewTx
        .roots()
        .filter((entry) => session.isRootAllowedInSnapshot(entry.root, snap));
    },
    {
      create: (root: string, children?: readonly Descendant[]) => {
        const snap = liveSnap();

        if (!session.canCreateRoot(root, snap)) {
          throw new EditorLensError(
            'create-denied',
            `Lens forbids creating root "${root}".`
          );
        }
        assertBlocksWritableHere();
        const prepared =
          children !== undefined
            ? session.prepareInsertedBlocks(children, root, snap)
            : undefined;

        return rawTx.roots.create(root, prepared);
      },
      delete: (root: string) => {
        const snap = liveSnap();

        if (!session.canDeleteRoot(root, snap)) {
          throw new EditorLensError(
            'delete-denied',
            `Lens forbids deleting root "${root}".`
          );
        }

        if (!session.isRootAllowedInSnapshot(root, snap)) {
          throw new EditorLensError(
            'hidden-target',
            `Root "${root}" is hidden by this lens.`
          );
        }
        const mapping = snap.rootMappings.get(root);

        if (
          mapping &&
          (mapping.hiddenIndices.length > 0 ||
            mapping.prunedCanonicalIndices.size > 0 ||
            mapping.basePath.length > 0)
        ) {
          throw new EditorLensError(
            'non-interference',
            `Cannot delete root "${root}" while it contains hidden blocks.`
          );
        }
        if (mapping && mapping.viewToCanonical.length > 0) {
          session.assertBlocksRemovable(mapping.viewToCanonical, root, snap);
        }

        return rawTx.roots.delete(root);
      },
      fork: (
        root: string,
        options?: Readonly<{ at?: unknown; slot?: string }>
      ) => {
        const snap = liveSnap();

        if (!session.canCreateRoot(root, snap)) {
          throw new EditorLensError(
            'create-denied',
            `Lens forbids forking root "${root}".`
          );
        }
        let liftedOptions: Record<string, unknown> | undefined = options
          ? { ...options }
          : undefined;
        let canonicalTargetPath: Path | undefined;

        if (options?.at !== undefined) {
          const liftedAt = liftExplicitAt(options.at, 'existing', snap);

          liftedOptions = { ...options, at: liftedAt };
          canonicalTargetPath = PathApi.isPath(liftedAt)
            ? liftedAt
            : PointApi.isPoint(liftedAt)
              ? liftedAt.path
              : RangeApi.isRange(liftedAt)
                ? liftedAt.anchor.path
                : undefined;
        } else {
          const activeSelection = mapLiveSelectionForView(snap);

          if (!activeSelection) {
            throw new EditorLensError(
              'hidden-target',
              'Cannot fork a root without a visible selection target in this lens.'
            );
          }
          if (SelectionApi.isText(activeSelection)) {
            const lifted = session.liftViewRange(
              {
                anchor: activeSelection.anchor,
                focus: activeSelection.focus,
              },
              viewRoot,
              snap
            );

            canonicalTargetPath = lifted.range.anchor.path;
          } else if (SelectionApi.isNode(activeSelection)) {
            canonicalTargetPath = session.liftViewPath(
              activeSelection.anchorPath,
              'existing',
              viewRoot,
              snap
            );
          } else if (SelectionApi.isGrid(activeSelection)) {
            canonicalTargetPath = session.liftViewPath(
              activeSelection.anchorCellPath,
              'existing',
              viewRoot,
              snap
            );
          } else if (SelectionApi.isMultiRange(activeSelection)) {
            const primary =
              activeSelection.ranges[activeSelection.primaryIndex];
            const lifted = session.liftViewRange(primary, viewRoot, snap);

            canonicalTargetPath = lifted.range.anchor.path;
          }
        }

        if (canonicalTargetPath && options?.slot) {
          const canonicalRootChildren =
            viewRoot === MAIN_ROOT_KEY
              ? snap.baseDoc.children
              : (readNamedRootChildren(snap.baseDoc.roots, viewRoot) ?? []);
          const targetNode = DocumentIndex.fromValue(
            canonicalRootChildren
          ).node(canonicalTargetPath);

          if (targetNode && ElementApi.isElement(targetNode)) {
            const owned = getEditorSchema(owner)
              .getElementOwnedRoots(targetNode)
              .find((item) => item.slot === options.slot);

            if (owned && !session.isRootAllowedInSnapshot(owned.root, snap)) {
              throw new EditorLensError(
                'hidden-target',
                `Source content root "${owned.root}" is hidden by this lens.`
              );
            }
          }
        }

        return (viewTx.roots.fork as (...args: unknown[]) => unknown)(
          root,
          liftedOptions
        );
      },
      replace: (root: string, children: readonly Descendant[]) => {
        const snap = liveSnap();

        if (!session.isRootAllowedInSnapshot(root, snap)) {
          throw new EditorLensError(
            'hidden-target',
            `Root "${root}" is hidden by this lens.`
          );
        }
        assertBlocksWritableHere();
        const mapping = snap.rootMappings.get(root);

        if (
          mapping &&
          (mapping.hiddenIndices.length > 0 || mapping.basePath.length > 0)
        ) {
          throw new EditorLensError(
            'non-interference',
            `Cannot replace filtered or subtree root "${root}" whole.`
          );
        }
        if (mapping && mapping.viewToCanonical.length > 0) {
          session.assertBlocksRemovable(mapping.viewToCanonical, root, snap);
        }
        const prepared = session.prepareInsertedBlocks(children, root, snap);

        return rawTx.roots.replace(root, prepared);
      },
    }
  );

  // `tx.records` (live draft reads + lifted `put` / `patch` / `drop`)
  wrapped.records = Object.freeze({
    count: (set: string) => liveSnap().recordsApi.count(set),
    drop: (set: string, id: string) => {
      session.liftRecordDrop(set, id, baseTx, liveSnap(), getDraftScope());
    },
    entries: (set: string) => liveSnap().recordsApi.entries(set),
    get: (set: string, id: string) => liveSnap().recordsApi.get(set, id),
    has: (set: string, id: string) => liveSnap().recordsApi.has(set, id),
    ids: (set: string) => liveSnap().recordsApi.ids(set),
    ordered: (set: string) => liveSnap().recordsApi.ordered(set),
    referencing: (
      targetSet: Parameters<EditorStateRecordsApi['referencing']>[0],
      targetId: string,
      options?: Parameters<EditorStateRecordsApi['referencing']>[2]
    ) => liveSnap().recordsApi.referencing(targetSet, targetId, options),
    violations: (filter?: Parameters<EditorStateRecordsApi['violations']>[0]) =>
      liveSnap().recordsApi.violations(filter),
    patch: (set: string, id: string, delta: V4PropDelta) => {
      session.liftRecordPatch(set, id, delta, baseTx, liveSnap());
    },
    put: (
      set: string,
      id: string,
      record: Readonly<Record<string, unknown>>
    ) => {
      session.liftRecordPut(
        set,
        id,
        record,
        baseTx,
        liveSnap(),
        getDraftScope()
      );
    },
  });

  // `tx.blocks`
  wrapped.blocks = Object.freeze({
    duplicate: (options?: { at?: unknown }) => {
      assertBlocksWritableHere();
      const snap = liveSnap();
      const mapping = snap.rootMappings.get(viewRoot);
      const beforeCount = mapping?.canonicalChildren.length ?? 0;
      let explicitNewIdx: number | undefined;

      runForTargetOrSelection(options, { mode: 'existing' }, (lifted) => {
        if (mapping && lifted?.at !== undefined) {
          const atVal = lifted.at;
          const p = PathApi.isPath(atVal)
            ? atVal
            : PointApi.isPoint(atVal)
              ? atVal.path
              : RangeApi.isRange(atVal)
                ? atVal.focus.path
                : undefined;

          if (p && p.length > mapping.basePath.length) {
            const cIdx = getDefined(p[mapping.basePath.length]);
            const sourceBlock = mapping.canonicalChildren[cIdx];

            if (sourceBlock) {
              const ownedRoots = new Set<string>();

              collectOwnedRootsInChildren([sourceBlock], owner, ownedRoots);
              for (const ownedRoot of ownedRoots) {
                const ownedMapping = snap.rootMappings.get(ownedRoot);

                if (
                  snap.hiddenOwnedRoots.has(ownedRoot) ||
                  !ownedMapping ||
                  ownedMapping.hiddenIndices.length > 0 ||
                  ownedMapping.basePath.length > 0
                ) {
                  throw new EditorLensError(
                    'non-interference',
                    `Cannot duplicate a block whose owned content root "${ownedRoot}" contains hidden blocks.`
                  );
                }
              }
            }
            explicitNewIdx = cIdx + 1;
          }
        }
        rawTx.blocks.duplicate(lifted);
      });
      applyPrepareInsertToNewTailBlock(beforeCount, viewRoot, explicitNewIdx);
    },
    insert: (
      nodes: Element | readonly Element[],
      options?: Readonly<{
        after?: NodeTarget;
        at?: Path;
        before?: NodeTarget;
        replaceEmpty?: boolean;
      }>
    ) => {
      assertBlocksWritableHere();
      const snap = liveSnap();
      const prepared = session.prepareInsertedBlocks(
        asNodeArray(nodes),
        viewRoot,
        snap
      );
      const mapping = snap.rootMappings.get(viewRoot);

      if (!mapping || mapping.missingSubtree) {
        throw new EditorLensError(
          'subtree-missing',
          'Focused subtree container is missing.'
        );
      }

      if (options?.at !== undefined) {
        const liftedAt = session.liftViewPath(
          options.at,
          'insert',
          viewRoot,
          snap
        );

        return rawTx.blocks.insert(prepared, {
          ...options,
          at: liftedAt,
        });
      }
      if (options?.after !== undefined) {
        const viewPath = session.resolveVisibleNodePath(
          options.after,
          viewRoot,
          snap
        );
        const canonicalPath = session.liftViewPath(
          viewPath,
          'existing',
          viewRoot,
          snap
        );

        return rawTx.blocks.insert(prepared, {
          ...options,
          after: canonicalPath,
        });
      }
      if (options?.before !== undefined) {
        const viewPath = session.resolveVisibleNodePath(
          options.before,
          viewRoot,
          snap
        );

        // When inserting before a top-level visible block that follows a hidden
        // gap, lift with 'insert' mode so gap-anchoring places the block outside
        // any preceding redacted section rather than inside it.
        if (viewPath.length === 1) {
          const liftedAt = session.liftViewPath(
            viewPath,
            'insert',
            viewRoot,
            snap
          );
          const { before: _ignoredBefore, ...rest } = options;

          return rawTx.blocks.insert(prepared, {
            ...rest,
            at: liftedAt,
          });
        }

        const canonicalPath = session.liftViewPath(
          viewPath,
          'existing',
          viewRoot,
          snap
        );

        return rawTx.blocks.insert(prepared, {
          ...options,
          before: canonicalPath,
        });
      }

      const activeRange = getActiveViewRange(snap);

      if (!activeRange) {
        // Empty selection -> append at end of visible view
        const liftedAt = session.liftViewPath(
          [mapping.viewToCanonical.length],
          'insert',
          viewRoot,
          snap
        );

        return rawTx.blocks.insert(prepared, {
          at: liftedAt,
        });
      }

      const vEnd = getDefined(RangeApi.edges(activeRange)[1].path[0]);
      const cEnd = getDefined(mapping.viewToCanonical[vEnd]);

      return rawTx.blocks.insert(prepared, {
        ...(options?.replaceEmpty ? { replaceEmpty: true } : {}),
        after: [...mapping.basePath, cEnd],
      });
    },
    reset: (options?: { at?: unknown; unset?: readonly string[] }) =>
      runForTargetOrSelection(
        options,
        { allowGapDecompose: true, mode: 'existing' },
        (lifted) => Boolean(rawTx.blocks.reset(lifted))
      ) ?? false,
    set: (props: unknown, options?: { at?: unknown }) =>
      runForTargetOrSelection(
        options,
        { allowGapDecompose: true, mode: 'existing' },
        (lifted) => Boolean(rawTx.blocks.set(props, lifted))
      ) ?? false,
    toggle: (
      props: unknown,
      options?: { at?: unknown; voids?: boolean; wrap?: boolean }
    ) => {
      const snap = liveSnap();
      const rangeTarget =
        options?.at !== undefined
          ? RangeApi.isRange(options.at)
            ? options.at
            : null
          : getActiveViewRange(snap);

      if (rangeTarget) {
        const lifted = session.liftViewRange(rangeTarget, viewRoot, snap);

        if (!lifted.contiguous) {
          assertLocationWritable(rangeTarget, snap, { allowGap: true });

          const voids = options?.voids;
          const wrap = options?.wrap;
          const propsRecord = props as Readonly<Record<string, unknown>>;
          const propsMatch = (node: unknown) =>
            ElementApi.isElement(node) &&
            ElementApi.matches(node, props as Partial<Element>);
          const schema = getEditorSchema(owner);
          const segments = lifted.visibleRanges.map((subRange) => {
            const root = toInternalRoot(subRange.anchor.root) || viewRoot;
            const blocks = baseTx.nodes.blocks({ at: subRange, voids });
            const active = wrap
              ? baseTx.nodes.some({
                  at: subRange,
                  match: propsMatch,
                  voids,
                })
              : blocks.some(([node]) => propsMatch(node));

            return { active, blocks, range: subRange, root };
          });
          const isActive = segments.some((segment) => segment.active);
          const canPlaceBlockCandidate = (
            node: Element,
            path: Path,
            root: RootKey,
            patchProps: Readonly<Record<string, unknown>>,
            unsetKeys: readonly string[]
          ): boolean => {
            const candidate: Record<string, unknown> = { ...node };

            for (const key of unsetKeys) {
              if (key !== 'children' && key !== 'text') delete candidate[key];
            }
            for (const [key, value] of Object.entries(patchProps)) {
              if (key === 'children' || key === 'text') continue;
              if (value == null) delete candidate[key];
              else candidate[key] = value;
            }
            const parent =
              path.length > 1
                ? baseTx.nodes.parent(
                    root === MAIN_ROOT_KEY ? path : { offset: 0, path, root }
                  )?.[0]
                : null;

            return schema.canContainAt(
              ElementApi.isElement(parent) ? parent : null,
              candidate as Element,
              path.at(-1) ?? 0,
              root
            );
          };

          if (!wrap) {
            const propKeys = Object.keys(propsRecord);

            if (isActive) {
              const allResettable = segments.every(({ blocks, root }) =>
                blocks.every(([node, path]) => {
                  const element: Element = {
                    ...Object.fromEntries(
                      Object.entries(node).filter(
                        ([key]) => !propKeys.includes(key)
                      )
                    ),
                    children: node.children,
                    type: node.type,
                  };
                  const resetProps = schema.elementPropertiesForResetAt(
                    element,
                    path,
                    root
                  );

                  return (
                    resetProps !== null &&
                    canPlaceBlockCandidate(
                      node,
                      path,
                      root,
                      resetProps,
                      propKeys.filter(
                        (key) =>
                          key !== 'type' && !Object.hasOwn(resetProps, key)
                      )
                    )
                  );
                })
              );

              if (!allResettable) return false;
            } else {
              const allSettable = segments.every(({ blocks, root }) =>
                blocks.every(([node, path]) =>
                  canPlaceBlockCandidate(node, path, root, propsRecord, [])
                )
              );

              if (!allSettable) return false;
            }

            const before = getActiveDocumentChangeBuilder(owner).changeRevision;
            let applied = false;

            if (isActive) {
              for (const { range } of segments) {
                applied =
                  Boolean(
                    rawTx.blocks.reset({
                      ...options,
                      at: range,
                      unset: propKeys,
                    })
                  ) || applied;
              }
            } else {
              for (const { range } of segments) {
                applied =
                  Boolean(
                    rawTx.blocks.toggle(props, { ...options, at: range })
                  ) || applied;
              }
            }

            return (
              applied &&
              getActiveDocumentChangeBuilder(owner).changeRevision !== before
            );
          }

          if (!isActive) {
            const allWrappable = segments.every(({ blocks, root }) => {
              const runs: Array<[Element[], Path]> = [];

              for (const [node, path] of blocks.toSorted(([, a], [, b]) =>
                PathApi.compare(a, b)
              )) {
                const prev = runs.at(-1);
                const prevLastPath = prev
                  ? [
                      ...prev[1].slice(0, -1),
                      (prev[1].at(-1) ?? 0) + prev[0].length - 1,
                    ]
                  : null;

                if (
                  prev &&
                  prevLastPath &&
                  PathApi.equals(PathApi.next(prevLastPath), path)
                ) {
                  prev[0].push(node);
                } else {
                  runs.push([[node], path]);
                }
              }

              return runs.every(([children, firstPath]) => {
                const parent =
                  firstPath.length > 1
                    ? baseTx.nodes.parent(
                        root === MAIN_ROOT_KEY
                          ? firstPath
                          : { offset: 0, path: firstPath, root }
                      )?.[0]
                    : null;

                return schema.canWrapChildren(
                  ElementApi.isElement(parent) ? parent : null,
                  {
                    ...(props as Partial<Element>),
                    children,
                  } as Element,
                  firstPath.at(-1) ?? 0,
                  root
                );
              });
            });

            if (!allWrappable) return false;
          }

          const before = getActiveDocumentChangeBuilder(owner).changeRevision;

          for (const segment of segments.toReversed()) {
            if (isActive && !segment.active) continue;
            rawTx.blocks.toggle(props, { ...options, at: segment.range });
          }

          return (
            getActiveDocumentChangeBuilder(owner).changeRevision !== before
          );
        }
      }

      return (
        runForTargetOrSelection(
          options,
          { allowGapDecompose: true, mode: 'existing' },
          (lifted) => Boolean(rawTx.blocks.toggle(props, lifted))
        ) ?? false
      );
    },
  });

  const readProjectedNodeAt = (
    target: unknown,
    snap: LensProjectionSnapshot
  ): readonly [Descendant, Path] | undefined => {
    const mapping = snap.rootMappings.get(viewRoot);
    const projectedChildren = mapping?.projectedChildren ?? Object.freeze([]);
    let viewPath: Path | null = null;

    if (PathApi.isPath(target)) {
      viewPath = target;
    } else if (PointApi.isPoint(target)) {
      viewPath = target.path;
    } else if (typeof target === 'string') {
      const idx = snapshotIndexOf(owner, projectedChildren, 'stored');

      viewPath = idx.pathOf(target as NodeKey);
    }
    if (!viewPath) return undefined;
    const node = DocumentIndex.fromValue(projectedChildren).find(viewPath);

    return node
      ? ([node as unknown as Descendant, [...viewPath]] as const)
      : undefined;
  };

  // `tx.nodes`
  wrapped.nodes = wrapReadGroup(
    'nodes',
    baseTx.nodes as unknown as Record<PropertyKey, unknown>,
    {
      byId: (id: string) => {
        const snap = liveSnap();

        for (const [root, mapping] of snap.rootMappings) {
          if (!session.isRootAllowedInSnapshot(root, snap)) continue;
          const idx = snapshotIndexOf(
            owner,
            mapping.projectedChildren,
            'stored'
          );
          const walk = (
            children: readonly Descendant[],
            prefix: Path
          ): {
            key: unknown;
            node: Element;
            path: Path;
            root: string | undefined;
          } | null => {
            for (let i = 0; i < children.length; i += 1) {
              const child = children[i];

              if (!child || !ElementApi.isElement(child)) continue;
              const path = [...prefix, i];

              if ((child as { id?: unknown }).id === id) {
                return {
                  key: idx.keyAt(path),
                  node: child,
                  path,
                  root: toPublicRoot(root),
                };
              }
              const nested = walk(child.children, path);

              if (nested) return nested;
            }

            return null;
          };
          const found = walk(mapping.projectedChildren, []);

          if (found) return found;
        }

        return null;
      },
      get: (target: unknown) => {
        const snap = liveSnap();

        return readProjectedNodeAt(target, snap);
      },
      has: (target: unknown) => {
        const snap = liveSnap();

        return readProjectedNodeAt(target, snap) !== undefined;
      },
      revision: (id: string) => {
        const snap = liveSnap();

        return readStoredElementRevision(owner, id, viewRoot, snap.document);
      },
      insert: (
        nodes: Descendant | readonly Descendant[],
        options?: { at?: unknown }
      ) => {
        assertBlocksWritableHere();
        const snap = liveSnap();
        const prepared = session.prepareInsertedBlocks(
          asNodeArray(nodes),
          viewRoot,
          snap
        );

        if (options?.at !== undefined) {
          if (RangeApi.isRange(options.at)) {
            assertLocationWritable(options.at, snap);
          } else if (PointApi.isPoint(options.at)) {
            assertLocationWritable(options.at, snap);
          } else if (PathApi.isPath(options.at) && options.at.length > 1) {
            assertLocationWritable(options.at.slice(0, 1), snap);
          }
          const liftedAt = liftExplicitAt(options.at, 'insert', snap);

          rawTx.nodes.insert(prepared, {
            ...options,
            at: liftedAt,
          });
          return;
        }
        runForTargetOrSelection(options, { mode: 'existing' }, (lifted) => {
          rawTx.nodes.insert(prepared, lifted);
        });
      },
      lift: (options?: { at?: unknown }) => {
        const snap = liveSnap();
        const mapping = snap.rootMappings.get(viewRoot);

        if (mapping && mapping.basePath.length > 0) {
          const target = options?.at ?? getActiveViewRange(snap)?.anchor.path;
          const targetPath = PathApi.isPath(target)
            ? target
            : PointApi.isPoint(target)
              ? target.path
              : RangeApi.isRange(target)
                ? target.anchor.path
                : undefined;

          if (!targetPath || targetPath.length <= 1) {
            throw new EditorLensError(
              'write-denied',
              'Cannot lift a block outside the focused subtree container.'
            );
          }
        }
        runForTargetOrSelection(options, { mode: 'existing' }, (lifted) => {
          rawTx.nodes.lift(lifted);
        });
      },
      merge: (options?: { at?: unknown }) => {
        const snap = liveSnap();
        const mapping = snap.rootMappings.get(viewRoot);

        if (mapping) {
          let viewMergePath: Path | undefined;

          if (options?.at !== undefined) {
            const rawAt = options.at;

            viewMergePath = PathApi.isPath(rawAt)
              ? rawAt
              : PointApi.isPoint(rawAt)
                ? rawAt.path
                : RangeApi.isRange(rawAt)
                  ? rawAt.anchor.path
                  : SelectionApi.isNode(rawAt)
                    ? rawAt.anchorPath
                    : session.resolveVisibleNodePath(
                        rawAt as NodeTarget,
                        viewRoot,
                        snap
                      );
          } else {
            const activeRange = getActiveViewRange(snap);

            viewMergePath = activeRange?.anchor.path;
          }

          if (viewMergePath && viewMergePath.length >= 1) {
            const v = getDefined(viewMergePath[0]);

            if (viewMergePath.length === 1) {
              if (v <= 0 || v >= mapping.viewToCanonical.length) {
                throw new EditorLensError(
                  'gap-spanning-write',
                  'Cannot merge at the boundary of a lens view.'
                );
              }
              const prevC = getDefined(mapping.viewToCanonical[v - 1]);
              const curC = getDefined(mapping.viewToCanonical[v]);

              if (curC !== prevC + 1) {
                throw new EditorLensError(
                  'gap-spanning-write',
                  'Cannot merge blocks across a hidden block gap.'
                );
              }
              session.assertBlocksWritable([prevC, curC], viewRoot, snap);
            } else if (
              v >= 0 &&
              v < mapping.viewToCanonical.length &&
              viewMergePath.slice(1).every((idx) => idx === 0)
            ) {
              if (v === 0) {
                if (getDefined(mapping.viewToCanonical[0]) > 0) {
                  throw new EditorLensError(
                    'gap-spanning-write',
                    'Cannot merge across a hidden block boundary.'
                  );
                }
              } else {
                const prevC = getDefined(mapping.viewToCanonical[v - 1]);
                const curC = getDefined(mapping.viewToCanonical[v]);

                if (curC !== prevC + 1) {
                  throw new EditorLensError(
                    'gap-spanning-write',
                    'Cannot merge blocks across a hidden block gap.'
                  );
                }
                session.assertBlocksWritable([prevC, curC], viewRoot, snap);
              }
            }
          }
        }
        runForTargetOrSelection(options, { mode: 'existing' }, (lifted) => {
          rawTx.nodes.merge(lifted);
        });
      },
      move: (options?: { at?: unknown; to: Path }) => {
        assertBlocksWritableHere();
        if (!options) return;
        const snap = liveSnap();
        const mapping = snap.rootMappings.get(viewRoot);

        if (!mapping || mapping.missingSubtree) {
          throw new EditorLensError(
            'subtree-missing',
            'Focused subtree container is missing.'
          );
        }

        let liftedAt: unknown;

        if (options.at !== undefined) {
          liftedAt = liftExplicitAt(options.at, 'existing', snap);
          const viewAt = PathApi.isPath(options.at)
            ? options.at
            : PointApi.isPoint(options.at)
              ? options.at.path
              : RangeApi.isRange(options.at)
                ? options.at
                : session.resolveVisibleNodePath(
                    options.at as NodeTarget,
                    viewRoot,
                    snap
                  );

          assertLocationWritable(viewAt, snap);
        } else {
          const activeRange = getActiveViewRange(snap);

          if (!activeRange) {
            throw new EditorLensError(
              'hidden-target',
              'Cannot move when selection is outside the visible blocks of this lens.'
            );
          }
          assertLocationWritable(activeRange, snap);
          liftedAt = session.liftViewRange(activeRange, viewRoot, snap).range;
        }

        if (options.to.length > 1) {
          assertLocationWritable(options.to.slice(0, 1), snap);
        }

        // Compute post-removal canonical destination index accurately when moving top-level visible blocks.
        let liftedTo: Path;

        if (
          options.to.length === 1 &&
          PathApi.isPath(liftedAt) &&
          liftedAt.length === mapping.basePath.length + 1
        ) {
          const toView = getDefined(options.to[0]);
          const len = mapping.viewToCanonical.length;

          if (toView < 0 || toView >= len) {
            throw new RangeError(
              `Move target index ${toView} is out of bounds for view length ${len}.`
            );
          }
          const targetCanonical = getDefined(mapping.viewToCanonical[toView]);

          liftedTo = [...mapping.basePath, targetCanonical];
        } else {
          liftedTo = session.liftViewPath(options.to, 'insert', viewRoot, snap);
        }

        rawTx.nodes.move({
          ...options,
          at: liftedAt,
          to: liftedTo,
        });
      },
      remove: (options?: { at?: unknown }) => {
        runForTargetOrSelection(
          options,
          { mode: 'existing', removing: true },
          (lifted) => {
            rawTx.nodes.remove(lifted);
          }
        );
        clampSelectionIfHidden();
      },
      replace: (
        nodes: Descendant | readonly Descendant[],
        options: { at: unknown }
      ) => {
        assertBlocksWritableHere();
        const snap = liveSnap();
        const prepared = session.prepareInsertedBlocks(
          asNodeArray(nodes),
          viewRoot,
          snap
        );

        return (
          runForTargetOrSelection(
            options,
            { mode: 'existing', removing: true },
            (lifted) => Boolean(rawTx.nodes.replace(prepared, lifted))
          ) ?? false
        );
      },
      replaceChildren: (
        arg: readonly unknown[],
        options?: {
          at?: Path;
          count?: number;
          index?: number;
          newSelection?: unknown;
          root?: unknown;
        }
      ) => {
        assertBlocksWritableHere();
        const isBatch = !options || !('at' in options);

        if (
          !isBatch &&
          (options.at === undefined || !PathApi.isPath(options.at))
        ) {
          return;
        }

        const snap = liveSnap();
        const targetRoot =
          options?.root !== undefined
            ? toInternalRoot(options.root as RootKey)
            : viewRoot;

        if (
          options?.root !== undefined &&
          !session.isRootAllowedInSnapshot(targetRoot, snap)
        ) {
          throw new EditorLensError(
            'hidden-target',
            `Root "${targetRoot}" is hidden by this lens.`
          );
        }

        const mapping = snap.rootMappings.get(targetRoot);

        if (!mapping || mapping.missingSubtree) {
          throw new EditorLensError(
            'subtree-missing',
            mapping?.hoistAnchorId
              ? `Focused hoist target "${mapping.hoistAnchorId}" is missing.`
              : `Root "${targetRoot}" is unavailable in this lens.`
          );
        }

        const rawSplices = isBatch
          ? (arg as ReadonlyArray<{
              at: Path;
              children: readonly Descendant[];
              count?: number;
              index?: number;
            }>)
          : [
              {
                at: options.at as Path,
                children: arg as readonly Descendant[],
                ...(options.count !== undefined
                  ? { count: options.count }
                  : {}),
                ...(options.index !== undefined
                  ? { index: options.index }
                  : {}),
              },
            ];

        const liftedSplices: Array<{
          at: Path;
          children: readonly Descendant[];
          count?: number;
          index?: number;
        }> = [];

        for (const splice of rawSplices) {
          const children =
            splice.at.length === 0
              ? session.prepareInsertedBlocks(splice.children, targetRoot, snap)
              : splice.children;
          const liftedAt = session.liftViewPath(
            splice.at,
            splice.at.length === 0 ? 'insert' : 'existing',
            targetRoot,
            snap
          );

          if (splice.at.length > 0) {
            const cIdx = extractCanonicalTopIndex(liftedAt, mapping.basePath);

            session.assertBlocksWritable([cIdx], targetRoot, snap);
            liftedSplices.push({
              ...splice,
              at: liftedAt,
              children,
            });
            continue;
          }

          session.assertEnclosingContainersWritable(targetRoot, snap);

          if (splice.index === undefined) {
            if (mapping.hiddenIndices.length > 0) {
              throw new EditorLensError(
                'non-interference',
                'Cannot replace the entire root of a lens with hidden blocks.'
              );
            }
            if (mapping.viewToCanonical.length > 0) {
              session.assertBlocksRemovable(
                mapping.viewToCanonical,
                targetRoot,
                snap
              );
              session.assertBlocksWritable(
                mapping.viewToCanonical,
                targetRoot,
                snap
              );
            }
            liftedSplices.push({
              ...splice,
              at: liftedAt,
              children,
            });
            continue;
          }

          const visibleCount = mapping.viewToCanonical.length;
          const startView = Math.max(0, Math.min(splice.index, visibleCount));
          const removeCount =
            splice.count === undefined
              ? Math.max(0, visibleCount - startView)
              : Math.max(0, Math.min(splice.count, visibleCount - startView));
          const removedCanonical: number[] = [];

          for (let v = startView; v < startView + removeCount; v += 1) {
            removedCanonical.push(getDefined(mapping.viewToCanonical[v]));
          }
          if (removedCanonical.length > 0) {
            session.assertBlocksRemovable(removedCanonical, targetRoot, snap);
            session.assertBlocksWritable(removedCanonical, targetRoot, snap);
          }

          if (removedCanonical.length === 0) {
            const insertPath = session.liftViewPath(
              [startView],
              'insert',
              targetRoot,
              snap
            );
            const insertCanonicalIndex = getDefined(
              insertPath[mapping.basePath.length]
            );

            liftedSplices.push({
              at: liftedAt,
              children,
              count: 0,
              index: insertCanonicalIndex,
            });
            continue;
          }

          let runStart = removedCanonical[0];
          let runLength = 1;
          let emittedInserted = false;

          for (let i = 1; i <= removedCanonical.length; i += 1) {
            if (
              i < removedCanonical.length &&
              removedCanonical[i] === runStart + runLength
            ) {
              runLength += 1;
              continue;
            }
            liftedSplices.push({
              at: liftedAt,
              children: emittedInserted ? [] : children,
              count: runLength,
              index: runStart,
            });
            emittedInserted = true;
            if (i < removedCanonical.length) {
              runStart = removedCanonical[i];
              runLength = 1;
            }
          }
        }

        const runAsBatch = isBatch || liftedSplices.length > 1;

        if (runAsBatch) {
          if (liftedSplices.length > 0) {
            rawTx.nodes.replaceChildren(
              liftedSplices,
              options?.root !== undefined ? { root: options.root } : undefined
            );
          }
        } else {
          const first = liftedSplices[0];
          const { newSelection: _ignored, ...restOptions } = options;

          rawTx.nodes.replaceChildren(first.children, {
            ...restOptions,
            at: first.at,
            ...(first.count !== undefined ? { count: first.count } : {}),
            ...(first.index !== undefined ? { index: first.index } : {}),
          });
        }

        if (options?.newSelection !== undefined) {
          if (options.newSelection === null) {
            baseTx.selection.set(null);
          } else {
            const postSnap = liveSnap();
            const rawSelRoot = SelectionApi.root(
              options.newSelection as NonNullable<Selection>
            );
            const selectionRoot =
              rawSelRoot !== undefined
                ? toInternalRoot(rawSelRoot)
                : targetRoot;

            if (!session.isRootAllowedInSnapshot(selectionRoot, postSnap)) {
              throw new EditorLensError(
                'hidden-target',
                `Root "${selectionRoot}" is hidden by this lens.`
              );
            }
            const mappedSelection = session.liftSelectionTarget(
              options.newSelection as Parameters<
                LensSession['liftSelectionTarget']
              >[0],
              selectionRoot,
              postSnap
            );

            if (!mappedSelection) {
              throw new EditorLensError(
                'hidden-target',
                'Selection targets a hidden node.'
              );
            }
            if (selectionRoot !== viewRoot) {
              withActiveScopeFrame(
                owner,
                {
                  activeChildrenRoot: selectionRoot,
                  activeUpdateRoot: selectionRoot,
                },
                () => {
                  baseTx.selection.set(mappedSelection);
                }
              );
            } else {
              baseTx.selection.set(mappedSelection);
            }
          }
        } else {
          clampSelectionIfHidden();
        }
      },
      set: (props: unknown, options?: { at?: unknown }) => {
        runForTargetOrSelection(
          options,
          { allowGapDecompose: true, mode: 'existing' },
          (lifted) => {
            rawTx.nodes.set(props, lifted);
          }
        );
      },
      split: (options?: { at?: unknown }) => {
        const snap = liveSnap();
        const mapping = snap.rootMappings.get(viewRoot);
        const beforeCount = mapping?.canonicalChildren.length ?? 0;
        let explicitNewIdx: number | undefined;

        runForTargetOrSelection(options, { mode: 'existing' }, (lifted) => {
          if (mapping && lifted?.at !== undefined) {
            const atVal = lifted.at;
            const p = PathApi.isPath(atVal)
              ? atVal
              : PointApi.isPoint(atVal)
                ? atVal.path
                : RangeApi.isRange(atVal)
                  ? atVal.focus.path
                  : undefined;

            if (p && p.length > mapping.basePath.length) {
              explicitNewIdx = getDefined(p[mapping.basePath.length]) + 1;
            }
          }
          rawTx.nodes.split(lifted);
        });
        applyPrepareInsertToNewTailBlock(beforeCount, viewRoot, explicitNewIdx);
      },
      unset: (props: unknown, options?: { at?: unknown }) => {
        runForTargetOrSelection(
          options,
          { allowGapDecompose: true, mode: 'existing' },
          (lifted) => {
            rawTx.nodes.unset(props, lifted);
          }
        );
      },
      unwrap: (options?: { at?: unknown }) => {
        const snap = liveSnap();
        const mapping = snap.rootMappings.get(viewRoot);

        if (
          mapping &&
          mapping.basePath.length > 0 &&
          PathApi.isPath(options?.at) &&
          options.at.length === 0
        ) {
          throw new EditorLensError(
            'write-denied',
            'Cannot unwrap the focused subtree container.'
          );
        }

        return (
          runForTargetOrSelection(options, { mode: 'existing' }, (lifted) =>
            Boolean(rawTx.nodes.unwrap(lifted))
          ) ?? false
        );
      },
      wrap: (element: Element, options?: { at?: unknown }) => {
        assertBlocksWritableHere();
        const snap = liveSnap();
        const [prepared] = session.prepareInsertedBlocks(
          [element],
          viewRoot,
          snap
        );

        return (
          runForTargetOrSelection(options, { mode: 'existing' }, (lifted) =>
            Boolean(rawTx.nodes.wrap(prepared, lifted))
          ) ?? false
        );
      },
    }
  );

  // `tx.text`
  wrapped.text = wrapReadGroup(
    'text',
    baseTx.text as unknown as Record<PropertyKey, unknown>,
    {
      delete: (options?: { at?: unknown; reverse?: boolean }) => {
        assertBlocksWritableHere();
        const snap = liveSnap();
        const direction = options?.reverse ? 'backward' : 'forward';

        if (options?.at === undefined) {
          if (isBlockedBoundaryDelete(direction, snap)) {
            throw new EditorLensError(
              'gap-spanning-write',
              `Cannot delete ${direction} across a hidden block boundary.`
            );
          }
        } else if (
          PointApi.isPoint(options.at) &&
          isBlockedBoundaryDelete(direction, snap, options.at)
        ) {
          throw new EditorLensError(
            'gap-spanning-write',
            `Cannot delete ${direction} across a hidden block boundary.`
          );
        }
        runForTargetOrSelection(options, { mode: 'existing' }, (lifted) => {
          rawTx.text.delete(lifted);
        });
        clampSelectionIfHidden();
      },
      deleteBackward: (options?: unknown) => {
        assertBlocksWritableHere();
        const snap = liveSnap();

        if (isBlockedBoundaryDelete('backward', snap)) {
          return;
        }
        runForTargetOrSelection(undefined, { mode: 'existing' }, () => {
          rawTx.text.deleteBackward(options);
        });
        clampSelectionIfHidden();
      },
      deleteForward: (options?: unknown) => {
        assertBlocksWritableHere();
        const snap = liveSnap();

        if (isBlockedBoundaryDelete('forward', snap)) {
          return;
        }
        runForTargetOrSelection(undefined, { mode: 'existing' }, () => {
          rawTx.text.deleteForward(options);
        });
        clampSelectionIfHidden();
      },
      insert: (text: string, options?: { at?: unknown }) => {
        runForTargetOrSelection(options, { mode: 'existing' }, (lifted) => {
          rawTx.text.insert(text, lifted);
        });
      },
    }
  );

  // `tx.marks` (decomposes cleanly across visible ranges when selection spans a hidden gap!)
  const runMarkOp = (op: (rangeOverride?: Range) => void) => {
    assertBlocksWritableHere();
    const snap = liveSnap();
    const activeRange = getActiveViewRange(snap);

    if (!activeRange) return;
    assertLocationWritable(activeRange, snap, { allowGap: true });
    const lifted = session.liftViewRange(activeRange, viewRoot, snap);

    if (lifted.contiguous) {
      op();
      return;
    }

    const saved = canonicalSelection();

    try {
      for (const subRange of lifted.visibleRanges) {
        baseTx.selection.set(subRange);
        op(subRange);
      }
    } finally {
      baseTx.selection.set(saved);
    }
  };

  wrapped.marks = Object.freeze(
    Object.assign(
      (...args: Parameters<typeof baseTx.marks>) =>
        runInLiveLensReadFrame(() => baseTx.marks(...args)),
      wrapReadGroup(
        'marks',
        baseTx.marks as unknown as Record<PropertyKey, unknown>,
        {
          add: (key: string, value: unknown) => {
            runMarkOp(() => {
              rawTx.marks.add(key, value);
            });
          },
          remove: (key: string) => {
            runMarkOp(() => {
              rawTx.marks.remove(key);
            });
          },
          set: (marks: Record<string, unknown>) => {
            runMarkOp(() => {
              rawTx.marks.set(marks);
            });
          },
          toggle: (key: string, value?: unknown) => {
            runMarkOp(() => {
              rawTx.marks.toggle(key, value);
            });
          },
        }
      )
    )
  );

  // `tx.break`
  wrapped.break = Object.freeze({
    exit: (options?: unknown) => {
      assertBlocksWritableHere();
      const snap = liveSnap();
      const mapping = snap.rootMappings.get(viewRoot);
      const activeRange = getActiveViewRange(snap);

      if (!activeRange || !mapping) return false;
      assertLocationWritable(activeRange, snap);

      // Inside a subtree lens, refuse exit attempts that would climb out of the container.
      if (mapping.basePath.length > 0) {
        const depthInsideSubtree = activeRange.anchor.path.length;

        if (depthInsideSubtree <= 2) {
          throw new EditorLensError(
            'write-denied',
            'Cannot exit outside the focused subtree container.'
          );
        }
      }

      const beforeCount = mapping.canonicalChildren.length;
      const result = Boolean(rawTx.break.exit(options));

      applyPrepareInsertToNewTailBlock(beforeCount, viewRoot);
      return result;
    },
    insert: () => {
      assertBlocksWritableHere();
      const snap = liveSnap();
      const activeRange = getActiveViewRange(snap);

      if (!activeRange) return;
      assertLocationWritable(activeRange, snap);
      const mapping = snap.rootMappings.get(viewRoot);
      const beforeCount = mapping?.canonicalChildren.length ?? 0;

      baseTx.break.insert();
      applyPrepareInsertToNewTailBlock(beforeCount, viewRoot);
    },
    insertSoft: () => {
      assertBlocksWritableHere();
      const snap = liveSnap();
      const activeRange = getActiveViewRange(snap);

      if (!activeRange) return;
      assertLocationWritable(activeRange, snap);
      baseTx.break.insertSoft();
    },
  });

  // `tx.slice`
  wrapped.slice = wrapReadGroup(
    'slice',
    baseTx.slice as unknown as Record<PropertyKey, unknown>,
    {
      delete: (options?: { at?: unknown }) => {
        runForTargetOrSelection(options, { mode: 'existing' }, (lifted) => {
          rawTx.slice.delete(lifted);
        });
        clampSelectionIfHidden();
      },
      replace: (slice: unknown, options?: { at?: unknown }) => {
        assertBlocksWritableHere();
        const snap = liveSnap();
        let preparedSlice = slice;

        if (
          typeof slice === 'object' &&
          slice !== null &&
          'content' in slice &&
          Array.isArray((slice as { content?: unknown }).content)
        ) {
          const { content } = slice as { content: readonly Descendant[] };

          preparedSlice = {
            ...(slice as Record<string, unknown>),
            content: session.prepareInsertedBlocks(content, viewRoot, snap),
          };
        }

        return (
          runForTargetOrSelection(options, { mode: 'existing' }, (lifted) =>
            Boolean(rawTx.slice.replace(preparedSlice, lifted))
          ) ?? false
        );
      },
    }
  );

  // `tx.selection`
  wrapped.selection = Object.assign(
    () => mapLiveSelectionForView(liveSnap()),
    wrapReadGroup(
      'selection',
      baseTx.selection as unknown as Record<PropertyKey, unknown>,
      {
        collapse: (options?: unknown) => {
          rawTx.selection.collapse(options);
          clampSelectionIfHidden();
        },
        move: (options?: { reverse?: boolean }) => {
          const beforeSnap = liveSnap();
          const beforeViewSel = mapLiveSelectionForView(beforeSnap);

          if (!beforeViewSel) return;
          rawTx.selection.move(options);

          // If canonical move stepped into a hidden block, skip to the next/previous visible block!
          const afterSnap = liveSnap();
          const afterLive = canonicalSelection();
          const afterRoot = canonicalSelectionRoot();

          if (!afterLive || afterRoot !== viewRoot) return;
          if (session.mapSelectionToView(afterLive, afterRoot, afterSnap)) {
            return;
          }

          const mapping = afterSnap.rootMappings.get(viewRoot);

          if (!mapping || !SelectionApi.isText(beforeViewSel)) {
            baseTx.selection.set(null);
            return;
          }

          const reverse = Boolean(options?.reverse);
          const curViewIdx = getDefined(beforeViewSel.focus.path[0]);
          const nextViewIdx = reverse ? curViewIdx - 1 : curViewIdx + 1;

          if (
            nextViewIdx < 0 ||
            nextViewIdx >= mapping.viewToCanonical.length
          ) {
            // Stay at boundary of visible view
            const stayed = session.liftSelectionTarget(
              beforeViewSel,
              viewRoot,
              beforeSnap
            );

            baseTx.selection.set(stayed);
            return;
          }

          const targetCanonicalIdx = getDefined(
            mapping.viewToCanonical[nextViewIdx]
          );
          const targetBlock = getDefined(
            mapping.canonicalChildren[targetCanonicalIdx]
          );
          const targetBlockPath: Path = [
            ...mapping.basePath,
            targetCanonicalIdx,
          ];
          const landed = reverse
            ? (() => {
                const index = DocumentIndex.fromValue(
                  viewRoot === MAIN_ROOT_KEY
                    ? afterSnap.baseDoc.children
                    : (readNamedRootChildren(
                        afterSnap.baseDoc.roots,
                        viewRoot
                      ) ?? [])
                );
                const end = index.node(targetBlockPath);

                if (!end) return null;
                // Last text leaf in targetBlock
                const p: number[] = [...targetBlockPath];
                let cur: Descendant = targetBlock;

                while (ElementApi.isElement(cur) && cur.children.length > 0) {
                  const lastIdx = cur.children.length - 1;

                  p.push(lastIdx);
                  cur = getDefined(cur.children[lastIdx]);
                }

                return TextApi.isText(cur)
                  ? { offset: cur.text.length, path: p }
                  : null;
              })()
            : (() => {
                const p: number[] = [...targetBlockPath];
                let cur: Descendant = targetBlock;

                while (ElementApi.isElement(cur) && cur.children.length > 0) {
                  p.push(0);
                  cur = getDefined(cur.children[0]);
                }

                return TextApi.isText(cur) ? { offset: 0, path: p } : null;
              })();

          if (landed) {
            const point: Point =
              viewRoot === MAIN_ROOT_KEY
                ? landed
                : { ...landed, root: viewRoot };

            baseTx.selection.set({ anchor: point, focus: point });
          }
        },
        set: (target: EditorSelectionTarget | null) => {
          if (target == null) {
            baseTx.selection.set(null);
            return;
          }
          const snap = liveSnap();
          const lifted = session.liftSelectionTarget(target, viewRoot, snap);

          if (!lifted) {
            throw new EditorLensError(
              'hidden-target',
              'Cannot set selection to a target outside this lens.'
            );
          }
          baseTx.selection.set(lifted);
        },
        setNodes: (targets: readonly NodeTarget[], options?: unknown) => {
          const snap = liveSnap();
          const liftedTargets = targets.map((t) => {
            const viewPath = session.resolveVisibleNodePath(t, viewRoot, snap);

            return session.liftViewPath(viewPath, 'existing', viewRoot, snap);
          });

          rawTx.selection.setNodes(liftedTargets, options);
        },
        setPoint: (props: unknown, options?: unknown) => {
          const snap = liveSnap();
          const propsObj =
            typeof props === 'object' && props !== null
              ? (props as Partial<Point>)
              : undefined;

          if (
            propsObj?.root !== undefined &&
            !session.isRootAllowedInSnapshot(
              toInternalRoot(propsObj.root),
              snap
            )
          ) {
            throw new EditorLensError(
              'hidden-target',
              `Cannot set selection point in hidden root "${propsObj.root}".`
            );
          }

          const activeViewSel = mapLiveSelectionForView(snap);

          if (!activeViewSel || !SelectionApi.isText(activeViewSel)) {
            return;
          }

          const rawEdge =
            typeof options === 'object' &&
            options !== null &&
            'edge' in options &&
            typeof (options as { edge?: unknown }).edge === 'string'
              ? (
                  options as {
                    edge: 'anchor' | 'both' | 'end' | 'focus' | 'start';
                  }
                ).edge
              : 'both';
          const resolvedEdge =
            rawEdge === 'start'
              ? RangeApi.isBackward(activeViewSel)
                ? 'focus'
                : 'anchor'
              : rawEdge === 'end'
                ? RangeApi.isBackward(activeViewSel)
                  ? 'anchor'
                  : 'focus'
                : rawEdge;

          const liveCanonSel = canonicalSelection();
          const canonicalTextSel =
            liveCanonSel && SelectionApi.isText(liveCanonSel)
              ? liveCanonSel
              : null;
          const liftedAnchor =
            resolvedEdge === 'both' || resolvedEdge === 'anchor'
              ? session.liftViewPoint(
                  { ...activeViewSel.anchor, ...propsObj },
                  viewRoot,
                  snap
                )
              : (canonicalTextSel?.anchor ??
                session.liftViewPoint(activeViewSel.anchor, viewRoot, snap));
          const liftedFocus =
            resolvedEdge === 'both' || resolvedEdge === 'focus'
              ? session.liftViewPoint(
                  { ...activeViewSel.focus, ...propsObj },
                  viewRoot,
                  snap
                )
              : (canonicalTextSel?.focus ??
                session.liftViewPoint(activeViewSel.focus, viewRoot, snap));

          baseTx.selection.set({
            anchor: liftedAnchor,
            focus: liftedFocus,
          });
        },
      }
    )
  );

  return Object.freeze(wrapped) as unknown as EditorUpdateTransaction<V>;
};
