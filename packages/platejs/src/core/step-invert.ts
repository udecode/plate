import { failErr } from './plugin-utils';
import type { Step } from './types';

/** Returns the exact inverse Step that undoes a given Step. */
export function invertStep(s: Step): Step {
  const k = s.kind;
  if (k === 'spliceText' || k === 'spliceChildren') {
    return { ...s, insert: s.removed, removed: s.insert } as Step;
  }
  if (
    k === 'setLeafMarks' ||
    k === 'setProps' ||
    k === 'recordOp' ||
    k === 'setMeta' ||
    k === 'setSelection'
  ) {
    return { ...s, next: s.prev, prev: s.next } as Step;
  }
  if (k === 'moveNode') {
    return {
      from: s.to,
      kind: 'moveNode',
      to: s.from,
      ...(s.toRoot !== undefined && { fromRoot: s.toRoot }),
      ...(s.fromRoot !== undefined && { toRoot: s.fromRoot }),
    };
  }
  if (k === 'splitNode' || k === 'joinNodes') {
    const sp = k === 'splitNode';
    const last = s.path.at(-1);
    return {
      ...(s.root !== undefined && { root: s.root }),
      kind: sp ? 'joinNodes' : 'splitNode',
      path: [
        ...s.path.slice(0, -1),
        sp ? (last ?? 0) + 1 : Math.max(0, (last ?? 1) - 1),
      ],
      position: s.position,
      ...(sp ? { prevProps: s.props } : { props: s.prevProps }),
    } as Step;
  }
  if (k === 'rootOp') {
    return {
      kind: 'rootOp',
      op: s.op === 'create' && s.prev === undefined ? 'delete' : 'create',
      root: s.root,
      ...(s.prev !== undefined && { next: s.prev }),
      ...(s.next !== undefined && { prev: s.next }),
    };
  }
  return failErr('Unsupported step');
}

/** Returns the reversed sequence of inverse Steps for a step list. */
export const invertSteps = (steps: readonly Step[]): Step[] =>
  steps.slice().reverse().map(invertStep);
