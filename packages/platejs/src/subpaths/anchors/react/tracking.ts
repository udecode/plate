import {
  type Commit,
  type Descendant,
  type Editor as CoreEditor,
  isElementNode,
  isTextNode,
  mapPoint,
  type Path,
  pathCompare,
  pathStartsWith,
  type Point,
  selectionRoot,
  type Step,
  childrenGet,
} from '../../../core';
import { anchorTrackingHooks } from '../../../react/dom-state';

type Assoc = 'after' | 'before' | 'inward' | 'outward';
type CustomRange = {
  anchor: Point | null;
  readonly association: Assoc;
  readonly deletion: 'drop' | 'nearest' | 'null';
  focus: Point | null;
  released: boolean;
  root?: string;
};
type TrackedEntry = {
  handle: {
    readonly release: () => unknown;
    readonly resolve: (editor?: any) => unknown;
  };
  lastKey: string;
};
type Tracker = {
  anchorDepth: number;
  readonly appliedSteps: WeakSet<readonly Step[]>;
  readonly commitMovedCache: WeakMap<object, readonly unknown[]>;
  readonly customRanges: Set<CustomRange>;
  readonly entries: Set<TrackedEntry>;
  pendingEntry: TrackedEntry | null;
  stepUnsub: (() => void) | null;
};

const TRACKERS = new WeakMap<object, Tracker>();
const ROOTS = new WeakMap<object, CoreEditor>();
const TRACKED_COMMITS = new WeakSet<object>();
const INSTALLED = new WeakSet<object>();

const normalizeRootKey = (root: unknown): string | undefined =>
  typeof root === 'string' && root.length > 0 && root !== 'main'
    ? root
    : undefined;

const isCrossRootMove = (path: Path, step: Step, root?: string): boolean =>
  step.kind === 'moveNode' &&
  step.fromRoot === root &&
  step.fromRoot !== step.toRoot &&
  pathStartsWith(path, step.from);

export const compareAnchorPoints = (a: Point, b: Point): number =>
  pathCompare(a.path, b.path) || a.offset - b.offset;

const clonePt = (p: Point): Point => ({
  offset: p.offset,
  path: p.path.slice(),
});

function nearestLeaf(
  editor: CoreEditor,
  root: string | undefined,
  hint: Path
): Point | null {
  let last: Point | null = null;
  let found: Point | null = null;
  const walk = (nodes: readonly Descendant[], pre: Path) => {
    for (let i = 0; i < nodes.length && !found; i += 1) {
      const n = nodes[i];
      const p = [...pre, i];
      if (isTextNode(n)) {
        last = { offset: n.text.length, path: p };
        if (pathCompare(p, hint) >= 0) found = { offset: 0, path: p };
      } else if (isElementNode(n)) walk(n.children, p);
    }
  };
  walk(childrenGet(editor, root), []);
  return found ?? last;
}

function applySteps(
  st: CustomRange,
  steps: readonly Step[],
  editor: CoreEditor
): void {
  if (st.released || !st.anchor || !st.focus) return;
  const sb: -1 | 1 =
    st.association === 'inward' || st.association === 'after' ? 1 : -1;
  const eb: -1 | 1 =
    st.association === 'inward' || st.association === 'before' ? -1 : 1;
  for (const step of steps) {
    const prevA = st.anchor;
    const prevF = st.focus;
    if (!prevA || !prevF) break;
    const cmp = compareAnchorPoints(prevA, prevF);
    const back = cmp > 0;
    const aCross = isCrossRootMove(prevA.path, step, st.root);
    const fCross = isCrossRootMove(prevF.path, step, st.root);
    let a = mapPoint(prevA, step, st.root, back ? eb : sb);
    let f = mapPoint(prevF, step, st.root, back ? sb : eb);
    if (aCross !== fCross) {
      a = null;
      f = null;
    } else if (aCross && step.kind === 'moveNode') {
      st.root = normalizeRootKey(step.toRoot);
    }
    if ((!a || !f) && st.deletion === 'nearest') {
      a ??= nearestLeaf(editor, st.root, prevA.path);
      f ??= nearestLeaf(editor, st.root, prevF.path);
    }
    const del =
      step.kind === 'joinNodes' ||
      ((step.kind === 'spliceText' || step.kind === 'spliceChildren') &&
        step.removed.length > 0);
    const nc = a && f ? compareAnchorPoints(a, f) : 0;
    if (
      !a ||
      !f ||
      (st.deletion !== 'nearest' &&
        cmp !== 0 &&
        del &&
        (back ? nc <= 0 : nc >= 0))
    ) {
      st.anchor = null;
      st.focus = null;
      return;
    }
    if (!back && nc > 0) f = a;
    else if (back && nc < 0) a = f;
    st.anchor = a;
    st.focus = f;
  }
}

const keyOf = (v: unknown): string => {
  if (v == null) return 'null';
  try {
    return JSON.stringify(v) ?? '';
  } catch {
    return '';
  }
};

const defineSafe = (obj: object, prop: string, value: unknown) => {
  try {
    Object.defineProperty(obj, prop, {
      configurable: true,
      enumerable: true,
      value,
      writable: true,
    });
  } catch {
    // Non-configurable handle or editor instance.
  }
};

const applyCustomRangesForCommit = (
  tracker: Tracker,
  root: CoreEditor,
  commit: Commit
) => {
  if (
    !commit.docChanged ||
    !tracker.customRanges.size ||
    !commit.steps.length ||
    tracker.appliedSteps.has(commit.steps)
  ) {
    return;
  }
  tracker.appliedSteps.add(commit.steps);
  for (const st of tracker.customRanges) {
    applySteps(st, commit.steps, root);
  }
};

export function installAnchorCommitTracking<T extends CoreEditor>(
  target: T,
  rootEditor: CoreEditor
): T {
  const root = ROOTS.get(rootEditor) ?? rootEditor;
  if (target !== root && !INSTALLED.has(root)) {
    installAnchorCommitTracking(root, root);
  }
  ROOTS.set(target, root);
  anchorTrackingHooks.set(root, (view) =>
    installAnchorCommitTracking(view, root)
  );
  if (INSTALLED.has(target)) return target;
  INSTALLED.add(target);

  let tracker = TRACKERS.get(root);
  if (!tracker) {
    tracker = {
      anchorDepth: 0,
      appliedSteps: new WeakSet(),
      commitMovedCache: new WeakMap(),
      customRanges: new Set(),
      entries: new Set(),
      pendingEntry: null,
      stepUnsub: null,
    };
    TRACKERS.set(root, tracker);
  }
  const rawSub = target.subscribeCommit;
  if (target === root && !tracker.stepUnsub && typeof rawSub === 'function') {
    tracker.stepUnsub = rawSub.call(root, (commit) => {
      applyCustomRangesForCommit(tracker, root, commit);
    });
    const rawDestroy = root.destroy;
    if (typeof rawDestroy === 'function') {
      defineSafe(root, 'destroy', () => {
        const unsub = tracker.stepUnsub;
        tracker.stepUnsub = null;
        unsub?.();
        tracker.customRanges.clear();
        tracker.entries.clear();
        rawDestroy.call(root);
      });
    }
  }

  const rawAnchor = (target as { readonly anchor?: (...a: any[]) => any })
    .anchor;
  if (typeof rawAnchor === 'function') {
    defineSafe(target, 'anchor', (...args: any[]) => {
      const [aTarget, aOpts] = args;
      const assoc = aOpts?.association;
      const rawDel = aOpts?.deletion;
      const customAssoc =
        assoc === 'inward' ||
        assoc === 'outward' ||
        assoc === 'before' ||
        assoc === 'after';
      const customDel = rawDel === 'drop' || rawDel === 'null';
      const isOuter = tracker.anchorDepth === 0;
      if (isOuter) tracker.pendingEntry = null;
      tracker.anchorDepth += 1;
      try {
        let handle: any;
        if (
          target === root &&
          aTarget &&
          typeof aTarget === 'object' &&
          'anchor' in aTarget &&
          'focus' in aTarget &&
          (customAssoc || customDel)
        ) {
          const st: CustomRange = {
            anchor: clonePt(aTarget.anchor),
            association: customAssoc ? assoc : 'inward',
            deletion: customDel ? rawDel : 'nearest',
            focus: clonePt(aTarget.focus),
            released: false,
            root: normalizeRootKey(aOpts?.root ?? selectionRoot(aTarget)),
          };
          tracker.customRanges.add(st);
          const formatRange = () => {
            if (st.released || !st.anchor || !st.focus) return null;
            const r = st.root && st.root !== 'main' ? st.root : undefined;
            return {
              anchor: r
                ? { ...clonePt(st.anchor), root: r }
                : clonePt(st.anchor),
              focus: r ? { ...clonePt(st.focus), root: r } : clonePt(st.focus),
            };
          };
          handle = {
            release: () => {
              const finalValue = formatRange();
              st.released = true;
              st.anchor = null;
              st.focus = null;
              tracker.customRanges.delete(st);
              return finalValue;
            },
            resolve: formatRange,
          };
        } else handle = rawAnchor.apply(target, args);

        if (handle && typeof handle.resolve === 'function') {
          if (target === root) {
            const entry: TrackedEntry = {
              handle,
              lastKey: keyOf(handle.resolve(root)),
            };
            tracker.entries.add(entry);
            const origRelease = handle.release;
            if (typeof origRelease === 'function') {
              defineSafe(handle, 'release', () => {
                tracker.entries.delete(entry);
                return origRelease.call(handle);
              });
            }
            if (!isOuter) tracker.pendingEntry = entry;
          } else if (tracker.pendingEntry) {
            tracker.pendingEntry.handle = handle;
            tracker.pendingEntry.lastKey = keyOf(handle.resolve(root));
          }
        }
        return handle;
      } finally {
        tracker.anchorDepth -= 1;
        if (isOuter) tracker.pendingEntry = null;
      }
    });
  }

  if (typeof rawSub === 'function') {
    const wrappedSub: CoreEditor['subscribeCommit'] = (listener, options) =>
      rawSub.call(
        target,
        (commit) => {
          if (TRACKED_COMMITS.has(commit)) {
            listener(commit);
            return;
          }
          applyCustomRangesForCommit(tracker, root, commit);
          let moved = tracker.commitMovedCache.get(commit);
          if (!moved) {
            const next: unknown[] = [];
            if (commit.docChanged && tracker.entries.size) {
              for (const entry of tracker.entries) {
                const k = keyOf(entry.handle.resolve(root));
                if (k !== entry.lastKey) {
                  entry.lastKey = k;
                  next.push(entry.handle);
                }
              }
            }
            tracker.commitMovedCache.set(commit, (moved = next));
          }
          const nextCommit = {
            ...commit,
            changed: {
              ...(commit.changed as Record<string, unknown> | undefined),
              anchors: () => moved,
            } as unknown as typeof commit.changed,
          };
          TRACKED_COMMITS.add(nextCommit);
          listener(nextCommit);
        },
        options
      );
    defineSafe(target, 'subscribeCommit', wrappedSub);
  }

  return target;
}
