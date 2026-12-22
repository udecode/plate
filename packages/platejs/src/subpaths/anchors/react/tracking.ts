import {
  type Descendant,
  type Editor as CoreEditor,
  isElementNode,
  isTextNode,
  mapPath,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type Step,
} from '../../../core';

type Assoc = 'after' | 'before' | 'inward' | 'outward';
type CustomRange = {
  anchor: Point | null;
  readonly association: Assoc;
  readonly deletion: 'drop' | 'nearest' | 'null';
  focus: Point | null;
  released: boolean;
  readonly root?: string;
};
type TrackedEntry = {
  readonly handle: {
    readonly release: () => void;
    readonly resolve: (editor?: any) => unknown;
  };
  lastKey: string;
};
type Tracker = {
  readonly commitMovedCache: WeakMap<object, readonly unknown[]>;
  readonly customRanges: Set<CustomRange>;
  readonly entries: Set<TrackedEntry>;
  stepSubInstalled: boolean;
};

const TRACKERS = new WeakMap<object, Tracker>();
const ROOTS = new WeakMap<object, CoreEditor>();
const TRACKED_COMMITS = new WeakSet<object>();
const INSTALLED = new WeakSet<object>();

export function compareAnchorPoints(a: Point, b: Point): number {
  return pathCompare(a.path, b.path) || a.offset - b.offset;
}

function mapPtBias(
  pt: Point,
  step: Step,
  root: string | undefined,
  bias: 'after' | 'before'
): Point | null {
  const same =
    'path' in step &&
    step.root === root &&
    Array.isArray(step.path) &&
    pathEquals(pt.path, step.path);
  if (step.kind === 'spliceText' && same) {
    if (!Number.isSafeInteger(step.offset) || step.offset < 0) return pt;
    const rem = step.removed.length;
    const ins = step.insert.length;
    const off = pt.offset;
    const next =
      off < step.offset
        ? off
        : !rem && off === step.offset
          ? bias === 'after'
            ? off + ins
            : off
          : off >= step.offset + rem
            ? off - rem + ins
            : bias === 'before'
              ? step.offset
              : step.offset + ins;
    return next === off ? pt : { offset: next, path: pt.path };
  }
  if (step.kind === 'splitNode' && same) {
    if (!Number.isSafeInteger(step.position) || step.position < 0) return pt;
    if (
      bias === 'after' ? pt.offset >= step.position : pt.offset > step.position
    ) {
      const p = pt.path.slice();
      p[p.length - 1] += 1;
      return { offset: pt.offset - step.position, path: p };
    }
    return pt;
  }
  if (step.kind === 'joinNodes' && same) {
    if (!Number.isSafeInteger(step.position) || step.position < 0) return pt;
    const p = pt.path.slice();
    p[p.length - 1] -= 1;
    return { offset: pt.offset + step.position, path: p };
  }
  const nextPath = mapPath(pt.path, step, root);
  return !nextPath
    ? null
    : nextPath === pt.path
      ? pt
      : { offset: pt.offset, path: nextPath };
}

function nearestLeaf(
  editor: CoreEditor,
  root: string | undefined,
  hint: Path
): Point | null {
  let last: Point | null = null;
  let found: Point | null = null;
  const walk = (nodes: readonly Descendant[], prefix: Path) => {
    for (let i = 0; i < nodes.length && !found; i += 1) {
      const n = nodes[i];
      const p = [...prefix, i];
      if (isTextNode(n)) {
        last = { offset: n.text.length, path: p };
        if (pathCompare(p, hint) >= 0) found = { offset: 0, path: p };
      } else if (isElementNode(n)) walk(n.children, p);
    }
  };
  walk(editor.read.children(root), []);
  return found ?? last;
}

function applySteps(
  st: CustomRange,
  steps: readonly Step[],
  editor: CoreEditor
): void {
  if (st.released || !st.anchor || !st.focus) return;
  const sb: 'after' | 'before' =
    st.association === 'inward' || st.association === 'after'
      ? 'after'
      : 'before';
  const eb: 'after' | 'before' =
    st.association === 'inward' || st.association === 'before'
      ? 'before'
      : 'after';
  for (const step of steps) {
    if (!st.anchor || !st.focus) break;
    const prevA = st.anchor;
    const prevF = st.focus;
    const cmp = compareAnchorPoints(prevA, prevF);
    const back = cmp > 0;
    const del =
      (step.kind === 'spliceText' && step.removed.length > 0) ||
      (step.kind === 'spliceChildren' && step.removed.length > 0) ||
      step.kind === 'joinNodes';
    let a = mapPtBias(prevA, step, st.root, back ? eb : sb);
    let f = mapPtBias(prevF, step, st.root, back ? sb : eb);
    if ((!a || !f) && st.deletion === 'nearest') {
      a ??= nearestLeaf(editor, st.root, prevA.path);
      f ??= nearestLeaf(editor, st.root, prevF.path);
    }
    if (!a || !f) {
      st.anchor = null;
      st.focus = null;
      return;
    }
    const nc = compareAnchorPoints(a, f);
    if (
      st.deletion !== 'nearest' &&
      cmp !== 0 &&
      del &&
      (back ? nc <= 0 : nc >= 0)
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

function keyOf(v: unknown): string {
  if (v == null) return 'null';
  if (typeof v === 'object') {
    const o = v as Record<string, any>;
    if (Array.isArray(o.anchor?.path) && Array.isArray(o.focus?.path)) {
      return `R:${o.anchor.path.join('.')}:${o.anchor.offset ?? 0}-${o.focus.path.join('.')}:${o.focus.offset ?? 0}`;
    }
    if (Array.isArray(o.path) && typeof o.offset === 'number') {
      return `P:${o.path.join('.')}:${o.offset}`;
    }
  }
  try {
    return JSON.stringify(v) ?? '';
  } catch {
    return '';
  }
}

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

export function installAnchorCommitTracking<T extends CoreEditor>(
  target: T,
  rootEditor: CoreEditor
): T {
  const root = ROOTS.get(rootEditor) ?? rootEditor;
  if (target !== root && !INSTALLED.has(root)) {
    installAnchorCommitTracking(root, root);
  }
  ROOTS.set(target, root);
  if (INSTALLED.has(target)) return target;
  INSTALLED.add(target);

  let tracker = TRACKERS.get(root);
  if (!tracker) {
    tracker = {
      commitMovedCache: new WeakMap(),
      customRanges: new Set(),
      entries: new Set(),
      stepSubInstalled: false,
    };
    TRACKERS.set(root, tracker);
  }
  if (!tracker.stepSubInstalled && typeof root.subscribeCommit === 'function') {
    tracker.stepSubInstalled = true;
    root.subscribeCommit((commit) => {
      if (
        commit.docChanged &&
        tracker.customRanges.size > 0 &&
        commit.steps.length > 0
      ) {
        for (const st of tracker.customRanges) {
          applySteps(st, commit.steps, root);
        }
      }
    });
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
          anchor: {
            offset: aTarget.anchor.offset,
            path: aTarget.anchor.path.slice(),
          },
          association: customAssoc ? assoc : 'inward',
          deletion: customDel ? rawDel : 'nearest',
          focus: {
            offset: aTarget.focus.offset,
            path: aTarget.focus.path.slice(),
          },
          released: false,
          root: aTarget.root,
        };
        tracker.customRanges.add(st);
        handle = {
          release: () => {
            st.released = true;
            st.anchor = null;
            st.focus = null;
            tracker.customRanges.delete(st);
          },
          resolve: () =>
            st.released || !st.anchor || !st.focus
              ? null
              : {
                  anchor: {
                    offset: st.anchor.offset,
                    path: st.anchor.path.slice(),
                  },
                  focus: {
                    offset: st.focus.offset,
                    path: st.focus.path.slice(),
                  },
                },
        };
      } else handle = rawAnchor.apply(target, args);

      if (handle && typeof handle.resolve === 'function') {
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
      }
      return handle;
    });
  }

  const rawSub = target.subscribeCommit;
  if (typeof rawSub === 'function') {
    const wrappedSub: CoreEditor['subscribeCommit'] = (listener, options) =>
      rawSub.call(
        target,
        (commit) => {
          if (TRACKED_COMMITS.has(commit)) {
            listener(commit);
            return;
          }
          let moved = tracker.commitMovedCache.get(commit);
          if (!moved) {
            const next: unknown[] = [];
            if (commit.docChanged && tracker.entries.size > 0) {
              for (const entry of tracker.entries) {
                const k = keyOf(entry.handle.resolve(root));
                if (k !== entry.lastKey) {
                  entry.lastKey = k;
                  next.push(entry.handle);
                }
              }
            }
            moved = next;
            tracker.commitMovedCache.set(commit, moved);
          }
          const resolved = moved;
          const nextCommit = {
            ...commit,
            changed: {
              ...(commit.changed as Record<string, unknown> | undefined),
              anchors: () => resolved,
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
