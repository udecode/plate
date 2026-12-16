import { chunkedToArray, getDocMainChunks } from './chunk-list';
import {
  getProjectedNodeOrigin,
  isSafeObjectKey,
  pathEquals,
  pathIsAncestor,
  sameValue,
} from './clone';
import type {
  CoreEditorViewScope,
  Editor,
  EditorAdmissionCheck,
} from './editor-types';
import { type CapabilitySlot, HOOK_PROJECT_READ } from './ports';
import type { CompiledSchema } from './schema';
import { type InternalSession, isDocumentSession } from './session';
import { getNodeAtDoc, mapPath } from './steps';
import type { createTransactionHandle, Transaction } from './transaction';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  NodeKey,
  Path,
  ReadView,
  Step,
} from './types';
import { isElementNode } from './types';

export const EMPTY_CHILDREN: readonly Descendant[] = Object.freeze([]);
export const EMPTY_META: Readonly<Record<string, unknown>> = Object.freeze({});
export const EMPTY_RECORDS: Readonly<
  Record<string, Readonly<Record<string, unknown>>>
> = Object.freeze({});
export const EMPTY_ROOTS: Readonly<Record<string, readonly Descendant[]>> =
  Object.freeze({});
export const DESTROYED_READ_VIEW: ReadView = Object.freeze({
  children: EMPTY_CHILDREN,
  meta: EMPTY_META,
  records: EMPTY_RECORDS,
  roots: EMPTY_ROOTS,
  selection: null,
  storedMarks: null,
});
export const DESTROYED_DOC_VALUE: DocumentValue = Object.freeze({
  children: EMPTY_CHILDREN,
});

export const AUTHORED_CAPABILITY_ID = Symbol.for('platejs.vnext.authored');

interface EditorViewStatePatch {
  readonly focused?: boolean;
  readonly readOnly?: boolean;
  readonly root?: string;
  readonly viewing?: boolean;
}

interface EditorInternalControls {
  readonly admissionChecks: Set<EditorAdmissionCheck>;
  readonly getRawSession: () => InternalSession;
  readonly getViewFlags: () => EditorViewStatePatch;
  readonly getViewScope?: () => CoreEditorViewScope | undefined;
  readonly isDryRun: () => boolean;
  readonly isView?: boolean;
  readonly parentEditor?: Editor;
  readonly projectRawReadView: (skipCapIds?: ReadonlySet<symbol>) => ReadView;
  readonly runReadOnlyGuarded: <T>(fn: () => T) => T;
  readonly runWithAdmissionCheck: <T>(
    check: EditorAdmissionCheck,
    fn: () => T
  ) => T;
  readonly setViewFlags: (patch: EditorViewStatePatch) => void;
  readonly subscribeViewState: (listener: () => void) => () => void;
}

export const EDITOR_INTERNALS = new WeakMap<Editor, EditorInternalControls>();

const internalReadOnlyBypassDepth = new WeakMap<object, number>();

/** Executes `fn` with an unforgeable internal readOnly bypass bound to `target`'s session. */
export function runWithInternalReadOnlyBypass<T>(
  target: Editor | InternalSession,
  fn: () => T
): T {
  const sessionKey: object = isDocumentSession(target)
    ? target
    : (EDITOR_INTERNALS.get(target)?.getRawSession() ?? target);
  internalReadOnlyBypassDepth.set(
    sessionKey,
    (internalReadOnlyBypassDepth.get(sessionKey) ?? 0) + 1
  );
  try {
    return fn();
  } finally {
    const next = (internalReadOnlyBypassDepth.get(sessionKey) ?? 1) - 1;
    if (next <= 0) internalReadOnlyBypassDepth.delete(sessionKey);
    else internalReadOnlyBypassDepth.set(sessionKey, next);
  }
}

export function isInternalReadOnlyBypassActive(
  session: InternalSession
): boolean {
  return (internalReadOnlyBypassDepth.get(session) ?? 0) > 0;
}

export function attachMetadataAlias(doc: DocumentValue): DocumentValue {
  if (
    !doc.meta ||
    Object.keys(doc.meta).length === 0 ||
    Object.hasOwn(doc, 'metadata')
  ) {
    return doc;
  }
  const wrapped: Record<string, unknown> = {};
  Object.defineProperty(wrapped, 'children', {
    configurable: true,
    enumerable: true,
    get() {
      return doc.children;
    },
  });
  if (doc.roots !== undefined) wrapped.roots = doc.roots;
  if (doc.records !== undefined) wrapped.records = doc.records;
  wrapped.meta = doc.meta;
  Object.defineProperty(wrapped, 'metadata', {
    configurable: true,
    enumerable: false,
    value: doc.meta,
    writable: false,
  });
  return wrapped as DocumentValue;
}

export function viewToDocumentValue(v: ReadView): DocumentValue {
  const hasMeta = Object.keys(v.meta).length > 0;
  const doc: Record<string, unknown> = {
    children: v.children,
    ...(Object.keys(v.roots).length > 0 ? { roots: v.roots } : {}),
    ...(Object.keys(v.records).length > 0 ? { records: v.records } : {}),
    ...(hasMeta ? { meta: v.meta } : {}),
  };
  if (hasMeta) {
    Object.defineProperty(doc, 'metadata', {
      configurable: true,
      enumerable: false,
      value: v.meta,
      writable: false,
    });
  }
  return doc as unknown as DocumentValue;
}

export function normalizeInitialMetadata(
  initial: DocumentValue | InternalSession | readonly Descendant[]
): DocumentValue | InternalSession | readonly Descendant[] {
  if (
    isDocumentSession(initial) ||
    Array.isArray(initial) ||
    !initial ||
    typeof initial !== 'object'
  ) {
    return initial;
  }
  const doc = initial as DocumentValue & {
    readonly metadata?: Readonly<Record<string, unknown>>;
  };
  if (doc.metadata && typeof doc.metadata === 'object' && !doc.meta) {
    return { ...doc, meta: doc.metadata };
  }
  return initial;
}

function validateTreeProperties(
  nodes: readonly Descendant[],
  validate: (node: ElementNode) => boolean,
  seen: Set<ElementNode>
): boolean {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (!seen.has(node)) {
      seen.add(node);
      if (!validate(node)) return false;
    }
    if (
      node.children.length > 0 &&
      !validateTreeProperties(node.children, validate, seen)
    ) {
      return false;
    }
  }
  return true;
}

interface DirtySchemaTarget {
  path: Path;
  root: string | undefined;
  subtree: boolean;
}

export function validateStepsSchemaProps(
  steps: readonly Step[],
  afterValue: DocumentValue,
  schema: CompiledSchema
): boolean {
  if (!schema.hasPropertyValidators || !schema.validateNodeProps) return true;
  const validate = schema.validateNodeProps;
  const dirty: DirtySchemaTarget[] = [];

  for (const step of steps) {
    for (let i = dirty.length - 1; i >= 0; i -= 1) {
      const target = dirty[i];
      if (target.path.length === 0) {
        if (step.kind === 'rootOp' && step.root === target.root) {
          dirty.splice(i, 1);
        }
        continue;
      }
      if (
        step.kind === 'splitNode' &&
        step.root === target.root &&
        pathEquals(target.path, step.path)
      ) {
        dirty.push({
          path: [...step.path.slice(0, -1), (step.path.at(-1) ?? 0) + 1],
          root: target.root,
          subtree: target.subtree,
        });
        continue;
      }
      const nextPath = mapPath(target.path, step, target.root);
      if (nextPath === null) {
        dirty.splice(i, 1);
        continue;
      }
      if (
        step.kind === 'moveNode' &&
        step.fromRoot === target.root &&
        (pathEquals(target.path, step.from) ||
          pathIsAncestor(step.from, target.path))
      ) {
        target.root = step.toRoot;
      }
      target.path = nextPath;
    }

    if (step.kind === 'spliceChildren') {
      for (let j = 0; j < step.insert.length; j += 1) {
        dirty.push({
          path: [...step.path, step.index + j],
          root: step.root,
          subtree: true,
        });
      }
    } else if (step.kind === 'setProps') {
      dirty.push({
        path: step.path,
        root: step.root,
        subtree: false,
      });
    } else if (step.kind === 'splitNode') {
      dirty.push({
        path: [...step.path.slice(0, -1), (step.path.at(-1) ?? 0) + 1],
        root: step.root,
        subtree: false,
      });
    } else if (step.kind === 'moveNode' && step.fromRoot !== step.toRoot) {
      dirty.push({
        path: step.to,
        root: step.toRoot,
        subtree: true,
      });
    } else if (step.kind === 'rootOp' && step.op === 'create') {
      dirty.push({
        path: [],
        root: step.root,
        subtree: true,
      });
    }
  }

  const seen = new Set<ElementNode>();
  for (const target of dirty) {
    if (target.path.length === 0) {
      const rootNodes =
        target.root === undefined
          ? afterValue.children
          : afterValue.roots && Object.hasOwn(afterValue.roots, target.root)
            ? afterValue.roots[target.root]
            : [];
      if (!validateTreeProperties(rootNodes, validate, seen)) return false;
      continue;
    }
    const node = getNodeAtDoc(afterValue, target.path, target.root);
    if (!node || !isElementNode(node)) continue;
    if (target.subtree) {
      if (!validateTreeProperties([node], validate, seen)) return false;
    } else if (!seen.has(node)) {
      seen.add(node);
      if (!validate(node)) return false;
    }
  }
  return true;
}

export function isMeaningfulDocStep(step: Step): boolean {
  if (step.kind === 'setSelection') return false;
  if (
    step.kind === 'setProps' ||
    step.kind === 'setLeafMarks' ||
    step.kind === 'setMeta'
  ) {
    for (const k of Object.keys(step.next)) {
      if (!sameValue(step.prev[k], step.next[k])) return true;
    }
    return false;
  }
  if (step.kind === 'spliceText') {
    return step.insert.length > 0 || step.removed.length > 0;
  }
  return true;
}

function getNodeId(node: Descendant): string | null {
  const { id } = node as { readonly id?: unknown };
  return typeof id === 'string' && id.length > 0 ? id : null;
}

export function preserveProjectedNodeKeys(
  rawList: readonly Descendant[],
  projList: readonly Descendant[],
  preserve: (prev: object, next: object) => void
): void {
  if (rawList === projList) return;
  const rawSet = new Set<object>(rawList);
  const rawById = new Map<string, Descendant>();
  for (const r of rawList) {
    const rid = getNodeId(r);
    if (rid !== null && !rawById.has(rid)) rawById.set(rid, r);
  }
  const claimedRaw = new Set<object>();
  const sameLength = rawList.length === projList.length;

  for (let i = 0; i < projList.length; i += 1) {
    const p = projList[i];
    if (rawSet.has(p)) {
      claimedRaw.add(p);
      continue;
    }

    let matched: Descendant | undefined;
    const origin = getProjectedNodeOrigin(p);
    if (origin && rawSet.has(origin) && !claimedRaw.has(origin)) {
      matched = origin as Descendant;
    }

    if (!matched) {
      const pid = getNodeId(p);
      if (pid !== null) {
        const byId = rawById.get(pid);
        if (
          byId &&
          !claimedRaw.has(byId) &&
          isElementNode(byId) === isElementNode(p) &&
          (!isElementNode(byId) || !isElementNode(p) || byId.type === p.type)
        ) {
          matched = byId;
        }
      }
    }

    if (!matched && sameLength) {
      const r = rawList[i];
      const rid = getNodeId(r);
      const pid = getNodeId(p);
      if (
        !claimedRaw.has(r) &&
        (rid === null || pid === null || rid === pid) &&
        isElementNode(r) === isElementNode(p) &&
        (!isElementNode(r) || !isElementNode(p) || r.type === p.type)
      ) {
        matched = r;
      }
    }

    if (!matched) continue;
    claimedRaw.add(matched);
    preserve(matched, p);
    if (isElementNode(matched) && isElementNode(p)) {
      preserveProjectedNodeKeys(matched.children, p.children, preserve);
    }
  }
}

export function projectSessionReadView(
  session: InternalSession,
  rawValue: DocumentValue,
  caps: ReadonlyArray<CapabilitySlot<any, any>>,
  hookMask: number,
  skipCapIds?: ReadonlySet<symbol>
): ReadView {
  const runCaps =
    (hookMask & HOOK_PROJECT_READ) !== 0
      ? caps.filter(
          (c) =>
            (c.hookMask & HOOK_PROJECT_READ) !== 0 &&
            (!skipCapIds || !skipCapIds.has(c.id))
        )
      : [];
  if (runCaps.length === 0) {
    const mainChunks = getDocMainChunks(rawValue);
    const lazyView = {
      meta: rawValue.meta ?? EMPTY_META,
      records: rawValue.records ?? EMPTY_RECORDS,
      roots: rawValue.roots ?? EMPTY_ROOTS,
      selection: session.selection,
      storedMarks: session.storedMarks,
    } as ReadView;
    Object.defineProperty(lazyView, 'children', {
      configurable: true,
      enumerable: true,
      get() {
        return chunkedToArray(mainChunks);
      },
    });
    return lazyView;
  }
  let view: ReadView = {
    children: rawValue.children,
    meta: rawValue.meta ?? EMPTY_META,
    records: rawValue.records ?? EMPTY_RECORDS,
    roots: rawValue.roots ?? EMPTY_ROOTS,
    selection: session.selection,
    storedMarks: session.storedMarks,
  };
  for (const cap of runCaps) {
    const inst = session.capabilityInstances.get(cap.id);
    if (inst?.projectRead) {
      view = inst.projectRead(view);
    }
  }
  preserveProjectedNodeKeys(
    rawValue.children,
    view.children,
    session.copyNodeKey
  );
  if (rawValue.roots && view.roots) {
    const viewRoots = view.roots;
    for (const rKey of Object.keys(viewRoots)) {
      if (
        Object.hasOwn(rawValue.roots, rKey) &&
        Object.hasOwn(viewRoots, rKey)
      ) {
        preserveProjectedNodeKeys(
          rawValue.roots[rKey],
          viewRoots[rKey],
          session.copyNodeKey
        );
      }
    }
  }
  return view;
}

export function makeChangedSet(
  docChanged: boolean,
  selectionChanged: boolean,
  changedNodeKeys: readonly NodeKey[] = []
) {
  const keys = new Set<string>();
  if (docChanged) keys.add('document');
  if (selectionChanged) keys.add('selection');
  const frozenNodeKeys = Object.freeze([...changedNodeKeys]);
  return {
    document: docChanged,
    has: (k: string) => keys.has(k),
    hasAny: (...ks: string[]) => ks.some((k) => keys.has(k)),
    nodeKeys: () => frozenNodeKeys,
    selection: selectionChanged,
  };
}

export function collectChangedNodeKeys(
  session: InternalSession,
  steps: readonly Step[],
  afterValue: DocumentValue
): NodeKey[] {
  if (steps.length === 0) return [];
  const seen = new Set<NodeKey>();
  const addNodeAt = (path: Path, root?: string) => {
    if (path.length === 0) return;
    const node = getNodeAtDoc(afterValue, path, root);
    if (node) seen.add(session.getNodeKey(node));
  };
  for (const step of steps) {
    if (!isMeaningfulDocStep(step)) continue;
    switch (step.kind) {
      case 'spliceText':
      case 'setProps':
      case 'setLeafMarks':
      case 'splitNode':
      case 'joinNodes': {
        addNodeAt(step.path, step.root);
        break;
      }
      case 'spliceChildren': {
        if (step.path.length > 0) addNodeAt(step.path, step.root);
        for (let i = 0; i < step.insert.length; i += 1) {
          addNodeAt([...step.path, step.index + i], step.root);
        }
        break;
      }
      case 'moveNode': {
        addNodeAt(step.to, step.toRoot);
        break;
      }
      default: {
        break;
      }
    }
  }
  return [...seen];
}

export interface PluginCorrectionEntry {
  readonly correct?: (ctx: {
    readonly editor: Editor;
    readonly entry: readonly [Descendant, Path];
    readonly node: Descendant;
    readonly path: Path;
    readonly root?: string;
    readonly tx: Transaction;
  }) => void;
  readonly normalize?: (ctx: {
    readonly editor: Editor;
    readonly tx: Transaction;
  }) => void;
  readonly pluginKey: string;
}

export function runPluginCorrections(
  runner: ReturnType<typeof createTransactionHandle>,
  editor: Editor,
  corrections: readonly PluginCorrectionEntry[]
): void {
  if (
    corrections.length === 0 ||
    !runner.getSteps().some(isMeaningfulDocStep)
  ) {
    return;
  }
  const MAX_CORRECTION_PASSES = 32;
  const MAX_VISITS_PER_PASS = 4096;
  for (let pass = 0; pass < MAX_CORRECTION_PASSES; pass += 1) {
    const stepsBeforePass = runner.getSteps().length;
    const rootsToVisit: Array<string | undefined> = [undefined];
    const curRoots = runner.getCurValue().roots;
    if (curRoots) {
      for (const rName of Object.keys(curRoots)) {
        if (Object.hasOwn(curRoots, rName) && isSafeObjectKey(rName)) {
          rootsToVisit.push(rName);
        }
      }
    }
    for (const entry of corrections) {
      if (entry.correct) {
        for (const rootName of rootsToVisit) {
          const queue: Array<{
            path: Path;
            root: string | undefined;
          } | null> = [];
          for (const [, p] of runner.txHandle.nodes.entries(
            rootName !== undefined ? { root: rootName } : undefined
          )) {
            queue.push({ path: p, root: rootName });
          }
          let stepCursor = runner.getSteps().length;
          let visits = 0;
          for (
            let qIdx = 0;
            qIdx < queue.length && visits < MAX_VISITS_PER_PASS;
            qIdx += 1
          ) {
            const allSteps = runner.getSteps();
            if (allSteps.length > stepCursor) {
              for (let sIdx = stepCursor; sIdx < allSteps.length; sIdx += 1) {
                const st = allSteps[sIdx];
                for (let r = qIdx; r < queue.length; r += 1) {
                  const item = queue[r];
                  if (!item) continue;
                  const nextP = mapPath(item.path, st, item.root);
                  if (nextP === null) {
                    queue[r] = null;
                  } else {
                    const nextR =
                      st.kind === 'moveNode' &&
                      st.fromRoot === item.root &&
                      (pathEquals(item.path, st.from) ||
                        pathIsAncestor(st.from, item.path))
                        ? st.toRoot
                        : item.root;
                    queue[r] = { path: nextP, root: nextR };
                  }
                }
                if (st.kind === 'splitNode' && st.root === rootName) {
                  queue.push({
                    path: [...st.path.slice(0, -1), (st.path.at(-1) ?? 0) + 1],
                    root: st.root,
                  });
                } else if (
                  st.kind === 'spliceChildren' &&
                  st.root === rootName &&
                  st.insert.length > 0
                ) {
                  for (let j = 0; j < st.insert.length; j += 1) {
                    queue.push({
                      path: [...st.path, st.index + j],
                      root: st.root,
                    });
                  }
                }
              }
              stepCursor = allSteps.length;
            }
            const curItem = queue[qIdx];
            if (!curItem) continue;
            const liveNode = getNodeAtDoc(
              runner.getCurValue(),
              curItem.path,
              curItem.root
            );
            if (!liveNode) continue;
            visits += 1;
            entry.correct({
              editor,
              entry: [liveNode, curItem.path],
              node: liveNode,
              path: curItem.path,
              ...(curItem.root !== undefined ? { root: curItem.root } : {}),
              tx: runner.txHandle,
            });
          }
        }
      }
      if (entry.normalize) {
        entry.normalize({ editor, tx: runner.txHandle });
      }
    }
    const addedSteps = runner.getSteps().slice(stepsBeforePass);
    if (!addedSteps.some(isMeaningfulDocStep)) {
      break;
    }
  }
}
