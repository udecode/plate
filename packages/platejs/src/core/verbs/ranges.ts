import { isString } from '../plugin-utils';
import { normalizeRoot } from '../step-validate';
import { getTxDraft } from '../tx';
import { isPointLike, isRangeLike, orderRangePoints } from '../tx-delete';
import { getNode, readPointRoot, findEdgeTextPoint } from '../tx-operations';
import type { Transaction } from '../tx-types';
import { optRoot } from '../tx-utils';
import {
  type Descendant,
  type Path,
  type Point,
  type Selection,
  isTextNode,
} from '../types';
import { resolveLocationPath } from './nodes';

export const rangesGet = (
  tx: Transaction,
  at?:
    | Path
    | Point
    | Selection
    | Descendant
    | import('../types').NodeKey
    | string,
  toOrRoot?:
    | Path
    | Point
    | Selection
    | Descendant
    | import('../types').NodeKey
    | string
    | null,
  rootArg?: string
) => {
  const draft = getTxDraft(tx);
  let toLoc:
    | Path
    | Point
    | Selection
    | Descendant
    | import('../types').NodeKey
    | string
    | undefined;
  let explicitRoot = rootArg;
  if (isString(toOrRoot)) {
    const isRootName =
      rootArg === undefined &&
      (toOrRoot === 'main' ||
        Boolean(
          draft.curValue.roots && Object.hasOwn(draft.curValue.roots, toOrRoot)
        ));
    if (isRootName) {
      explicitRoot = toOrRoot;
    } else {
      toLoc = toOrRoot;
    }
  } else if (toOrRoot !== undefined && toOrRoot !== null) {
    toLoc = toOrRoot;
  }

  const resolveEndpoint = (
    target: unknown,
    edge: 'end' | 'start',
    r?: string
  ): Point | null => {
    if (isPointLike(target)) {
      const ptRoot = normalizeRoot(
        r ?? (target as { readonly root?: string }).root
      );
      const leaf = getNode(draft, target.path, ptRoot);
      if (!isTextNode(leaf)) return null;
      return {
        offset: Math.max(0, Math.min(leaf.text.length, target.offset)),
        path: target.path,
        ...optRoot(ptRoot),
      };
    }
    if (isRangeLike(target)) {
      const rRoot = normalizeRoot(
        r ?? target.root ?? (target.anchor as { readonly root?: string }).root
      );
      const [s, e] = orderRangePoints(target.anchor, target.focus);
      return resolveEndpoint(edge === 'start' ? s : e, edge, rRoot);
    }
    const loc =
      target === undefined
        ? { path: [] as Path, root: normalizeRoot(r) }
        : resolveLocationPath(draft, target, normalizeRoot(r));
    if (!loc) return null;
    return findEdgeTextPoint(draft, loc.path, edge === 'end', loc.root);
  };

  const endpointRoot = (point: unknown) =>
    isPointLike(point)
      ? point.root
      : isRangeLike(point)
        ? (point.root ?? readPointRoot(draft, point.anchor))
        : undefined;
  const singleRange = toLoc === undefined && isRangeLike(at) ? at : undefined;
  const resolvedRoot = normalizeRoot(
    explicitRoot ??
      (singleRange
        ? (singleRange.root ?? readPointRoot(draft, singleRange.anchor))
        : (endpointRoot(at) ?? endpointRoot(toLoc)))
  );
  const anchor = resolveEndpoint(
    singleRange ? singleRange.anchor : at,
    'start',
    resolvedRoot
  );
  const focus = resolveEndpoint(
    singleRange ? singleRange.focus : (toLoc ?? at),
    'end',
    resolvedRoot
  );
  if (!anchor || !focus) return null;
  return {
    anchor,
    focus,
    ...optRoot(resolvedRoot),
  };
};
