import type {
  DocumentChange,
  EditorEffect,
  NodeKey,
  Path,
  Point,
  Range,
  Selection,
} from '../index';
import {
  hasDirectOwnedEditorNode,
  registerClosedShadowRoot,
} from '../internal/shadow-dom';
import { containsShadowAware } from './utils/dom';

/** Canonical-revision and local-token reconciliation input for `SyncEpoch.reconcile`. */
export type SyncEpochReconcileInput = Readonly<{
  /** Apply the external canonical diff to the foreign view. */
  apply: () => void;
  /**
   * Whether the committed canonical result still matches the local write.
   * Pass `false` when middleware, schema normalization, or concurrent CRDT ops
   * altered the write so the foreign view reconciles even on a matching token.
   * Defaults to `true`.
   */
  matchesLocal?: boolean;
  /** Optional local write token carried through the commit's origin metadata. */
  originToken?: string;
  /** Monotonic canonical revision number of the incoming state. */
  revision: number;
}>;

/**
 * Minimal-diff echo guard separating opaque in-flight local write tokens from
 * monotonic canonical document revisions.
 */
export type SyncEpoch = Readonly<{
  /** Last canonical revision successfully acknowledged or applied. */
  appliedRevision: () => number;
  /** Record an in-flight local write token; returns an idempotent release callback. */
  beginLocal: (token: string) => () => void;
  /** True while `token` is an active local write originating from this surface. */
  isLocalToken: (token: string | undefined) => boolean;
  /**
   * Gate an external canonical update at `revision`.
   * Returns `true` when `apply()` ran and succeeded; returns `false` for stale
   * revisions or verified local echoes. Never advances `appliedRevision` if
   * `apply()` throws.
   */
  reconcile: (input: SyncEpochReconcileInput) => boolean;
  /** Reset applied revision tracking and clear any in-flight local tokens. */
  reset: (revision?: number) => void;
}>;

/** Create a canonical-revision + local-token minimal-diff echo guard. */
export const createSyncEpoch = (initialRevision = 0): SyncEpoch => {
  if (!Number.isFinite(initialRevision) || initialRevision < 0) {
    throw new RangeError(
      'SyncEpoch initialRevision must be a finite non-negative number.'
    );
  }

  let applied = initialRevision;
  let epochGeneration = 0;
  const activeTokens = new Map<string, number>();

  return {
    appliedRevision: () => applied,
    beginLocal: (token: string) => {
      if (!token) {
        throw new Error('SyncEpoch local token must be a non-empty string.');
      }

      const generation = epochGeneration;

      activeTokens.set(token, (activeTokens.get(token) ?? 0) + 1);
      let released = false;

      return () => {
        if (released || generation !== epochGeneration) return;
        released = true;
        const count = activeTokens.get(token) ?? 0;

        if (count <= 1) {
          activeTokens.delete(token);
        } else {
          activeTokens.set(token, count - 1);
        }
      };
    },
    isLocalToken: (token: string | undefined) =>
      token !== undefined && (activeTokens.get(token) ?? 0) > 0,
    reconcile: ({ apply, matchesLocal = true, originToken, revision }) => {
      if (!Number.isFinite(revision) || revision <= applied) {
        return false;
      }

      if (
        originToken !== undefined &&
        (activeTokens.get(originToken) ?? 0) > 0 &&
        matchesLocal
      ) {
        applied = Math.max(applied, revision);
        return false;
      }

      const generationBefore = epochGeneration;

      apply();
      if (epochGeneration === generationBefore) {
        applied = Math.max(applied, revision);
      }
      return true;
    },
    reset: (revision = 0) => {
      if (!Number.isFinite(revision) || revision < 0) {
        throw new RangeError(
          'SyncEpoch reset revision must be a finite non-negative number.'
        );
      }

      epochGeneration += 1;
      applied = revision;
      activeTokens.clear();
    },
  };
};

/** Direction when leaving a foreign surface back into its enclosing editor. */
export type ForeignSurfaceExitDirection = 'backward' | 'block' | 'forward';

/** History batch entry inspected by `ForeignSurfaceUndo.matchTopEntry`. */
export type ForeignSurfaceHistoryEntry = Readonly<{
  /** Canonical change to apply when this batch is consumed. */
  change: DocumentChange;
  /** Effects to emit when this batch is consumed. */
  effects: readonly EditorEffect[];
  /** Selection after the original batch was applied. */
  selectionAfter: Selection;
  /** Additional named root owning `selectionAfter`; omit for the primary root. */
  selectionAfterRoot?: string;
  /** Selection before the original batch was applied. */
  selectionBefore: Selection;
  /** Additional named root owning `selectionBefore`; omit for the primary root. */
  selectionBeforeRoot?: string;
}>;

/** Explicit undo participation mode for a foreign surface (#14-safe). */
export type ForeignSurfaceUndo =
  | Readonly<{
      /** Focus policy after host replay (defaults to `'preserve'`). */
      focusPolicy?: 'none' | 'preserve' | 'restore-root';
      /**
       * Optional top-entry matcher evaluated after input settlement and session
       * flush. Return `true` to allow host replay, or `false` to block with
       * `'outside-scope'`.
       */
      matchTopEntry?: (
        entry: ForeignSurfaceHistoryEntry,
        direction: 'redo' | 'undo'
      ) => boolean;
      mode: 'host';
      /** Called when host undo/redo is blocked by pending replay, read-only state, or scope. */
      onBlocked?: (
        direction: 'redo' | 'undo',
        reason: 'busy' | 'outside-scope' | 'read-only'
      ) => void;
      /** Optional #14 selective origin filter (use `matchTopEntry` for top-entry-only gating). */
      origin?: string;
    }>
  | Readonly<{
      mode: 'local';
      redo: () => boolean;
      undo: () => boolean;
    }>;

/** Two-phase scroll target returned by `ForeignSurfaceBridge.resolveScrollTarget`. */
export type ForeignSurfaceScrollTarget = Readonly<{
  path?: Path;
  scroll: () => DOMRect | null | void;
}>;

/** Public DOM-level foreign surface registration contract (always registers as `'widget'`). */
export type ForeignSurfaceBridge = Readonly<{
  /** Mounted DOM host element for this foreign surface. */
  host: HTMLElement;
  /** Live IME composition state reported by this surface (#26). */
  isComposing?: () => boolean;
  /** Optional host document NodeKey anchoring this surface for O(1) scroll resolution. */
  nodeKey?: NodeKey;
  /** Shadow-DOM-aware focus transition notification. */
  onFocusChange?: (focused: boolean, relatedTarget: EventTarget | null) => void;
  /** Concrete enclosing editable root element owning this surface. */
  ownerRoot: HTMLElement;
  /** Optional two-phase scroll-into-view target resolver. */
  resolveScrollTarget?: (
    target: Path | Point | Range
  ) => ForeignSurfaceScrollTarget | null;
  /** Optional Document or closed ShadowRoot hosted by or enclosing this surface. */
  root?: Document | ShadowRoot;
  /**
   * Return `true` when this surface owns `event` and the enclosing editor must
   * skip it, or `false` to let the enclosing editor handle it. Defaults to `true`.
   */
  shouldCaptureEvent?: (event: Event) => boolean;
  /**
   * Return `true` when `DOMIntegrityObserver` must ignore a descendant mutation
   * inside `host` (never overrides `EDITOR_DOM_ATTRIBUTES` on `host` itself).
   * Defaults to `true`.
   */
  shouldIgnoreMutation?: (mutation: MutationRecord) => boolean;
  /** Optional #14 undo participation contract (static or live getter). */
  undo?: ForeignSurfaceUndo | (() => ForeignSurfaceUndo | undefined);
}>;

/** Unforgeable internal classification of registered foreign surfaces. */
type InternalForeignSurfaceKind = 'external-text' | 'nested-editor' | 'widget';

/** Private external-text callbacks (only constructible inside the DOM/React runtime). */
export type InternalExternalTextCallbacks = Readonly<{
  blur: (relatedTarget: EventTarget | null) => void;
  focus: () => void;
  keyDown: (
    event: Readonly<{ nativeEvent: KeyboardEvent }>,
    deliver: () => void
  ) => void;
}>;

/** Internal registration record stored in `ForeignSurfaceRegistry`. */
export type InternalForeignSurfaceRecord = Readonly<{
  externalText?: InternalExternalTextCallbacks;
  getUndo?: () => ForeignSurfaceUndo | undefined;
  host: HTMLElement;
  isComposing?: () => boolean;
  kind: InternalForeignSurfaceKind;
  nodeKey?: NodeKey;
  onFocusChange?: ForeignSurfaceBridge['onFocusChange'];
  ownerRoot: HTMLElement;
  resolveScrollTarget?: ForeignSurfaceBridge['resolveScrollTarget'];
  root?: Document | ShadowRoot;
  shouldCaptureEvent?: (event: Event) => boolean;
  shouldIgnoreMutation?: (mutation: MutationRecord) => boolean;
}>;

const SURFACE_BY_HOST = new WeakMap<
  HTMLElement,
  InternalForeignSurfaceRecord
>();
const SURFACES_BY_ROOT = new WeakMap<
  HTMLElement,
  Set<InternalForeignSurfaceRecord>
>();
const SURFACES_BY_ROOT_NODE_KEY = new WeakMap<
  HTMLElement,
  Map<NodeKey, Set<InternalForeignSurfaceRecord>>
>();
const RETIRED_HOSTS_BY_ROOT = new WeakMap<HTMLElement, WeakSet<HTMLElement>>();

const isShadowRootNode = (
  value: Document | ShadowRoot | undefined
): value is ShadowRoot =>
  Boolean(value && value.nodeType === 11 && 'host' in value);

const registerInternalSurface = (
  record: InternalForeignSurfaceRecord
): (() => void) => {
  const { host, kind, nodeKey, ownerRoot, root } = record;

  if (host === ownerRoot) {
    throw new Error(
      'Cannot register the editable root itself as a foreign surface host.'
    );
  }
  if (containsShadowAware(host, ownerRoot)) {
    throw new Error(
      'Cannot register an ancestor of the editable root as a foreign surface host.'
    );
  }
  if (SURFACE_BY_HOST.has(host)) {
    throw new Error('The foreign surface host already has an owner.');
  }
  if (kind === 'widget' && hasDirectOwnedEditorNode(host)) {
    throw new Error(
      'Cannot register a widget foreign surface host that contains owned editable document nodes.'
    );
  }

  let disposeShadowRoot: (() => void) | null = null;

  if (isShadowRootNode(root)) {
    disposeShadowRoot = registerClosedShadowRoot(root.host, root);
  }

  SURFACE_BY_HOST.set(host, record);

  let rootSet = SURFACES_BY_ROOT.get(ownerRoot);

  if (!rootSet) {
    rootSet = new Set();
    SURFACES_BY_ROOT.set(ownerRoot, rootSet);
  }
  rootSet.add(record);

  if (nodeKey) {
    let keyMap = SURFACES_BY_ROOT_NODE_KEY.get(ownerRoot);

    if (!keyMap) {
      keyMap = new Map();
      SURFACES_BY_ROOT_NODE_KEY.set(ownerRoot, keyMap);
    }
    let keySet = keyMap.get(nodeKey);

    if (!keySet) {
      keySet = new Set();
      keyMap.set(nodeKey, keySet);
    }
    keySet.add(record);
  }

  let disposed = false;

  return () => {
    if (disposed) return;
    disposed = true;
    disposeShadowRoot?.();
    disposeShadowRoot = null;

    if (SURFACE_BY_HOST.get(host) === record) {
      SURFACE_BY_HOST.delete(host);
    }

    const currentRootSet = SURFACES_BY_ROOT.get(ownerRoot);

    if (currentRootSet) {
      currentRootSet.delete(record);
      if (currentRootSet.size === 0) {
        SURFACES_BY_ROOT.delete(ownerRoot);
      }
    }

    if (nodeKey) {
      const keyMap = SURFACES_BY_ROOT_NODE_KEY.get(ownerRoot);
      const keySet = keyMap?.get(nodeKey);

      if (keySet) {
        keySet.delete(record);
        if (keySet.size === 0) keyMap?.delete(nodeKey);
        if (keyMap && keyMap.size === 0) {
          SURFACES_BY_ROOT_NODE_KEY.delete(ownerRoot);
        }
      }
    }

    // Tombstone the host for this root for one microtask so DOMIntegrityObserver
    // ignores the immediate React unmount childList removal, then expire it so
    // any later unauthorized insertion or removal is still repaired.
    let retired = RETIRED_HOSTS_BY_ROOT.get(ownerRoot);

    if (!retired) {
      retired = new WeakSet();
      RETIRED_HOSTS_BY_ROOT.set(ownerRoot, retired);
    }
    retired.add(host);
    const retiredSet = retired;

    queueMicrotask(() => {
      if (SURFACE_BY_HOST.get(host)?.ownerRoot !== ownerRoot) {
        retiredSet.delete(host);
      }
    });
  };
};

const toUndoGetter = (
  undo: ForeignSurfaceBridge['undo']
): (() => ForeignSurfaceUndo | undefined) | undefined => {
  if (!undo) return undefined;

  return typeof undo === 'function' ? undo : () => undo;
};

/**
 * Register an interactive foreign DOM surface (`widget`) inside an editable root.
 * Always registers as a non-editing `'widget'` surface so third-party code cannot
 * forge `'external-text'` editing ownership.
 */
export const registerForeignSurface = (
  bridge: ForeignSurfaceBridge
): (() => void) =>
  registerInternalSurface({
    getUndo: toUndoGetter(bridge.undo),
    host: bridge.host,
    isComposing: bridge.isComposing,
    kind: 'widget',
    nodeKey: bridge.nodeKey,
    onFocusChange: bridge.onFocusChange,
    ownerRoot: bridge.ownerRoot,
    resolveScrollTarget: bridge.resolveScrollTarget,
    root: bridge.root,
    shouldCaptureEvent: bridge.shouldCaptureEvent,
    shouldIgnoreMutation: bridge.shouldIgnoreMutation,
  });

/** Private internal registration for `ExternalTextRuntime` (unforgeable). */
export const registerExternalTextSurface = (
  input: Readonly<{
    callbacks: InternalExternalTextCallbacks;
    host: HTMLElement;
    nodeKey?: NodeKey;
    ownerRoot: HTMLElement;
    resolveScrollTarget?: ForeignSurfaceBridge['resolveScrollTarget'];
    root?: Document | ShadowRoot;
  }>
): (() => void) =>
  registerInternalSurface({
    externalText: input.callbacks,
    host: input.host,
    kind: 'external-text',
    nodeKey: input.nodeKey,
    ownerRoot: input.ownerRoot,
    resolveScrollTarget: input.resolveScrollTarget,
    root: input.root,
  });

/** Private internal registration for a physically-contained nested `Editor`. */
export const registerNestedEditorSurface = (
  input: Readonly<{
    host: HTMLElement;
    isComposing?: () => boolean;
    nodeKey?: NodeKey;
    onFocusChange?: ForeignSurfaceBridge['onFocusChange'];
    ownerRoot: HTMLElement;
    resolveScrollTarget?: ForeignSurfaceBridge['resolveScrollTarget'];
    root?: Document | ShadowRoot;
    shouldCaptureEvent?: (event: Event) => boolean;
    undo?: ForeignSurfaceBridge['undo'];
  }>
): (() => void) =>
  registerInternalSurface({
    getUndo: toUndoGetter(input.undo),
    host: input.host,
    isComposing: input.isComposing,
    kind: 'nested-editor',
    nodeKey: input.nodeKey,
    onFocusChange: input.onFocusChange,
    ownerRoot: input.ownerRoot,
    resolveScrollTarget: input.resolveScrollTarget,
    root: input.root,
    shouldCaptureEvent: input.shouldCaptureEvent,
  });

/**
 * Find the nearest registered foreign surface enclosing `target`, walking across
 * Shadow DOM boundaries. When `ownerRoot` is supplied, matches only surfaces
 * owned by that root.
 */
export const findForeignSurfaceRecord = (
  target: EventTarget | null | undefined,
  ownerRoot?: Element | null
): InternalForeignSurfaceRecord | null => {
  let node = target && 'nodeType' in target ? (target as Node) : null;

  while (node) {
    if (node.nodeType === 1) {
      const host = node as HTMLElement;
      const record = SURFACE_BY_HOST.get(host);

      if (
        record &&
        containsShadowAware(record.ownerRoot, host) &&
        (!ownerRoot || record.ownerRoot === ownerRoot)
      ) {
        return record;
      }
      if (ownerRoot && host === ownerRoot) {
        return null;
      }
    }

    node =
      node.parentNode ??
      (node.nodeType === 11 && 'host' in node
        ? (node as ShadowRoot).host
        : null);
  }

  return null;
};

/** Find an unforgeable `'external-text'` surface enclosing `target`. */
export const findExternalTextSurface = (
  target: EventTarget | null | undefined,
  ownerRoot?: Element | null
): InternalForeignSurfaceRecord | null => {
  const record = findForeignSurfaceRecord(target, ownerRoot);

  return record?.kind === 'external-text' ? record : null;
};

/**
 * Whether `node` is a registered (live or recently retired) foreign surface host
 * belonging to `ownerRoot`. Used by `DOMIntegrityObserver` for parent `childList`
 * mount/unmount checks.
 */
export const isForeignSurfaceHostForRoot = (
  ownerRoot: HTMLElement,
  node: Node
): boolean => {
  if (node.nodeType !== 1) return false;

  const element = node as HTMLElement;
  const active = SURFACE_BY_HOST.get(element);

  if (active && active.ownerRoot === ownerRoot) {
    return true;
  }

  return RETIRED_HOSTS_BY_ROOT.get(ownerRoot)?.has(element) === true;
};

/**
 * Whether any connected non-`external-text` foreign surface owned by `ownerRoot`
 * currently reports active IME composition. Kept strictly separate from host
 * `DOMIntegrityObserver` composition so foreign IME never blinds host repair.
 */
export const hasComposingForeignSurfaceForRoot = (
  ownerRoot: Element | null | undefined
): boolean => {
  if (!ownerRoot) return false;
  const surfaces = SURFACES_BY_ROOT.get(ownerRoot as HTMLElement);

  if (!surfaces) return false;

  for (const record of surfaces) {
    if (record.kind === 'external-text') continue;
    if (
      !record.host.isConnected ||
      !containsShadowAware(ownerRoot, record.host)
    ) {
      continue;
    }
    if (record.isComposing?.()) return true;
  }

  return false;
};

export type ResolvedForeignSurfaceScroll = Readonly<{
  host: HTMLElement;
  path?: Path;
  scroll: () => DOMRect | null | void;
}>;

/**
 * Resolve a two-phase scroll target for `target` on `ownerRoot`, using O(1)
 * `nodeKey` lookup first when candidate keys are supplied.
 */
export const resolveForeignSurfaceScrollTarget = (
  ownerRoot: HTMLElement,
  target: Path | Point | Range,
  candidateNodeKeys?: readonly NodeKey[]
): ResolvedForeignSurfaceScroll | null => {
  const tryRecord = (
    record: InternalForeignSurfaceRecord
  ): ResolvedForeignSurfaceScroll | null => {
    if (
      !record.resolveScrollTarget ||
      !record.host.isConnected ||
      !containsShadowAware(ownerRoot, record.host)
    ) {
      return null;
    }

    const resolved = record.resolveScrollTarget(target);

    if (!resolved) return null;

    return {
      host: record.host,
      path: resolved.path,
      scroll: resolved.scroll,
    };
  };

  const hasCandidates = Boolean(
    candidateNodeKeys && candidateNodeKeys.length > 0
  );

  if (hasCandidates && candidateNodeKeys) {
    const keyMap = SURFACES_BY_ROOT_NODE_KEY.get(ownerRoot);

    if (keyMap) {
      for (const key of candidateNodeKeys) {
        const keySet = keyMap.get(key);

        if (!keySet) continue;
        for (const record of keySet) {
          const hit = tryRecord(record);

          if (hit) return hit;
        }
      }
    }
  }

  const surfaces = SURFACES_BY_ROOT.get(ownerRoot);

  if (!surfaces) return null;

  for (const record of surfaces) {
    // When candidate NodeKeys were supplied, keyed surfaces outside that set
    // belong to other blocks and must not be scanned or allowed to hijack scroll.
    if (hasCandidates && record.nodeKey !== undefined) continue;
    const hit = tryRecord(record);

    if (hit) return hit;
  }

  return null;
};
