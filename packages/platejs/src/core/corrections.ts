import { pathEquals, sameValue } from './clone';
import {
  getDocRootNodes,
  isMeaningfulDocStep,
  mapDirtyTargetsAcrossStep,
  nextSiblingPath,
} from './commit-pipeline';
import type { Editor } from './editor-types';
import type { CorrectionEntry } from './facets';
import { type CompiledSchema, findElement } from './schema';
import { advanceTarget } from './step-mapping';
import { getNodeAtDoc } from './steps';
import type { TxDraft } from './tx-types';
import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  type Path,
  type Step,
} from './types';

type ScopedPath = [path: Path, root: string | undefined];
type DirtyTarget = [path: Path, root: string | undefined, subtree: boolean];

function collectDirtyTargetsFromSteps(
  steps: readonly Step[],
  startIndex: number,
  endIndex: number,
  forCorrections: boolean
): DirtyTarget[] {
  const dirty: DirtyTarget[] = [];
  const add = (path: Path, root: string | undefined, subtree = false) =>
    dirty.push([path, root, subtree]);
  const addNeighbors = (
    idx: number,
    right: number,
    root: string | undefined
  ) => {
    if (idx > 0) add([idx - 1], root);
    add([right], root);
  };
  for (let i = startIndex; i < endIndex; i++) {
    const s = steps[i];
    if (forCorrections && !isMeaningfulDocStep(s)) continue;
    if (forCorrections && s.kind === 'moveNode') {
      if (s.from.length > 1) add(s.from.slice(0, -1), s.fromRoot);
      else if (s.from.length === 1) {
        addNeighbors(s.from[0], s.from[0] + 1, s.fromRoot);
      }
    }
    const movedSub = mapDirtyTargetsAcrossStep(dirty, s);
    switch (s.kind) {
      case 'spliceText':
      case 'setLeafMarks': {
        if (forCorrections) add(s.path, s.root);
        break;
      }
      case 'setProps': {
        add(
          s.path,
          s.root,
          forCorrections && !sameValue(s.prev.type, s.next.type)
        );
        break;
      }
      case 'spliceChildren': {
        if (forCorrections) {
          if (s.path.length) add(s.path, s.root);
          else if (s.removed.length || s.insert.length) {
            addNeighbors(s.index, s.index + s.insert.length, s.root);
          }
        }
        for (let j = 0; j < s.insert.length; j++) {
          add([...s.path, s.index + j], s.root, true);
        }
        break;
      }
      case 'splitNode': {
        if (forCorrections) add(s.path, s.root);
        add(
          nextSiblingPath(s.path),
          s.root,
          forCorrections && Boolean(s.props && 'type' in s.props)
        );
        break;
      }
      case 'joinNodes': {
        if (forCorrections) {
          add(
            [...s.path.slice(0, -1), Math.max(0, (s.path.at(-1) ?? 1) - 1)],
            s.root,
            true
          );
        }
        break;
      }
      case 'moveNode': {
        const movedParent =
          forCorrections &&
          (s.fromRoot !== s.toRoot ||
            !pathEquals(s.from.slice(0, -1), s.to.slice(0, -1)));
        if (forCorrections || s.fromRoot !== s.toRoot || movedSub) {
          add(s.to, s.toRoot, forCorrections ? movedSub || movedParent : true);
          if (forCorrections && s.to.length === 1) {
            addNeighbors(s.to[0], s.to[0] + 1, s.toRoot);
          }
        }
        break;
      }
      case 'rootOp': {
        if (s.op === 'create') add([], s.root, true);
        break;
      }
      default: {
        break;
      }
    }
  }
  return dirty;
}

export function validateStepsSchemaProps(
  steps: readonly Step[],
  afterValue: DocumentValue,
  schema: CompiledSchema,
  report?: (property: string) => void
): boolean {
  if (!schema.hasPropertyValidators || !schema.validateNodeProps) return true;
  const validator = schema.validateNodeProps;
  const seen = new Set<ElementNode>();
  const invalid = (node: ElementNode) =>
    seen.has(node)
      ? null
      : (seen.add(node), validator(node, report) ? null : node);
  for (const [path, root, subtree] of collectDirtyTargetsFromSteps(
    steps,
    0,
    steps.length,
    false
  )) {
    if (!path.length) {
      if (findElement(getDocRootNodes(afterValue, root), invalid)) return false;
    } else {
      const node = getNodeAtDoc(afterValue, path, root);
      if (
        isElementNode(node) &&
        (invalid(node) || (subtree && findElement(node.children, invalid)))
      ) {
        return false;
      }
    }
  }
  return true;
}

const dirtyPathKey = (root: string | undefined, path: Path) =>
  `${root ?? ''}:${path.join(',')}`;

function buildCorrectionQueue(
  docValue: DocumentValue,
  targets: readonly DirtyTarget[],
  limit: number
): Array<ScopedPath | null> {
  const queue: Array<ScopedPath | null> = [];
  const queued = new Set<string>();
  const enqueue = (path: Path, root: string | undefined) => {
    if (queue.length >= limit || !path.length) return;
    const key = dirtyPathKey(root, path);
    if (!queued.has(key)) {
      queued.add(key);
      queue.push([path, root]);
    }
  };
  const walk = (node: Descendant, path: Path, root: string | undefined) => {
    if (queue.length >= limit) return;
    enqueue(path, root);
    if (isElementNode(node)) {
      for (let i = 0; i < node.children.length && queue.length < limit; i++) {
        walk(node.children[i], [...path, i], root);
      }
    }
  };
  for (const [path, root, subtree] of targets) {
    if (queue.length >= limit) break;
    if (!path.length) {
      if (subtree) {
        const list = getDocRootNodes(docValue, root);
        for (let i = 0; i < list.length && queue.length < limit; i++) {
          walk(list[i], [i], root);
        }
      }
      continue;
    }
    for (let len = 1; len < path.length; len++) {
      enqueue(path.slice(0, len), root);
    }
    const node = getNodeAtDoc(docValue, path, root);
    if (node) {
      if (subtree) walk(node, path, root);
      else enqueue(path, root);
    }
  }
  return queue;
}

export function runCorrections(
  runner: TxDraft,
  editor: Editor,
  corrections: readonly CorrectionEntry[],
  forceFullRepair = false
): void {
  const allSteps = runner.recordedSteps;
  const hasMeaningful = (from: number) => {
    for (let i = from; i < allSteps.length; i++) {
      if (isMeaningfulDocStep(allSteps[i])) return true;
    }
    return false;
  };
  if (!corrections.length || (!forceFullRepair && !hasMeaningful(0))) return;
  const MAX_VISITS = 4096;
  let dirtyStepStart = 0;
  for (let pass = 0; pass < 32; pass++) {
    const stepsBeforePass = allSteps.length;
    const dirtyTargets: DirtyTarget[] =
      pass === 0 && forceFullRepair
        ? [
            [[], undefined, true],
            ...Object.keys(runner.curValue.roots ?? {}).map(
              (r): DirtyTarget => [[], r, true]
            ),
          ]
        : collectDirtyTargetsFromSteps(
            allSteps,
            dirtyStepStart,
            stepsBeforePass,
            true
          );
    dirtyStepStart = stepsBeforePass;
    for (const entry of corrections) {
      const stepsBeforeEntry = allSteps.length;
      if (dirtyTargets.length) {
        const queue = buildCorrectionQueue(
          runner.curValue,
          dirtyTargets,
          MAX_VISITS
        );
        const visited: ScopedPath[] = [];
        const visitedKeys = new Set<string>();
        let stepCursor = allSteps.length;
        for (
          let qIdx = 0, visits = 0;
          qIdx < queue.length && visits < MAX_VISITS;
          qIdx++
        ) {
          if (allSteps.length > stepCursor) {
            for (let sIdx = stepCursor; sIdx < allSteps.length; sIdx++) {
              const st = allSteps[sIdx];
              for (let v = visited.length - 1; v >= 0; v--) {
                if (!advanceTarget(visited[v], st)) visited.splice(v, 1);
              }
              for (let r = qIdx; r < queue.length; r++) {
                const item = queue[r];
                if (item && !advanceTarget(item, st)) queue[r] = null;
              }
              if (st.kind === 'splitNode') {
                queue.push([nextSiblingPath(st.path), st.root]);
              } else if (st.kind === 'spliceChildren') {
                for (let j = 0; j < st.insert.length; j++) {
                  queue.push([[...st.path, st.index + j], st.root]);
                }
              }
            }
            visitedKeys.clear();
            for (const [vp, vr] of visited) {
              visitedKeys.add(dirtyPathKey(vr, vp));
            }
            stepCursor = allSteps.length;
          }
          const curItem = queue[qIdx];
          if (!curItem) continue;
          const [curPath, curRoot] = curItem;
          const curKey = dirtyPathKey(curRoot, curPath);
          if (visitedKeys.has(curKey)) continue;
          const liveNode = getNodeAtDoc(runner.curValue, curPath, curRoot);
          if (!liveNode) continue;
          visitedKeys.add(curKey);
          visited.push(curItem);
          visits += 1;
          entry.correct({
            editor,
            entry: [liveNode, curPath],
            node: liveNode,
            path: curPath,
            ...(curRoot !== undefined ? { root: curRoot } : {}),
            tx: runner.txHandle,
          });
        }
      }
      if (allSteps.length > stepsBeforeEntry && dirtyTargets.length) {
        for (let sIdx = stepsBeforeEntry; sIdx < allSteps.length; sIdx++) {
          const st = allSteps[sIdx];
          if (
            isMeaningfulDocStep(st) &&
            mapDirtyTargetsAcrossStep(dirtyTargets, st) &&
            st.kind === 'moveNode'
          ) {
            dirtyTargets.push([st.to, st.toRoot, true]);
          }
        }
      }
    }
    if (!hasMeaningful(stepsBeforePass)) break;
  }
}
