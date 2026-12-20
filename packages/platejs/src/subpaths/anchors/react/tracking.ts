import {
  type Point,
  type Editor as CoreEditor,
  pathCompare,
  type Step,
  pathEquals,
  mapPath,
  type Path,
  type Descendant,
  isTextNode,
  isElementNode,
} from '../../../core';

type AnchorAssociation = 'after' | 'before' | 'inward' | 'outward';

interface CustomRangeAnchorState {
  anchor: Point | null;
  readonly association: AnchorAssociation;
  readonly deletion: 'drop' | 'nearest' | 'null';
  focus: Point | null;
  released: boolean;
  readonly root?: string;
}

interface TrackedAnchorEntry {
  readonly handle: {
    readonly release: () => void;
    readonly resolve: (editor?: any) => unknown;
  };
  lastKey: string;
}

interface AnchorCommitTracker {
  readonly commitMovedCache: WeakMap<object, readonly unknown[]>;
  readonly customRanges: Set<CustomRangeAnchorState>;
  readonly entries: Set<TrackedAnchorEntry>;
  stepSubInstalled: boolean;
}

const ANCHOR_COMMIT_TRACKERS = new WeakMap<object, AnchorCommitTracker>();

const ANCHOR_ROOT_EDITORS = new WeakMap<object, CoreEditor>();

const ANCHOR_TRACKED_COMMITS = new WeakSet<object>();

const ANCHOR_TRACKING_INSTALLED = new WeakSet<object>();

export function compareAnchorPoints(a: Point, b: Point): number {
  const cmp = pathCompare(a.path, b.path);
  return cmp !== 0 ? cmp : a.offset - b.offset;
}

function mapAnchorPointWithBias(
  point: Point,
  step: Step,
  root: string | undefined,
  bias: 'after' | 'before'
): Point | null {
  if (step.kind === 'spliceText') {
    if (step.root !== root || !pathEquals(point.path, step.path)) return point;
    if (!Number.isSafeInteger(step.offset) || step.offset < 0) return point;
    const remLen = step.removed.length;
    const insLen = step.insert.length;
    if (point.offset < step.offset) return point;
    if (remLen === 0 && point.offset === step.offset) {
      return bias === 'after' && insLen > 0
        ? { offset: point.offset + insLen, path: point.path }
        : point;
    }
    if (point.offset >= step.offset + remLen) {
      const nextOffset = point.offset - remLen + insLen;
      return nextOffset === point.offset
        ? point
        : { offset: nextOffset, path: point.path };
    }
    const nextOffset = bias === 'before' ? step.offset : step.offset + insLen;
    return nextOffset === point.offset
      ? point
      : { offset: nextOffset, path: point.path };
  }

  if (
    step.kind === 'splitNode' &&
    step.root === root &&
    pathEquals(point.path, step.path)
  ) {
    if (!Number.isSafeInteger(step.position) || step.position < 0) return point;
    if (
      bias === 'after'
        ? point.offset >= step.position
        : point.offset > step.position
    ) {
      const nextPath = point.path.slice();
      nextPath[nextPath.length - 1] += 1;
      return { offset: point.offset - step.position, path: nextPath };
    }
    return point;
  }

  if (
    step.kind === 'joinNodes' &&
    step.root === root &&
    pathEquals(point.path, step.path)
  ) {
    if (!Number.isSafeInteger(step.position) || step.position < 0) return point;
    const nextPath = point.path.slice();
    nextPath[nextPath.length - 1] -= 1;
    return { offset: point.offset + step.position, path: nextPath };
  }

  const nextPath = mapPath(point.path, step, root);
  if (!nextPath) return null;
  if (nextPath === point.path) return point;
  return { offset: point.offset, path: nextPath };
}

function findNearestLeafPoint(
  editor: CoreEditor,
  root: string | undefined,
  hintPath: Path
): Point | null {
  const leaves: Array<{ readonly len: number; readonly path: Path }> = [];
  const walk = (nodes: readonly Descendant[], prefix: Path) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      const p = [...prefix, i];
      if (isTextNode(n)) leaves.push({ len: n.text.length, path: p });
      else if (isElementNode(n)) walk(n.children, p);
    }
  };
  walk(editor.read.children(root), []);
  if (leaves.length === 0) return null;
  for (const leaf of leaves) {
    if (pathCompare(leaf.path, hintPath) >= 0) {
      return { offset: 0, path: leaf.path };
    }
  }
  const last = leaves.at(-1) ?? leaves[0];
  return { offset: last.len, path: last.path };
}

function applyStepsToCustomRangeAnchor(
  state: CustomRangeAnchorState,
  steps: readonly Step[],
  editor: CoreEditor
): void {
  if (state.released || !state.anchor || !state.focus) return;
  for (const step of steps) {
    if (!state.anchor || !state.focus) break;
    const prevAnchor = state.anchor;
    const prevFocus = state.focus;
    const prevCmp = compareAnchorPoints(prevAnchor, prevFocus);
    const wasExpanded = prevCmp !== 0;
    const backward = prevCmp > 0;
    const isDeletingStep =
      (step.kind === 'spliceText' && step.removed.length > 0) ||
      (step.kind === 'spliceChildren' && step.removed.length > 0) ||
      step.kind === 'joinNodes';
    const startBias: 'after' | 'before' =
      state.association === 'inward' || state.association === 'after'
        ? 'after'
        : 'before';
    const endBias: 'after' | 'before' =
      state.association === 'inward' || state.association === 'before'
        ? 'before'
        : 'after';
    const anchorBias = backward ? endBias : startBias;
    const focusBias = backward ? startBias : endBias;
    let nextAnchor = mapAnchorPointWithBias(
      prevAnchor,
      step,
      state.root,
      anchorBias
    );
    let nextFocus = mapAnchorPointWithBias(
      prevFocus,
      step,
      state.root,
      focusBias
    );
    if ((!nextAnchor || !nextFocus) && state.deletion === 'nearest') {
      if (!nextAnchor) {
        nextAnchor = findNearestLeafPoint(editor, state.root, prevAnchor.path);
      }
      if (!nextFocus) {
        nextFocus = findNearestLeafPoint(editor, state.root, prevFocus.path);
      }
    }
    if (!nextAnchor || !nextFocus) {
      state.anchor = null;
      state.focus = null;
      return;
    }
    const nextCmp = compareAnchorPoints(nextAnchor, nextFocus);
    if (
      (state.deletion === 'drop' || state.deletion === 'null') &&
      wasExpanded &&
      isDeletingStep &&
      ((!backward && nextCmp >= 0) || (backward && nextCmp <= 0))
    ) {
      state.anchor = null;
      state.focus = null;
      return;
    }
    if (!backward && nextCmp > 0) {
      nextFocus = nextAnchor;
    } else if (backward && nextCmp < 0) {
      nextAnchor = nextFocus;
    }
    state.anchor = nextAnchor;
    state.focus = nextFocus;
  }
}

function serializeAnchorResolvedValue(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (
      obj.anchor &&
      typeof obj.anchor === 'object' &&
      obj.focus &&
      typeof obj.focus === 'object'
    ) {
      const a = obj.anchor as {
        readonly offset?: number;
        readonly path?: readonly number[];
      };
      const f = obj.focus as {
        readonly offset?: number;
        readonly path?: readonly number[];
      };
      if (Array.isArray(a.path) && Array.isArray(f.path)) {
        return `R:${a.path.join('.')}:${a.offset ?? 0}-${f.path.join('.')}:${f.offset ?? 0}`;
      }
    }
    if (Array.isArray(obj.path) && typeof obj.offset === 'number') {
      return `P:${(obj.path as readonly number[]).join('.')}:${obj.offset}`;
    }
  }
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      typeof value === 'bigint' ||
      typeof value === 'symbol'
      ? String(value)
      : Object.prototype.toString.call(value);
  }
}

function getOrCreateAnchorTracker(rootEditor: CoreEditor): AnchorCommitTracker {
  let tracker = ANCHOR_COMMIT_TRACKERS.get(rootEditor);
  if (!tracker) {
    tracker = {
      commitMovedCache: new WeakMap(),
      customRanges: new Set(),
      entries: new Set(),
      stepSubInstalled: false,
    };
    ANCHOR_COMMIT_TRACKERS.set(rootEditor, tracker);
  }
  if (
    !tracker.stepSubInstalled &&
    typeof rootEditor.subscribeCommit === 'function'
  ) {
    tracker.stepSubInstalled = true;
    rootEditor.subscribeCommit((commit) => {
      if (
        commit.docChanged &&
        tracker.customRanges.size > 0 &&
        commit.steps.length > 0
      ) {
        for (const state of tracker.customRanges) {
          applyStepsToCustomRangeAnchor(state, commit.steps, rootEditor);
        }
      }
    });
  }
  return tracker;
}

export function installAnchorCommitTracking<T extends CoreEditor>(
  target: T,
  rootEditor: CoreEditor
): T {
  const canonicalRoot = ANCHOR_ROOT_EDITORS.get(rootEditor) ?? rootEditor;
  if (
    target !== canonicalRoot &&
    !ANCHOR_TRACKING_INSTALLED.has(canonicalRoot)
  ) {
    installAnchorCommitTracking(canonicalRoot, canonicalRoot);
  }
  ANCHOR_ROOT_EDITORS.set(target, canonicalRoot);
  if (ANCHOR_TRACKING_INSTALLED.has(target)) return target;
  ANCHOR_TRACKING_INSTALLED.add(target);

  const tracker = getOrCreateAnchorTracker(canonicalRoot);
  const rawAnchor = (target as { readonly anchor?: (...args: any[]) => any })
    .anchor;
  if (typeof rawAnchor === 'function') {
    const wrappedAnchor = (...args: any[]) => {
      const [anchorTarget, anchorOpts] = args;
      const assoc =
        anchorOpts && typeof anchorOpts === 'object'
          ? (anchorOpts as { readonly association?: unknown }).association
          : undefined;
      const rawDeletion =
        anchorOpts && typeof anchorOpts === 'object'
          ? (anchorOpts as { readonly deletion?: unknown }).deletion
          : undefined;
      const hasCustomAssoc =
        assoc === 'inward' ||
        assoc === 'outward' ||
        assoc === 'before' ||
        assoc === 'after';
      const hasDropDeletion = rawDeletion === 'drop' || rawDeletion === 'null';
      const isCustomRange =
        target === canonicalRoot &&
        anchorTarget &&
        typeof anchorTarget === 'object' &&
        'anchor' in anchorTarget &&
        'focus' in anchorTarget &&
        (hasCustomAssoc || hasDropDeletion);
      let handle: any;
      if (isCustomRange) {
        const rangeObj = anchorTarget as {
          readonly anchor: Point;
          readonly focus: Point;
          readonly root?: string;
        };
        const deletion: CustomRangeAnchorState['deletion'] =
          rawDeletion === 'drop' || rawDeletion === 'null'
            ? rawDeletion
            : 'nearest';
        const resolvedAssoc: AnchorAssociation = hasCustomAssoc
          ? assoc
          : 'inward';
        const state: CustomRangeAnchorState = {
          anchor: {
            offset: rangeObj.anchor.offset,
            path: rangeObj.anchor.path.slice(),
          },
          association: resolvedAssoc,
          deletion,
          focus: {
            offset: rangeObj.focus.offset,
            path: rangeObj.focus.path.slice(),
          },
          released: false,
          root: rangeObj.root,
        };
        tracker.customRanges.add(state);
        handle = {
          release: () => {
            state.released = true;
            state.anchor = null;
            state.focus = null;
            tracker.customRanges.delete(state);
          },
          resolve: () =>
            state.released || !state.anchor || !state.focus
              ? null
              : {
                  anchor: {
                    offset: state.anchor.offset,
                    path: state.anchor.path.slice(),
                  },
                  focus: {
                    offset: state.focus.offset,
                    path: state.focus.path.slice(),
                  },
                },
        };
      } else {
        handle = rawAnchor.apply(target, args);
      }
      if (
        handle &&
        typeof handle === 'object' &&
        typeof handle.resolve === 'function'
      ) {
        const entry: TrackedAnchorEntry = {
          handle,
          lastKey: serializeAnchorResolvedValue(handle.resolve(canonicalRoot)),
        };
        tracker.entries.add(entry);
        const origRelease = handle.release;
        if (typeof origRelease === 'function') {
          try {
            Object.defineProperty(handle, 'release', {
              configurable: true,
              enumerable: true,
              value: () => {
                tracker.entries.delete(entry);
                return origRelease.call(handle);
              },
              writable: true,
            });
          } catch {
            // Non-configurable handle; entry will simply stay constant after release.
          }
        }
      }
      return handle;
    };
    try {
      Object.defineProperty(target, 'anchor', {
        configurable: true,
        enumerable: true,
        value: wrappedAnchor,
        writable: true,
      });
    } catch {
      // Ignore non-configurable editor instances.
    }
  }

  const rawSubscribeCommit = target.subscribeCommit;
  if (typeof rawSubscribeCommit === 'function') {
    const wrappedSubscribeCommit: CoreEditor['subscribeCommit'] = (
      listener,
      options
    ) =>
      rawSubscribeCommit.call(
        target,
        (commit) => {
          if (ANCHOR_TRACKED_COMMITS.has(commit)) {
            listener(commit);
            return;
          }
          const changed = commit.changed as
            | (Record<string, unknown> & { readonly anchors?: unknown })
            | undefined;
          let moved = tracker.commitMovedCache.get(commit);
          if (!moved) {
            const nextMoved: unknown[] = [];
            if (commit.docChanged && tracker.entries.size > 0) {
              for (const entry of tracker.entries) {
                const nextKey = serializeAnchorResolvedValue(
                  entry.handle.resolve(canonicalRoot)
                );
                if (nextKey !== entry.lastKey) {
                  entry.lastKey = nextKey;
                  nextMoved.push(entry.handle);
                }
              }
            }
            moved = nextMoved;
            tracker.commitMovedCache.set(commit, moved);
          }
          const resolvedMoved = moved;
          const nextChanged = changed
            ? { ...changed, anchors: () => resolvedMoved }
            : { anchors: () => resolvedMoved };
          const nextCommit = {
            ...commit,
            changed: nextChanged as unknown as typeof commit.changed,
          };
          ANCHOR_TRACKED_COMMITS.add(nextCommit);
          listener(nextCommit);
        },
        options
      );
    try {
      Object.defineProperty(target, 'subscribeCommit', {
        configurable: true,
        enumerable: true,
        value: wrappedSubscribeCommit,
        writable: true,
      });
    } catch {
      // Ignore non-configurable editor instances.
    }
  }

  return target;
}
