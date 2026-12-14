import { createEditorView } from '../editor-runtime-view';
import type {
  AnyEditor as Editor,
  EditorDocumentValue,
} from '../interfaces/editor';
import { ElementApi, type Element } from '../interfaces/element';
import {
  type EditorLens,
  EditorLensError,
  type LiftLensChangeOptions,
  type ProjectDocumentChangeOptions,
} from '../interfaces/lens';
import type { Descendant } from '../interfaces/node';
import type { Path } from '../interfaces/path';
import type { Point } from '../interfaces/point';
import { getDefined } from '../internal/get-defined';
import { readNamedRootChildren } from '../internal/root-location';
import { KERNEL_CHANGE_SNAPSHOTS } from '../kernel/editor-kernel';
import {
  configureAuthoredView,
  getAuthoredSyncCapability,
  hasAuthoredRuntime,
  mapToAuthoredView,
} from './authored-runtime';
import { createDetachedEditorAt } from './branch';
import {
  DocumentChange,
  createV4DocumentChange,
  documentChangeBetween,
  getInternalDocumentChangeRecords,
  getV4Steps,
} from './change/document-change';
import { cloneJson, jsonEqual } from './change/json';
import type { JsonEditorValue } from './change/tokens';
import type { V4Step } from './change/v4/types';
import { getEditorRuntimeOwner } from './editor-runtime';
import { getInternalEditorLens } from './lens';
import {
  liftProjectedDocumentChange,
  type LiftProjectedChangeOptions,
} from './lens-change-lift';
import {
  type LensProjectionSnapshot,
  LensSession,
  diffProjectedDocuments,
} from './lens-runtime';
import {
  isTextBearingChildren,
  mapCanonicalOffsetToView,
  mapViewOffsetToCanonical,
  streamOffsetToChildPoint,
} from './lens-text-mask';
import { setBranchAuthor } from './owner-store';
import { getCompiledEditorSchema } from './plugin-registry';
import { MAIN_ROOT_KEY, toPublicRoot } from './public-root';
import { EMPTY_RECORD_STORE } from './record-store';
import { registerSyncWriterScope } from './shared-room';
import { snapshotEditorJsonValue } from './value-codec';

const toDocumentValue = (
  value: EditorDocumentValue | JsonEditorValue
): EditorDocumentValue => value as unknown as EditorDocumentValue;

interface LensPresencePoint {
  readonly id: string;
  readonly offset: number;
  readonly root?: string;
}

export interface LensPresenceSelection {
  readonly anchor: LensPresencePoint;
  readonly focus: LensPresencePoint;
}

const snapshotDocJson = (
  value: EditorDocumentValue | JsonEditorValue
): JsonEditorValue => snapshotEditorJsonValue(value, 'lens document');

const findElementPathAndNodeInDoc = (
  doc: EditorDocumentValue,
  targetId: string
): Readonly<{ element: Element; path: Path; root: string }> | null => {
  const walk = (
    children: readonly Descendant[],
    prefix: Path
  ): Readonly<{ element: Element; path: Path }> | null => {
    for (let i = 0; i < children.length; i += 1) {
      const child = getDefined(children[i]);

      if (!ElementApi.isElement(child)) continue;
      const path = [...prefix, i];

      if ((child as Readonly<{ id?: unknown }>).id === targetId) {
        return { element: child, path };
      }
      const nested = walk(child.children, path);

      if (nested) return nested;
    }

    return null;
  };

  const inMain = walk(doc.children, []);

  if (inMain) return { ...inMain, root: MAIN_ROOT_KEY };
  if (doc.roots) {
    for (const [root, children] of Object.entries(doc.roots)) {
      const found = walk(children, []);

      if (found) return { ...found, root };
    }
  }

  return null;
};

const rootChildrenOf = (
  doc: EditorDocumentValue,
  root: string
): readonly Descendant[] | null =>
  root === MAIN_ROOT_KEY
    ? doc.children
    : (readNamedRootChildren(doc.roots, root) ?? null);

/**
 * Project a canonical document through `lens` using a detached `LensSession`
 * without mutating `editor`.
 */
export const projectDocumentWithLens = (
  editor: Editor,
  doc: EditorDocumentValue | JsonEditorValue,
  lens: EditorLens
): Readonly<{
  document: JsonEditorValue;
  snapshot: LensProjectionSnapshot;
}> => {
  const owner = getEditorRuntimeOwner(editor);
  const session = new LensSession(owner, lens);
  const snapshot = session.project(
    toDocumentValue(doc),
    EMPTY_RECORD_STORE,
    'stored'
  );
  const document = snapshotDocJson(snapshot.document);

  return { document, snapshot };
};

/**
 * Compute an ID-anchored V4 `DocumentChange` between two already-projected
 * lens snapshots, returning `DocumentChange.empty` when byte-equal.
 */
export const projectDocumentChangeFromSnapshots = (
  editor: Editor,
  projectedBefore: EditorDocumentValue | JsonEditorValue,
  projectedAfter: EditorDocumentValue | JsonEditorValue
): DocumentChange => {
  const beforeJson = snapshotDocJson(projectedBefore);
  const afterJson = snapshotDocJson(projectedAfter);

  if (jsonEqual(beforeJson, afterJson)) {
    return DocumentChange.empty;
  }

  const schema = getCompiledEditorSchema(getEditorRuntimeOwner(editor));

  return diffProjectedDocuments(
    toDocumentValue(beforeJson),
    toDocumentValue(afterJson),
    schema
  );
};

/**
 * Project a canonical `DocumentChange` applied to `base` into an ID-anchored
 * projected-space `DocumentChange` under `lens`. Returns `DocumentChange.empty`
 * when the canonical change produces no visible difference in the lens.
 *
 * Pure and non-mutating: never modifies `editor` or `base`.
 */
export const projectDocumentChange = (
  options: ProjectDocumentChangeOptions
): DocumentChange => {
  const { base, change: rawChange, editor, lens } = options;

  getInternalEditorLens(lens);
  if (rawChange.empty) return DocumentChange.empty;

  const kernelSnaps = (
    rawChange as unknown as {
      [KERNEL_CHANGE_SNAPSHOTS]?: {
        after: EditorDocumentValue;
        before: EditorDocumentValue;
      };
    }
  )[KERNEL_CHANGE_SNAPSHOTS];
  const change =
    rawChange instanceof DocumentChange
      ? rawChange
      : kernelSnaps
        ? documentChangeBetween(kernelSnaps.before, kernelSnaps.after)
        : rawChange;

  const owner = getEditorRuntimeOwner(editor);
  const session = new LensSession(owner, lens);
  const baseJson = snapshotDocJson(base);
  const afterJson = change.apply(baseJson);
  const beforeSnap = session.project(
    toDocumentValue(baseJson),
    EMPTY_RECORD_STORE,
    'stored'
  );
  const afterSnap = session.project(
    toDocumentValue(afterJson),
    EMPTY_RECORD_STORE,
    'stored'
  );

  return projectDocumentChangeFromSnapshots(
    owner,
    beforeSnap.document,
    afterSnap.document
  );
};

/**
 * Verify that a canonical transition `(beforeDoc -> afterDoc, change)` stays
 * 100% confined within `lens` (used for post-rebase head checks on `SyncServer`
 * and `WorkspaceSyncServer`).
 */
export const verifyLensCanonicalTransition = (
  editor: Editor,
  lens: EditorLens,
  beforeDoc: EditorDocumentValue | JsonEditorValue,
  afterDoc: EditorDocumentValue | JsonEditorValue,
  change: DocumentChange
): void => {
  const owner = getEditorRuntimeOwner(editor);
  const session = new LensSession(owner, lens);

  session.verifyCanonicalTransition(
    toDocumentValue(beforeDoc),
    toDocumentValue(afterDoc),
    EMPTY_RECORD_STORE,
    EMPTY_RECORD_STORE,
    change
  );
};

/**
 * Replay plain lifted canonical V4 steps on a detached scratch editor configured
 * with `AuthoredPlugin` `{ intent: 'propose' }` so plain scoped-writer edits
 * become genuine canonical authored proposals attributed to `authorId`.
 */
const isPendingDeleteTextLeaf = (leaf: Descendant): boolean => {
  if (ElementApi.isElement(leaf)) return false;
  const record = leaf as unknown as Readonly<Record<string, unknown>>;
  const { authored } = record;

  if (Array.isArray(authored)) {
    for (const mark of authored) {
      if (
        typeof mark === 'object' &&
        mark !== null &&
        (mark as Readonly<{ kind?: unknown }>).kind === 'delete'
      ) {
        return true;
      }
    }
  } else if (
    typeof authored === 'object' &&
    authored !== null &&
    (authored as Readonly<{ kind?: unknown }>).kind === 'delete'
  ) {
    return true;
  }

  return false;
};

const logicalStreamOffsetToStoredChildPoint = (
  children: readonly Descendant[],
  logicalOffset: number
): Readonly<{ childIndex: number; leafOffset: number }> | null => {
  if (logicalOffset < 0) return null;
  let cursor = 0;
  let lastActiveLeaf: Readonly<{
    childIndex: number;
    leafOffset: number;
  }> | null = null;

  for (let i = 0; i < children.length; i += 1) {
    const child = getDefined(children[i]);

    if (ElementApi.isElement(child)) {
      cursor += 1;
      continue;
    }
    if (isPendingDeleteTextLeaf(child)) continue;

    const len = child.text.length;

    if (logicalOffset <= cursor + len) {
      return { childIndex: i, leafOffset: logicalOffset - cursor };
    }
    lastActiveLeaf = { childIndex: i, leafOffset: len };
    cursor += len;
  }

  if (logicalOffset === cursor && lastActiveLeaf) return lastActiveLeaf;

  return streamOffsetToChildPoint(children, logicalOffset);
};

const replayLiftedAsAuthoredProposal = (
  owner: Editor,
  base: JsonEditorValue,
  lifted: DocumentChange,
  authored: NonNullable<LiftLensChangeOptions['authored']>
): DocumentChange => {
  const scratch = createDetachedEditorAt(owner, toDocumentValue(base));
  let stopScope: (() => void) | undefined;
  let stopCommit: (() => void) | undefined;

  try {
    if (!hasAuthoredRuntime(scratch)) {
      throw new EditorLensError(
        'confinement-violation',
        'liftLensChange({ authored: { intent: "propose" } }) requires AuthoredPlugin on editor.'
      );
    }

    setBranchAuthor(scratch, authored.authorId);
    configureAuthoredView(scratch, { intent: 'propose' });

    const { writerScope } = authored;

    stopScope = writerScope
      ? registerSyncWriterScope(scratch, (actor) =>
          actor === authored.authorId ? writerScope : null
        )
      : undefined;

    let captured: DocumentChange = DocumentChange.empty;

    stopCommit = scratch.subscribeCommit((commit) => {
      if (!commit.changes.empty) {
        captured = captured.empty
          ? commit.changes
          : captured.compose(commit.changes);
      }
    });

    const steps = getV4Steps(lifted) ?? [];
    const liftedRecords = getInternalDocumentChangeRecords(lifted);

    if (steps.length === 0 && liftedRecords) {
      return lifted;
    }

    const idRemap = new Map<string, string>();
    const rootViews = new Map<string, Editor>();
    const editorForRoot = (root: string): Editor => {
      if (root === MAIN_ROOT_KEY) return scratch;
      const existing = rootViews.get(root);

      if (existing) return existing;
      const view = createEditorView(scratch, {
        root: toPublicRoot(root),
      }) as Editor;

      configureAuthoredView(view, { intent: 'propose' });
      rootViews.set(root, view);

      return view;
    };

    for (const step of steps) {
      replayOneStepInPropose(scratch, editorForRoot, step, idRemap);
    }

    if (liftedRecords) {
      const recordChange = createV4DocumentChange([], {
        authoritative: true,
        records: liftedRecords,
      });

      return captured.empty ? recordChange : captured.compose(recordChange);
    }

    return captured;
  } finally {
    stopCommit?.();
    stopScope?.();
    try {
      scratch.destroy();
    } catch {
      // Ignore teardown errors on scratch editor.
    }
  }
};

const toReviewPoint = (
  scratch: Editor,
  root: string,
  storedPoint: Point
): Point => {
  const mapped = mapToAuthoredView(scratch, root, storedPoint);

  if (!mapped) {
    throw new EditorLensError(
      'confinement-violation',
      'Cannot map canonical offset into authored review view.'
    );
  }

  return mapped;
};

const replayOneStepInPropose = (
  scratch: Editor,
  editorForRoot: (root: string) => Editor,
  step: V4Step,
  idRemap: Map<string, string>
): void => {
  const readStoredDoc = (): EditorDocumentValue => scratch.read.value();
  const resolveId = (id: string): string => idRemap.get(id) ?? id;

  switch (step.op) {
    case 'insert_text': {
      const targetId = resolveId(step.target);
      const found = findElementPathAndNodeInDoc(readStoredDoc(), targetId);

      if (!found || !isTextBearingChildren(found.element.children)) {
        throw new EditorLensError(
          'hidden-target',
          `Propose replay target "${targetId}" is missing or not text-bearing.`
        );
      }
      const leaf = logicalStreamOffsetToStoredChildPoint(
        found.element.children,
        step.offset
      );

      if (!leaf) {
        throw new EditorLensError(
          'confinement-violation',
          `Offset ${step.offset} out of bounds in "${targetId}".`
        );
      }
      const rootField =
        found.root === MAIN_ROOT_KEY ? {} : { root: toPublicRoot(found.root) };
      const storedPoint: Point = {
        offset: leaf.leafOffset,
        path: [...found.path, leaf.childIndex],
        ...rootField,
      };
      const reviewPoint = toReviewPoint(scratch, found.root, storedPoint);

      scratch.update((tx) => {
        tx.text.insert(step.text, { at: reviewPoint });
      });
      const insertMarks = step.marks;

      if (
        insertMarks &&
        Object.keys(insertMarks).length > 0 &&
        step.text.length > 0
      ) {
        const afterFound = findElementPathAndNodeInDoc(
          readStoredDoc(),
          targetId
        );

        if (afterFound && isTextBearingChildren(afterFound.element.children)) {
          const startLeaf = logicalStreamOffsetToStoredChildPoint(
            afterFound.element.children,
            step.offset
          );
          const endLeaf = logicalStreamOffsetToStoredChildPoint(
            afterFound.element.children,
            step.offset + step.text.length
          );

          if (startLeaf && endLeaf) {
            const anchor = toReviewPoint(scratch, afterFound.root, {
              offset: startLeaf.leafOffset,
              path: [...afterFound.path, startLeaf.childIndex],
              ...rootField,
            });
            const focus = toReviewPoint(scratch, afterFound.root, {
              offset: endLeaf.leafOffset,
              path: [...afterFound.path, endLeaf.childIndex],
              ...rootField,
            });

            scratch.update((tx) => {
              tx.selection.set({ anchor, focus });
              for (const [k, v] of Object.entries(insertMarks)) {
                tx.marks.add(k, cloneJson(v));
              }
            });
          }
        }
      }
      break;
    }
    case 'delete_text': {
      const targetId = resolveId(step.target);
      const found = findElementPathAndNodeInDoc(readStoredDoc(), targetId);

      if (!found || !isTextBearingChildren(found.element.children)) {
        throw new EditorLensError(
          'hidden-target',
          `Propose replay target "${targetId}" is missing or not text-bearing.`
        );
      }
      const startLeaf = logicalStreamOffsetToStoredChildPoint(
        found.element.children,
        step.offset
      );
      const endLeaf = logicalStreamOffsetToStoredChildPoint(
        found.element.children,
        step.offset + step.length
      );

      if (!startLeaf || !endLeaf) {
        throw new EditorLensError(
          'confinement-violation',
          `Delete range [${step.offset}, ${step.offset + step.length}) out of bounds in "${targetId}".`
        );
      }
      const rootField =
        found.root === MAIN_ROOT_KEY ? {} : { root: toPublicRoot(found.root) };
      const anchor = toReviewPoint(scratch, found.root, {
        offset: startLeaf.leafOffset,
        path: [...found.path, startLeaf.childIndex],
        ...rootField,
      });
      const focus = toReviewPoint(scratch, found.root, {
        offset: endLeaf.leafOffset,
        path: [...found.path, endLeaf.childIndex],
        ...rootField,
      });

      scratch.update((tx) => {
        tx.text.delete({ at: { anchor, focus } });
      });
      break;
    }
    case 'format_text': {
      const targetId = resolveId(step.target);
      const found = findElementPathAndNodeInDoc(readStoredDoc(), targetId);

      if (!found || !isTextBearingChildren(found.element.children)) {
        throw new EditorLensError(
          'hidden-target',
          `Propose replay target "${targetId}" is missing or not text-bearing.`
        );
      }
      const startLeaf = logicalStreamOffsetToStoredChildPoint(
        found.element.children,
        step.offset
      );
      const endLeaf = logicalStreamOffsetToStoredChildPoint(
        found.element.children,
        step.offset + step.length
      );

      if (!startLeaf || !endLeaf) {
        throw new EditorLensError(
          'confinement-violation',
          `Format range [${step.offset}, ${step.offset + step.length}) out of bounds in "${targetId}".`
        );
      }
      const rootField =
        found.root === MAIN_ROOT_KEY ? {} : { root: toPublicRoot(found.root) };
      const anchor = toReviewPoint(scratch, found.root, {
        offset: startLeaf.leafOffset,
        path: [...found.path, startLeaf.childIndex],
        ...rootField,
      });
      const focus = toReviewPoint(scratch, found.root, {
        offset: endLeaf.leafOffset,
        path: [...found.path, endLeaf.childIndex],
        ...rootField,
      });

      scratch.update((tx) => {
        tx.selection.set({ anchor, focus });
        if (step.set) {
          for (const [k, v] of Object.entries(step.set)) {
            tx.marks.add(k, cloneJson(v));
          }
        }
        if (step.unset) {
          for (const k of step.unset) {
            tx.marks.remove(k);
          }
        }
      });
      break;
    }
    case 'insert_node': {
      if ('root' in step.to) {
        const targetIndex = step.to.index;
        const targetEditor = editorForRoot(step.to.root);

        targetEditor.update((tx) => {
          tx.nodes.insert(cloneJson(step.node) as unknown as Descendant, {
            at: [targetIndex],
          });
        });
      } else if ('index' in step.to) {
        const targetIndex = step.to.index;
        const parentId = resolveId(step.to.id);
        const parent = findElementPathAndNodeInDoc(readStoredDoc(), parentId);

        if (!parent) {
          throw new EditorLensError(
            'hidden-target',
            `Propose insert parent "${parentId}" not found.`
          );
        }
        const targetEditor = editorForRoot(parent.root);

        targetEditor.update((tx) => {
          tx.nodes.insert(cloneJson(step.node) as unknown as Descendant, {
            at: [...parent.path, targetIndex],
          });
        });
      } else {
        throw new EditorLensError(
          'confinement-violation',
          'Propose replay does not support inline offset insert_node.'
        );
      }
      break;
    }
    case 'remove_node': {
      const targetId = resolveId(step.id);
      const found = findElementPathAndNodeInDoc(readStoredDoc(), targetId);

      if (!found) {
        throw new EditorLensError(
          'hidden-target',
          `Propose remove target "${targetId}" not found.`
        );
      }
      const targetEditor = editorForRoot(found.root);

      targetEditor.update((tx) => {
        tx.nodes.remove({ at: found.path });
      });
      break;
    }
    case 'set_props': {
      const targetId = resolveId(step.id);
      const found = findElementPathAndNodeInDoc(readStoredDoc(), targetId);

      if (!found) {
        throw new EditorLensError(
          'hidden-target',
          `Propose set_props target "${targetId}" not found.`
        );
      }
      const targetEditor = editorForRoot(found.root);

      targetEditor.update((tx) => {
        if (step.set && Object.keys(step.set).length > 0) {
          tx.nodes.set(cloneJson(step.set) as Record<string, unknown>, {
            at: found.path,
          });
        }
        if (step.unset && step.unset.length > 0) {
          tx.nodes.unset(step.unset, { at: found.path });
        }
      });
      break;
    }
    case 'split_node': {
      const targetId = resolveId(step.id);
      const found = findElementPathAndNodeInDoc(readStoredDoc(), targetId);

      if (!found || !isTextBearingChildren(found.element.children)) {
        throw new EditorLensError(
          'confinement-violation',
          `Propose split target "${targetId}" is missing or not text-bearing.`
        );
      }
      const leaf = logicalStreamOffsetToStoredChildPoint(
        found.element.children,
        step.at
      );

      if (!leaf) {
        throw new EditorLensError(
          'confinement-violation',
          `Propose split offset ${step.at} out of bounds in "${targetId}".`
        );
      }
      const rootField =
        found.root === MAIN_ROOT_KEY ? {} : { root: toPublicRoot(found.root) };
      const reviewPoint = toReviewPoint(scratch, found.root, {
        offset: leaf.leafOffset,
        path: [...found.path, leaf.childIndex],
        ...rootField,
      });

      scratch.update((tx) => {
        tx.nodes.split({ at: reviewPoint });
      });
      const afterDoc = readStoredDoc();
      const afterChildren = rootChildrenOf(afterDoc, found.root);
      const siblingIdx = (found.path.at(-1) ?? 0) + 1;
      let container: readonly Descendant[] | undefined =
        afterChildren ?? undefined;

      for (let i = 0; i < found.path.length - 1; i += 1) {
        const nextNode = container?.[getDefined(found.path[i])];

        container =
          nextNode && ElementApi.isElement(nextNode)
            ? nextNode.children
            : undefined;
      }
      const rightSibling = container?.[siblingIdx];

      if (rightSibling && ElementApi.isElement(rightSibling)) {
        const mintedId = (rightSibling as Readonly<{ id?: unknown }>).id;

        if (typeof mintedId === 'string' && mintedId.length > 0) {
          idRemap.set(step.newId, mintedId);
        }
      }
      break;
    }
    case 'join_nodes': {
      const sourceId = resolveId(step.source);
      const foundSource = findElementPathAndNodeInDoc(
        readStoredDoc(),
        sourceId
      );

      if (!foundSource) {
        throw new EditorLensError(
          'hidden-target',
          `Propose join source "${sourceId}" not found.`
        );
      }
      const targetEditor = editorForRoot(foundSource.root);

      targetEditor.update((tx) => {
        tx.nodes.merge({ at: foundSource.path });
      });
      break;
    }
    default: {
      throw new EditorLensError(
        'confinement-violation',
        `Propose replay does not support step op "${step.op}".`
      );
    }
  }
};

/**
 * Lift a projected-space `DocumentChange` recorded against a lens view of `base`
 * into a canonical `DocumentChange` bound to `base`.
 *
 * Pure and non-mutating: never modifies `editor` or `base`.
 * When `authored.intent === 'propose'` is passed for a plain projected edit,
 * replays the lifted change on a detached scratch editor in propose mode so the
 * returned canonical change carries genuine `AuthoredPlugin` proposals.
 */
export const liftLensChange = (
  options: LiftLensChangeOptions,
  internalOptions?: Readonly<{ skipHiddenIdRemint?: boolean }>
): DocumentChange => {
  const {
    authored,
    base,
    change: rawChange,
    editor,
    isReservedId,
    lens,
    mintId,
  } = options;

  getInternalEditorLens(lens);
  if (rawChange.empty) return DocumentChange.empty;

  const kernelSnaps = (
    rawChange as unknown as {
      [KERNEL_CHANGE_SNAPSHOTS]?: {
        after: EditorDocumentValue;
        before: EditorDocumentValue;
      };
    }
  )[KERNEL_CHANGE_SNAPSHOTS];
  const change =
    rawChange instanceof DocumentChange
      ? rawChange
      : kernelSnaps
        ? documentChangeBetween(kernelSnaps.before, kernelSnaps.after)
        : rawChange;

  const owner = getEditorRuntimeOwner(editor);
  const session = new LensSession(owner, lens);
  const baseJson = snapshotDocJson(base);
  const liftOpts: LiftProjectedChangeOptions = {
    ...(isReservedId ? { isReservedId } : {}),
    ...(mintId ? { mintId } : {}),
    ...(internalOptions?.skipHiddenIdRemint
      ? { skipHiddenIdRemint: true }
      : {}),
  };

  const lifted = liftProjectedDocumentChange(
    owner,
    session,
    toDocumentValue(baseJson),
    EMPTY_RECORD_STORE,
    change,
    undefined,
    liftOpts
  );

  if (lifted.empty) return DocumentChange.empty;

  let finalCanonical = lifted;

  if (authored?.intent === 'propose') {
    const cap = getAuthoredSyncCapability(owner);

    if (!cap) {
      throw new EditorLensError(
        'confinement-violation',
        'liftLensChange({ authored: { intent: "propose" } }) requires AuthoredPlugin on editor.'
      );
    }
    const alreadyAuthored =
      cap.writesAuthored(lifted) || cap.changesVerdicts(lifted);

    if (!alreadyAuthored) {
      finalCanonical = replayLiftedAsAuthoredProposal(
        owner,
        baseJson,
        lifted,
        authored
      );
    }
  }

  const afterJson = finalCanonical.apply(baseJson);

  session.verifyCanonicalTransition(
    toDocumentValue(baseJson),
    toDocumentValue(afterJson),
    EMPTY_RECORD_STORE,
    EMPTY_RECORD_STORE,
    finalCanonical
  );

  return finalCanonical;
};

const findElementInProjectedSnapshot = (
  snap: LensProjectionSnapshot,
  root: string,
  targetId: string
): Element | null => {
  if (!snap.visibleRoots.has(root)) return null;
  const children = rootChildrenOf(snap.document, root);

  if (!children) return null;

  const walk = (nodes: readonly Descendant[]): Element | null => {
    for (const node of nodes) {
      if (!ElementApi.isElement(node)) continue;
      if ((node as Readonly<{ id?: unknown }>).id === targetId) return node;
      const found = walk(node.children);

      if (found) return found;
    }

    return null;
  };

  return walk(children);
};

const textStreamLength = (children: readonly Descendant[]): number => {
  let len = 0;

  for (const child of children) {
    len += ElementApi.isElement(child) ? 1 : child.text.length;
  }

  return len;
};

/**
 * Translate an inbound lens-space `SyncWireSelection` (`view -> canonical`).
 * Returns `null` if either endpoint targets a hidden root, hidden element,
 * out-of-bounds offset, or interior of a masked text span.
 */
export const mapLensPresenceToCanonical = (
  snap: LensProjectionSnapshot,
  selection: LensPresenceSelection | null
): LensPresenceSelection | null => {
  if (!selection) return null;

  const mapPoint = (pt: LensPresencePoint): LensPresencePoint | null => {
    const root = pt.root ?? MAIN_ROOT_KEY;
    const projectedEl = findElementInProjectedSnapshot(snap, root, pt.id);

    if (!projectedEl) return null;

    const maxLen = textStreamLength(projectedEl.children);

    if (pt.offset < 0 || pt.offset > maxLen) return null;

    const stack = snap.elementTextMasks.get(pt.id);

    if (!stack || stack.length === 0) {
      return pt.root === undefined
        ? { id: pt.id, offset: pt.offset }
        : { id: pt.id, offset: pt.offset, root: pt.root };
    }

    try {
      const cOffset = mapViewOffsetToCanonical(stack, pt.offset, 'caret');

      return pt.root === undefined
        ? { id: pt.id, offset: cOffset }
        : { id: pt.id, offset: cOffset, root: pt.root };
    } catch {
      return null;
    }
  };

  const anchor = mapPoint(selection.anchor);
  const focus = mapPoint(selection.focus);

  if (!anchor || !focus) return null;

  return { anchor, focus };
};

/**
 * Translate an outbound canonical `SyncWireSelection` (`canonical -> view`).
 * Returns `null` if either endpoint is in a hidden root, hidden element, or
 * strictly inside a canonical masked text span `(cStart, cEnd)`.
 */
export const mapCanonicalPresenceToLens = (
  snap: LensProjectionSnapshot,
  selection: LensPresenceSelection | null
): LensPresenceSelection | null => {
  if (!selection) return null;

  const mapPoint = (pt: LensPresencePoint): LensPresencePoint | null => {
    const root = pt.root ?? MAIN_ROOT_KEY;
    const projectedEl = findElementInProjectedSnapshot(snap, root, pt.id);

    if (!projectedEl) return null;

    const stack = snap.elementTextMasks.get(pt.id);

    if (!stack || stack.length === 0) {
      const maxLen = textStreamLength(projectedEl.children);

      if (pt.offset < 0 || pt.offset > maxLen) return null;

      return pt.root === undefined
        ? { id: pt.id, offset: pt.offset }
        : { id: pt.id, offset: pt.offset, root: pt.root };
    }

    const vOffset = mapCanonicalOffsetToView(stack, pt.offset);

    if (vOffset === null) return null;

    return pt.root === undefined
      ? { id: pt.id, offset: vOffset }
      : { id: pt.id, offset: vOffset, root: pt.root };
  };

  const anchor = mapPoint(selection.anchor);
  const focus = mapPoint(selection.focus);

  if (!anchor || !focus) return null;

  return { anchor, focus };
};
