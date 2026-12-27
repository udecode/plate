import { cloneValue, sameValue } from '../core/clone';
import type { Editor } from '../core/editor-types';
import { asObject, isObj, nonEmptyString } from '../core/plugin-utils';
import type { SessionHost } from '../core/ports';
import { selectionGet } from '../core/queries/selection-basic';
import type { CompiledSchema } from '../core/schema';
import { explicitRootOf } from '../core/selection-root';
import { invertStep, invertSteps } from '../core/step-invert';
import { applyStep, getNodeAtDoc } from '../core/steps';
import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  isTextNode,
  type Selection,
  type Step,
} from '../core/types';
import { collectStepRoots, getSelectionRoot } from './rebase';
import { type HistoryEntry, ownProp, propKeys } from './types';

function stripNodeIds(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripNodeIds);
  if (!isObj(v)) return v;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(v).sort()) {
    if (k !== 'id') out[k] = stripNodeIds(v[k]);
  }
  return out;
}

export function hasDivergedRootDelete(
  entry: HistoryEntry,
  getLiveValue: () => {
    readonly roots?: Readonly<Record<string, readonly unknown[]>>;
  }
): boolean {
  let liveValue: {
    readonly roots?: Readonly<Record<string, readonly unknown[]>>;
  } | null = null;
  for (const step of entry.steps) {
    if (step.kind !== 'rootOp' || step.op !== 'delete' || !step.prev) continue;
    liveValue ??= getLiveValue();
    const liveRoot = ownProp(liveValue.roots, step.root);
    if (
      liveRoot !== undefined &&
      JSON.stringify(stripNodeIds(liveRoot)) !==
        JSON.stringify(stripNodeIds(step.prev))
    ) {
      return true;
    }
  }
  return false;
}

export function captureLiveInverseSteps(
  liveDocBeforeReplay: DocumentValue,
  steps: readonly Step[]
): Step[] {
  if (!steps.length) return [];
  let curDoc = liveDocBeforeReplay;
  const inverses: Step[] = [];
  const diffRecInv = (
    liveRec: Readonly<Record<string, unknown>>,
    step: Extract<Step, { kind: 'setLeafMarks' | 'setMeta' | 'setProps' }>
  ): Step | null => {
    const invPrev: Record<string, unknown> = {};
    const invNext: Record<string, unknown> = {};
    let changed = false;
    for (const k of propKeys(step)) {
      const lv = ownProp(liveRec, k);
      const av = ownProp(step.next, k);
      if (!sameValue(lv, av)) {
        invPrev[k] = cloneValue(av);
        invNext[k] = cloneValue(lv);
        changed = true;
      }
    }
    return changed ? { ...step, next: invNext, prev: invPrev } : null;
  };
  for (const step of steps) {
    let inv: Step | null = null;
    if (
      step.kind === 'setProps' ||
      step.kind === 'setLeafMarks' ||
      step.kind === 'setMeta'
    ) {
      const rec =
        step.kind === 'setMeta'
          ? (curDoc.meta ?? {})
          : getNodeAtDoc(curDoc, step.path, step.root);
      inv = rec ? diffRecInv(rec, step) : invertStep(step);
    } else if (step.kind === 'recordOp') {
      const lv = ownProp(curDoc.records?.[step.collection], step.id);
      if (!sameValue(lv, step.next)) {
        inv = {
          collection: step.collection,
          id: step.id,
          kind: 'recordOp',
          next: lv !== undefined ? cloneValue(lv) : undefined,
          prev: step.next !== undefined ? cloneValue(step.next) : undefined,
        };
      }
    } else if (step.kind === 'spliceChildren') {
      const parent = step.path.length
        ? getNodeAtDoc(curDoc, step.path, step.root)
        : undefined;
      const list = step.path.length
        ? parent && isElementNode(parent)
          ? parent.children
          : undefined
        : step.root !== undefined
          ? (ownProp(curDoc.roots, step.root) as
              | readonly Descendant[]
              | undefined)
          : curDoc.children;
      const liveRem =
        list && step.removed.length
          ? list.slice(step.index, step.index + step.removed.length)
          : step.removed;
      inv = {
        ...step,
        insert: sameValue(liveRem, step.removed)
          ? step.removed
          : cloneValue(liveRem),
        removed: step.insert,
      };
    } else if (step.kind === 'spliceText') {
      const live = getNodeAtDoc(curDoc, step.path, step.root);
      const liveRem =
        live && isTextNode(live) && step.removed.length
          ? live.text.slice(step.offset, step.offset + step.removed.length)
          : step.removed;
      inv = { ...step, insert: liveRem, removed: step.insert };
    } else if (step.kind === 'joinNodes') {
      const liveRight = getNodeAtDoc(curDoc, step.path, step.root);
      const baseInv = invertStep(step);
      if (liveRight && baseInv.kind === 'splitNode') {
        const {
          children: _c,
          text: _t,
          ...rest
        } = liveRight as Readonly<Record<string, unknown>>;
        inv = { ...baseInv, props: cloneValue(rest) };
      } else inv = baseInv;
    } else if (step.kind === 'rootOp' && step.op === 'delete') {
      inv = {
        kind: 'rootOp',
        next: cloneValue(
          (ownProp(curDoc.roots, step.root) as
            | readonly Descendant[]
            | undefined) ??
            step.prev ??
            []
        ),
        op: 'create',
        root: step.root,
      };
    } else if (step.kind !== 'setSelection') {
      inv = invertStep(step);
    }
    if (inv !== null) inverses.push(inv);
    try {
      curDoc = applyStep(curDoc, step);
    } catch {
      return invertSteps(steps);
    }
  }
  return inverses.reverse();
}

function referencesTextRoot(
  doc: DocumentValue,
  schema: CompiledSchema | undefined,
  liveRoot: string,
  targetRoot: string
): boolean {
  const walk = (nodes: readonly Descendant[]): boolean =>
    nodes.some((node) => {
      if (!isObj(node) || !('children' in node)) return false;
      const roots = node.childRoots;
      if (isObj(roots) && !Array.isArray(roots)) {
        for (const [slot, val] of Object.entries(roots)) {
          if (val !== liveRoot && val !== targetRoot) continue;
          const type = nonEmptyString(node.type);
          const slots = type && schema?.getElementContentRoots?.(type);
          const structure = asObject(
            slots ? ownProp(slots, slot) : undefined
          )?.structure;
          if (structure !== 'set' && asObject(structure)?.kind !== 'set') {
            return true;
          }
        }
      }
      return Array.isArray(node.children) && walk(node.children);
    });
  return (
    (Array.isArray(doc.children) && walk(doc.children)) ||
    Object.values(doc.roots ?? {}).some((n) => Array.isArray(n) && walk(n))
  );
}

export function buildReplaySteps(
  host: SessionHost,
  entry: HistoryEntry,
  isUndo: boolean
): Step[] {
  const targetSel = isUndo ? entry.selectionBefore : entry.selectionAfter;
  const hostEd = host.getEditor?.() as Editor | undefined;
  const hostAccess = host as {
    readonly getSchema?: () => CompiledSchema | undefined;
    readonly getSelection?: () => Selection | null;
  };
  const liveSel =
    hostAccess.getSelection?.() ?? (hostEd ? selectionGet(hostEd) : null);
  const liveRoot = getSelectionRoot(liveSel);
  const targetRoot = getSelectionRoot(targetSel);
  const changesRoot = targetSel !== null && liveRoot !== targetRoot;
  let suppressCrossRoot = false;
  if (
    liveSel !== null &&
    !entry.steps.some((s) => s.kind === 'rootOp') &&
    (changesRoot ||
      entry.steps.some((s) => (explicitRootOf(s) ?? 'main') !== liveRoot))
  ) {
    const roots = collectStepRoots(entry.steps);
    if ((changesRoot || roots.size > 0) && !roots.has(liveRoot)) {
      suppressCrossRoot =
        liveSel.kind === 'text' && targetSel?.kind === 'text'
          ? !referencesTextRoot(
              host.getValue(),
              hostAccess.getSchema?.() ?? hostEd?.state.schema,
              liveRoot,
              targetRoot
            )
          : !(
              liveSel.kind === 'node' &&
              liveSel.mode === 'object' &&
              targetSel?.kind === 'text'
            );
    }
  }
  return targetSel !== undefined &&
    !(targetSel === null && liveSel !== null) &&
    !suppressCrossRoot
    ? [
        ...entry.steps,
        {
          kind: 'setSelection',
          next: targetSel,
          prev: isUndo ? entry.selectionAfter : entry.selectionBefore,
        },
      ]
    : entry.steps;
}
