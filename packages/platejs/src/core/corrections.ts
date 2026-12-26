import { pathEquals, sameValue } from './clone';
import * as CP from './commit-pipeline';
import type { Editor } from './editor-types';
import type { CorrectionEntry } from './facets';
import { advanceTarget } from './step-mapping';
import { getNodeAtDoc } from './steps';
import type { TxDraft } from './tx-types';
import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  type Path,
  type Step,
} from './types';

type ScopedPath = [path: Path, root: string | undefined];
type DirtyTarget = [path: Path, root: string | undefined, subtree: boolean];

function collectDirtyTargets(
  steps: readonly Step[],
  start: number,
  end: number
): DirtyTarget[] {
  const dirty: DirtyTarget[] = [];
  const add = (p: Path, r: string | undefined, sub = false) =>
    dirty.push([p, r, sub]);
  const addNbrs = (idx: number, right: number, r: string | undefined) => {
    if (idx > 0) add([idx - 1], r);
    add([right], r);
  };
  for (let i = start; i < end; i++) {
    const s = steps[i];
    if (!CP.isMeaningfulDocStep(s)) continue;
    if (s.kind === 'moveNode') {
      if (s.from.length > 1) add(s.from.slice(0, -1), s.fromRoot);
      else if (s.from.length === 1) {
        addNbrs(s.from[0], s.from[0] + 1, s.fromRoot);
      }
    }
    const movedSub = CP.mapDirtyTargetsAcrossStep(dirty, s);
    const k = s.kind;
    if (k === 'spliceText' || k === 'setLeafMarks') add(s.path, s.root);
    else if (k === 'setProps') {
      add(s.path, s.root, !sameValue(s.prev.type, s.next.type));
    } else if (k === 'spliceChildren') {
      if (s.path.length) add(s.path, s.root);
      else if (s.removed.length || s.insert.length) {
        addNbrs(s.index, s.index + s.insert.length, s.root);
      }
      for (let j = 0; j < s.insert.length; j++) {
        add([...s.path, s.index + j], s.root, true);
      }
    } else if (k === 'splitNode') {
      add(s.path, s.root);
      add(
        CP.nextSiblingPath(s.path),
        s.root,
        Boolean(s.props && 'type' in s.props)
      );
    } else if (k === 'joinNodes') {
      add(
        [...s.path.slice(0, -1), Math.max(0, (s.path.at(-1) ?? 1) - 1)],
        s.root,
        true
      );
    } else if (k === 'moveNode') {
      const movedP =
        s.fromRoot !== s.toRoot ||
        !pathEquals(s.from.slice(0, -1), s.to.slice(0, -1));
      add(s.to, s.toRoot, movedSub || movedP);
      if (s.to.length === 1) addNbrs(s.to[0], s.to[0] + 1, s.toRoot);
    } else if (k === 'rootOp' && s.op === 'create') add([], s.root, true);
  }
  return dirty;
}
function buildQueue(
  doc: DocumentValue,
  targets: readonly DirtyTarget[],
  limit: number
): Array<ScopedPath | null> {
  const queue: Array<ScopedPath | null> = [];
  const queued = new Set<string>();
  const enqueue = (p: Path, r: string | undefined) => {
    if (queue.length >= limit || !p.length) return;
    const k = CP.scopedPathKey(r, p);
    if (!queued.has(k)) {
      queued.add(k);
      queue.push([p, r]);
    }
  };
  const walk = (n: Descendant, p: Path, r: string | undefined) => {
    if (queue.length >= limit) return;
    enqueue(p, r);
    if (isElementNode(n)) {
      for (let i = 0; i < n.children.length && queue.length < limit; i++) {
        walk(n.children[i], [...p, i], r);
      }
    }
  };
  for (const [p, r, sub] of targets) {
    if (queue.length >= limit) break;
    if (!p.length) {
      if (sub) {
        const list = CP.getDocRootNodes(doc, r);
        for (let i = 0; i < list.length && queue.length < limit; i++) {
          walk(list[i], [i], r);
        }
      }
      continue;
    }
    for (let len = 1; len < p.length; len++) enqueue(p.slice(0, len), r);
    const n = getNodeAtDoc(doc, p, r);
    if (n) {
      if (sub) walk(n, p, r);
      else enqueue(p, r);
    }
  }
  return queue;
}
function advanceQueue(
  steps: readonly Step[],
  from: number,
  q: number,
  queue: Array<ScopedPath | null>,
  visited: ScopedPath[],
  visitedKeys: Set<string>
) {
  for (let s = from; s < steps.length; s++) {
    const st = steps[s];
    for (let v = visited.length - 1; v >= 0; v--) {
      if (!advanceTarget(visited[v], st)) visited.splice(v, 1);
    }
    for (let r = q; r < queue.length; r++) {
      const it = queue[r];
      if (it && !advanceTarget(it, st)) queue[r] = null;
    }
    if (st.kind === 'splitNode') {
      queue.push([CP.nextSiblingPath(st.path), st.root]);
    } else if (st.kind === 'spliceChildren') {
      for (let j = 0; j < st.insert.length; j++) {
        queue.push([[...st.path, st.index + j], st.root]);
      }
    }
  }
  visitedKeys.clear();
  for (const [vp, vr] of visited) visitedKeys.add(CP.scopedPathKey(vr, vp));
}
export function runCorrections(
  runner: TxDraft,
  editor: Editor,
  corrections: readonly CorrectionEntry[],
  forceFullRepair = false
): void {
  const steps = runner.recordedSteps;
  const hasMeaningful = (from: number) =>
    steps.slice(from).some(CP.isMeaningfulDocStep);
  if (!corrections.length || (!forceFullRepair && !hasMeaningful(0))) return;
  const MAX_VISITS = 4096;
  let dirtyStart = 0;
  for (let pass = 0; pass < 32; pass++) {
    const beforePass = steps.length;
    const dirty: DirtyTarget[] =
      pass === 0 && forceFullRepair
        ? [
            [[], undefined, true],
            ...Object.keys(runner.curValue.roots ?? {}).map(
              (r): DirtyTarget => [[], r, true]
            ),
          ]
        : collectDirtyTargets(steps, dirtyStart, beforePass);
    dirtyStart = beforePass;
    for (const entry of corrections) {
      const beforeEntry = steps.length;
      if (dirty.length) {
        const queue = buildQueue(runner.curValue, dirty, MAX_VISITS);
        const visited: ScopedPath[] = [];
        const visitedKeys = new Set<string>();
        let cursor = steps.length;
        for (
          let q = 0, visits = 0;
          q < queue.length && visits < MAX_VISITS;
          q++
        ) {
          if (steps.length > cursor) {
            advanceQueue(steps, cursor, q, queue, visited, visitedKeys);
            cursor = steps.length;
          }
          const cur = queue[q];
          if (!cur) continue;
          const [p, r] = cur;
          const key = CP.scopedPathKey(r, p);
          if (visitedKeys.has(key)) continue;
          const live = getNodeAtDoc(runner.curValue, p, r);
          if (!live) continue;
          visitedKeys.add(key);
          visited.push(cur);
          visits += 1;
          entry.correct({
            editor,
            entry: [live, p],
            node: live,
            path: p,
            ...(r !== undefined && { root: r }),
            tx: runner.txHandle,
          });
        }
      }
      if (steps.length > beforeEntry && dirty.length) {
        for (let s = beforeEntry; s < steps.length; s++) {
          const st = steps[s];
          if (
            CP.isMeaningfulDocStep(st) &&
            CP.mapDirtyTargetsAcrossStep(dirty, st) &&
            st.kind === 'moveNode'
          ) {
            dirty.push([st.to, st.toRoot, true]);
          }
        }
      }
    }
    if (!hasMeaningful(beforePass)) break;
  }
}
