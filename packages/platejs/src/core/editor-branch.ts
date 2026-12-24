import { chunkedFromArray, createChunkedDocValue } from './chunk-list';
import { cloneDocument, cloneRecords, cloneValue } from './clone';
import {
  AUTHORED_CAPABILITY_ID,
  clearBranchSourceMeta,
  EDITOR_INTERNALS,
  setBranchSourceMeta,
} from './commit-pipeline';
import { createEditor, setEditorReadOnly } from './editor';
import type {
  CoreEditorViewScope,
  Editor,
  EditorAdmissionCheck,
} from './editor-types';
import {
  asObject,
  isFunction,
  isObj,
  isString,
  nonEmptyString,
} from './plugin-utils';
import {
  type AnyPlugin,
  createKit,
  type CreateKitOptions,
  createStateStore,
  type StateStore,
} from './plugins';
import { HOOK_BEFORE_COMMIT, HOOK_PROJECT_READ } from './ports';
import type {
  Decoration,
  DecorationSource,
  EditorBranch,
  SpeculativeLane,
  SpeculativeLaneSnapshot,
} from './public-types';
import { childrenGet, nodeGet, valueGet } from './queries/roots';
import { selectionGet } from './queries/selection';
import { validateRecordSets } from './schema';
import { createDocumentSession, type InternalSession } from './session';
import { StandardSurfacesPlugin } from './standard-surfaces';
import { clampLeafOffset } from './tx-delete';
import { optRoot } from './tx-utils';
import {
  type DocumentValue,
  isElementNode,
  isTextNode,
  type Point,
} from './types';
import { textInsertAt } from './verbs/text-at';

let branchCounter = 0;

const initEmptyChunkedValue = (
  session: InternalSession,
  initialVal: DocumentValue
) => {
  session.valueRef = createChunkedDocValue(
    chunkedFromArray([]),
    initialVal.roots ? cloneValue(initialVal.roots) : undefined,
    initialVal.records ? cloneRecords(initialVal.records) : undefined,
    initialVal.meta ? cloneValue(initialVal.meta) : undefined
  );
};

const cloneStores = <T extends object>(
  src: Map<symbol, StateStore<T>>,
  dst: Map<symbol, StateStore<T>>
) => {
  for (const [lineage, store] of src) {
    dst.set(lineage, createStateStore(cloneValue(store.snapshot()) as T));
  }
};

/** Creates an isolated, independent branch editor preserving state/guards without double-projection or activate() side effects. */
export function createCoreBranch(
  editorOrId: Editor | string,
  valueOrOptions?: DocumentValue | Record<string, unknown>,
  defaultSurfaces?: CreateKitOptions['surfaces']
): Editor & {
  readonly destroy: () => void;
  readonly id: string;
  readonly value: DocumentValue;
} {
  branchCounter += 1;
  let destroyed = false;
  let id: string;
  let branchEditor: Editor;

  if (isString(editorOrId)) {
    id = editorOrId;
    const raw = valueOrOptions as DocumentValue | undefined;
    const isEmpty = !raw?.children?.length;
    const initialVal: DocumentValue = raw?.children
      ? cloneDocument(raw)
      : { children: [] };
    const branchSession = createDocumentSession(initialVal, {
      id: `${id}_session`,
    }) as InternalSession;
    if (isEmpty) initEmptyChunkedValue(branchSession, initialVal);
    branchEditor = createEditor(
      createKit([], { surfaces: defaultSurfaces }),
      branchSession,
      { id }
    );
  } else {
    const opts = asObject(valueOrOptions);
    id = nonEmptyString(opts?.id) ?? `branch_${editorOrId.id}_${branchCounter}`;
    const userId = isString(opts?.userId) ? opts.userId : editorOrId.userId;
    const srcControls = EDITOR_INTERNALS.get(editorOrId);
    const srcScopeChain = srcControls?.getViewScopeChain?.() ?? [];
    const srcLenses = srcScopeChain
      .map((s) => s.lens)
      .filter((l): l is NonNullable<CoreEditorViewScope['lens']> => Boolean(l));
    const isProjectedView = Boolean(
      srcControls?.isView &&
      srcScopeChain.some((s) => Boolean(s.lens || s.projectionMode))
    );
    const rawSession = srcControls?.getRawSession();
    const explicit =
      opts && Array.isArray(opts.children)
        ? (opts as unknown as DocumentValue)
        : undefined;
    if (explicit) {
      validateRecordSets(
        explicit.records,
        editorOrId.kit.schema.validateRecord
      );
    }
    const initialVal = cloneDocument(
      explicit ??
        (isProjectedView || !rawSession
          ? valueGet(editorOrId)
          : rawSession.valueRef)
    );

    const branchKitPlugins: AnyPlugin[] = [];
    const strippedGuards: EditorAdmissionCheck[] = [];
    for (const entry of editorOrId.kit.pluginsOrdered) {
      if (entry.handle.key === 'sync') continue;
      if (isProjectedView && entry.handle.spec.capabilities) {
        const caps = isFunction(entry.handle.spec.capabilities)
          ? entry.handle.spec.capabilities(entry.options)
          : entry.handle.spec.capabilities;
        if (caps.some((c) => (c.hookMask & HOOK_PROJECT_READ) !== 0)) {
          if (
            rawSession &&
            !caps.some((c) => c.id === AUTHORED_CAPABILITY_ID)
          ) {
            for (const c of caps) {
              if ((c.hookMask & HOOK_BEFORE_COMMIT) !== 0) {
                const guard = rawSession.capabilityInstances.get(
                  c.id
                )?.beforeCommit;
                if (guard) strippedGuards.push(guard);
              }
            }
          }
          continue;
        }
      }
      const clonedOpts = cloneValue(entry.options);
      branchKitPlugins.push(
        entry.source ??
          (Object.keys(clonedOpts).length
            ? entry.handle.configure(clonedOpts)
            : entry.handle)
      );
    }

    const branchSession = createDocumentSession(initialVal, {
      id: `${id}_session`,
    }) as InternalSession;
    if (Array.isArray(initialVal.children) && !initialVal.children.length) {
      initEmptyChunkedValue(branchSession, initialVal);
    }
    if (rawSession) {
      branchSession.docVersion = rawSession.docVersion;
      branchSession.version = rawSession.version;
      branchSession.selection = cloneValue(
        isProjectedView ? selectionGet(editorOrId) : rawSession.selection
      );
      branchSession.storedMarks = cloneValue(rawSession.storedMarks);
      for (const [field, val] of rawSession.stateFields) {
        branchSession.stateFields.set(field, cloneValue(val));
      }
      cloneStores(rawSession.pluginStates, branchSession.pluginStates);
      cloneStores(rawSession.pluginViewStores, branchSession.pluginViewStores);
    }

    const rootControls = EDITOR_INTERNALS.get(
      srcControls?.parentEditor ?? editorOrId
    );
    const srcExtensions = (
      srcControls?.getExtensions?.() ??
      rootControls?.getExtensions?.() ??
      editorOrId.kit.extensions
    ).rawExtensions;

    branchEditor = createEditor(
      createKit(branchKitPlugins, {
        ...(srcExtensions.length ? { extensions: srcExtensions } : {}),
        surfaces: editorOrId.kit.surfaces.defaults,
      }),
      branchSession,
      {
        clonePluginOptions: true,
        id,
        skipPluginActivation: true,
        ...(userId ? { userId } : {}),
      }
    );
    if (!explicit && rawSession) {
      setBranchSourceMeta(branchEditor, {
        isProjectedView,
        sourceSessionId: rawSession.id,
      });
    }

    const branchControls = EDITOR_INTERNALS.get(branchEditor);
    if (branchControls) {
      const checks: EditorAdmissionCheck[] = [
        ...(rootControls?.admissionChecks ?? []),
        ...(srcControls && srcControls !== rootControls
          ? srcControls.admissionChecks
          : []),
        ...strippedGuards,
        ...srcLenses.map(
          (lens): EditorAdmissionCheck =>
            (draft) =>
              lens.checkWrite(draft)
        ),
      ];
      for (const check of checks) branchControls.admissionChecks.add(check);
    }
    if (
      editorOrId.state.readOnly ||
      srcLenses.some((l) => l.readOnly) ||
      opts?.readOnly === true
    ) {
      setEditorReadOnly(branchEditor, true);
    }
  }

  const baseDestroy = branchEditor.destroy;
  return Object.defineProperties(
    branchEditor as unknown as Record<string, unknown>,
    {
      destroy: {
        configurable: true,
        enumerable: true,
        value: () => {
          if (destroyed) return;
          destroyed = true;
          clearBranchSourceMeta(branchEditor);
          baseDestroy();
        },
        writable: true,
      },
      id: { configurable: true, enumerable: true, value: id, writable: false },
      value: {
        configurable: true,
        enumerable: true,
        get: (): DocumentValue =>
          destroyed
            ? { children: [] }
            : (valueGet(branchEditor) as DocumentValue),
      },
    }
  ) as unknown as Editor & {
    readonly destroy: () => void;
    readonly id: string;
    readonly value: DocumentValue;
  };
}

/** Forks an isolated EditorBranch from an editor or document value. */
export const createBranch = (
  editorOrId: Editor | string,
  valueOrOptions?: DocumentValue | Record<string, unknown>
): EditorBranch =>
  createCoreBranch(
    editorOrId,
    valueOrOptions,
    StandardSurfacesPlugin.spec.surfaces
  ) as EditorBranch;

function resolveDefaultTextPoint(editor: Editor): Point {
  const sel = selectionGet(editor);
  if (sel?.kind === 'text') return sel.focus;
  const children = childrenGet(editor);
  const blockIdx = Math.max(0, children.length - 1);
  const block = children[blockIdx];
  if (isElementNode(block) && block.children.length) {
    const leafIdx = block.children.length - 1;
    const leaf = block.children[leafIdx];
    if (isTextNode(leaf)) {
      return { offset: leaf.text.length, path: [blockIdx, leafIdx] };
    }
  }
  return { offset: 0, path: [0, 0] };
}

/** Opens a speculative editing lane for staging and reviewing provisional edits. */
export function openSpeculativeLane(
  editor: Editor,
  idOrOptions: string | Record<string, unknown> = 'speculative'
): SpeculativeLane {
  const opts = asObject(idOrOptions);
  const id = isString(idOrOptions)
    ? idOrOptions
    : isString(opts?.id)
      ? opts.id
      : 'speculative';
  let hypothesisTail = isString(opts?.hypothesisTail)
    ? opts.hypothesisTail
    : '';
  let anchor = resolveDefaultTextPoint(editor);
  let active = true;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };

  return {
    abort: () => {
      if (!active) return;
      active = false;
      hypothesisTail = '';
      emit();
    },
    commit: () => {
      if (!active) return false;
      active = false;
      const tail = hypothesisTail;
      hypothesisTail = '';
      if (tail) {
        const pt = resolveDefaultTextPoint(editor);
        const leaf = nodeGet(editor, pt.path, pt.root);
        if (isTextNode(leaf)) {
          const offset = clampLeafOffset(pt.offset, leaf);
          const rp = optRoot(pt.root);
          editor.tx((tx) => {
            textInsertAt(tx, { offset, path: pt.path }, tail, pt.root);
            const after: Point = {
              offset: offset + tail.length,
              path: pt.path,
              ...rp,
            };
            tx.setSelection({
              anchor: after,
              focus: after,
              kind: 'text',
              ...rp,
            });
          });
        }
      }
      emit();
      return true;
    },
    revise: (nextTail?: string | Record<string, unknown>) => {
      if (!active) return;
      if (isString(nextTail)) hypothesisTail = nextTail;
      else if (isObj(nextTail) && isString(nextTail.hypothesisTail)) {
        ({ hypothesisTail } = nextTail);
      }
      anchor = resolveDefaultTextPoint(editor);
      emit();
    },
    snapshot: () => ({
      active,
      anchor,
      hypothesisTail,
      id,
      status: active ? 'active' : 'closed',
      value: valueGet(editor),
    }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** Creates a decoration source rendering previews from a speculative editing lane. */
export function createSpeculativeDecorationSource<TWidget = any, TTail = any>(
  laneOrOptions:
    | SpeculativeLane
    | {
        readonly filter?: (snapshot: SpeculativeLaneSnapshot) => boolean;
        readonly id?: string;
        readonly lane?: SpeculativeLane;
        readonly render?: (snapshot: SpeculativeLaneSnapshot<TTail>) => TWidget;
        readonly [key: string]: unknown;
      }
): DecorationSource {
  const lane: SpeculativeLane | undefined =
    'snapshot' in laneOrOptions && isFunction(laneOrOptions.snapshot)
      ? (laneOrOptions as SpeculativeLane)
      : 'lane' in laneOrOptions
        ? (laneOrOptions.lane as SpeculativeLane | undefined)
        : undefined;
  const filterFn =
    'filter' in laneOrOptions && isFunction(laneOrOptions.filter)
      ? laneOrOptions.filter
      : undefined;
  const compute = (): readonly Decoration[] => {
    const snap = lane?.snapshot();
    if (!snap?.active || (filterFn && !filterFn(snap))) return [];
    const tail = isString(snap.hypothesisTail) ? snap.hypothesisTail : '';
    if (!tail) return [];
    const pt: Point = (snap.anchor as Point | undefined) ?? {
      offset: 0,
      path: [0, 0],
    };
    return [
      {
        anchor: pt,
        attributes: {
          'data-speculative-id': snap.id,
          'data-speculative-tail': tail,
        },
        focus: pt,
        key: `speculative:${snap.id}`,
        kind: 'mark',
        range: { anchor: pt, focus: pt },
      },
    ];
  };
  const subscribe = (listener: () => void): (() => void) =>
    isFunction(lane?.subscribe) ? lane.subscribe(listener) : () => {};
  return Object.assign(() => compute(), {
    getDecorations: compute,
    id:
      'id' in laneOrOptions && isString(laneOrOptions.id)
        ? laneOrOptions.id
        : lane?.snapshot().id,
    observe: ({ refresh }: { readonly refresh: (opts?: any) => void }) =>
      subscribe(() => refresh()),
    read: compute,
    subscribe,
  });
}

/** Returns all active speculative editing lanes registered on an editor. */
export const getSpeculativeLanes = (
  _editor?: Editor
): readonly SpeculativeLane[] => [];

/** Looks up an active speculative editing lane by ID. */
export const getSpeculativeLane = (
  _editor: Editor,
  _id: string
): SpeculativeLane | null => null;

/** Subscribes to changes in the set of active speculative lanes on an editor. */
export const subscribeSpeculativeLanes =
  (_editor: Editor, _listener: () => void): (() => void) =>
  () => {};

/** Creates a transaction marker promoting a speculative lane into the document. */
export const speculativePromotion = (
  laneId: string
): Readonly<{ kind: 'speculative-promotion'; laneId: string }> =>
  Object.freeze({ kind: 'speculative-promotion' as const, laneId });
