import { applyOp } from './op-apply';
import {
  applyAttrsPatch,
  captureWasAttrs,
  cloneNodeWithExplicitIds,
  isInside,
  prevGap,
  requireExplicitId,
  requireNode,
  requireTextNode,
  sameGap,
} from './op-doc';
import {
  contentLength,
  isIdentityTextChange,
  makeTextChange,
  sliceContent,
} from './op-text-core';
import {
  mapJoinAtThroughSections,
  mapSplitAtThroughSections,
  shiftTextChangeForJoinedTarget,
  splitTextChangeAt,
  transformTextChange,
  wrapTextChangeForJoinedSource,
} from './op-text-ot';
import {
  type ChangeSet,
  type Gap,
  type NodeId,
  type Op,
  type OpDoc,
  type OpNode,
  ruleOn,
} from './op-types';

function xfRaw(a: Op, b: Op, s: OpDoc, first: boolean): Op[] {
  const transformGap = (g: Gap): Gap | null => {
    if (b.type === 'remove') {
      if (g.parent === b.id || isInside(s, g.parent, b.id)) return null;
      if (g.after === b.id && ruleOn(1)) return prevGap(s, b.id);
    }
    if (b.type === 'move' && g.after === b.id && ruleOn(2)) {
      return prevGap(s, b.id);
    }
    if (b.type === 'join' && g.after === b.source && ruleOn(3)) {
      return prevGap(s, b.source);
    }
    if (b.type === 'split' && g.after === b.id && ruleOn(4)) {
      return { after: b.newId, parent: g.parent };
    }
    if (
      b.type === 'insert' &&
      b.nodes.length > 0 &&
      sameGap(b.to, g) &&
      !first &&
      ruleOn(5)
    ) {
      const lastInserted = b.nodes.at(-1);
      if (lastInserted) {
        return { after: requireExplicitId(lastInserted), parent: g.parent };
      }
    }
    if (
      b.type === 'move' &&
      sameGap(b.to, g) &&
      !first &&
      b.to.after !== b.id &&
      ruleOn(6)
    ) {
      return { after: b.id, parent: g.parent };
    }
    return g;
  };

  if (a.type === 'insert') {
    const to = transformGap(a.to);
    if (!to) return [];
    if (b.type === 'insert' && b.nodes.length > 0 && ruleOn(36)) {
      const bIds = new Set<NodeId>();
      const collectIds = (node: OpNode) => {
        if (node.id !== undefined) bIds.add(node.id);
        if (node.kind === 'container') {
          for (const c of node.children) collectIds(c);
        }
      };
      for (const bn of b.nodes) collectIds(bn);
      const hasDup = a.nodes.some((n) => n.id !== undefined && bIds.has(n.id));
      if (hasDup) {
        const out: Op[] = [];
        let cursorAfter = to.after;
        for (const n of a.nodes) {
          const nid = requireExplicitId(n);
          if (bIds.has(nid)) {
            if (first) {
              out.push({
                from: b.to,
                id: nid,
                to: { after: cursorAfter, parent: to.parent },
                type: 'move',
              });
              cursorAfter = nid;
            }
          } else {
            out.push({
              nodes: [n],
              to: { after: cursorAfter, parent: to.parent },
              type: 'insert',
            });
            cursorAfter = nid;
          }
        }
        return out;
      }
    }
    return [{ ...a, to }];
  }

  if (b.type === 'remove' && (a.id === b.id || isInside(s, a.id, b.id))) {
    return [];
  }

  if (a.type === 'text') {
    if (b.type === 'text' && b.id === a.id) {
      const next = transformTextChange(a.change, b.change, first);
      return isIdentityTextChange(next)
        ? []
        : [{ change: next, id: a.id, type: 'text' }];
    }
    if (b.type === 'split' && b.id === a.id && ruleOn(8)) {
      const { left, right } = splitTextChangeAt(a.change, b.at);
      const out: Op[] = [];
      if (!isIdentityTextChange(right)) {
        out.push({ change: right, id: b.newId, type: 'text' });
      }
      if (!isIdentityTextChange(left)) {
        out.push({ change: left, id: a.id, type: 'text' });
      }
      return out;
    }
    if (b.type === 'join' && b.id === a.id && ruleOn(29)) {
      const srcNode = requireTextNode(s, b.source);
      const srcLen = contentLength(srcNode.content);
      const next = shiftTextChangeForJoinedTarget(a.change, b.at, srcLen);
      return isIdentityTextChange(next)
        ? []
        : [{ change: next, id: a.id, type: 'text' }];
    }
    if (b.type === 'join' && b.source === a.id && ruleOn(9)) {
      const targetNode = requireTextNode(s, b.id);
      const targetLen = contentLength(targetNode.content);
      const next = wrapTextChangeForJoinedSource(
        a.change,
        b.at,
        targetLen - b.at
      );
      return isIdentityTextChange(next)
        ? []
        : [{ change: next, id: b.id, type: 'text' }];
    }
    return [a];
  }

  if (a.type === 'attrs') {
    if (b.type === 'attrs' && b.id === a.id) {
      const nextSet: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(a.set)) {
        const bTouched = Object.hasOwn(b.set, k);
        if (!bTouched || (first && ruleOn(10))) {
          nextSet[k] = v;
        }
      }
      return Object.keys(nextSet).length > 0
        ? [{ id: a.id, set: nextSet, type: 'attrs', was: {} }]
        : [];
    }
    if (b.type === 'split' && b.id === a.id && ruleOn(11)) {
      return [a, { id: b.newId, set: a.set, type: 'attrs', was: {} }];
    }
    if (b.type === 'join' && b.source === a.id && ruleOn(12)) {
      return [];
    }
    return [a];
  }

  if (a.type === 'remove') {
    if (
      b.type === 'move' &&
      isInside(s, b.id, a.id) &&
      !isInside(applyOp(s, b), b.id, a.id) &&
      ruleOn(13)
    ) {
      return [a, { id: b.id, type: 'remove', was: a.was }];
    }
    if (
      b.type === 'move' &&
      b.id !== a.id &&
      !isInside(s, b.id, a.id) &&
      isInside(applyOp(s, b), b.id, a.id) &&
      ruleOn(14)
    ) {
      const sb = applyOp(s, b);
      return [{ from: b.to, id: b.id, to: prevGap(sb, a.id), type: 'move' }, a];
    }
    if (b.type === 'split' && b.id === a.id && ruleOn(15)) {
      return [a, { id: b.newId, type: 'remove', was: a.was }];
    }
    if (b.type === 'join') {
      const gone = (id: NodeId) => id === a.id || isInside(s, id, a.id);
      const srcLoc = requireNode(s, b.source);
      const srcNode = requireTextNode(s, b.source);
      const srcLen = contentLength(srcNode.content);
      if (gone(b.source) && !gone(b.id) && ruleOn(16)) {
        const targetNode = requireTextNode(s, b.id);
        const targetLenAfterJoin = contentLength(targetNode.content) + srcLen;
        return [
          ...(b.source === a.id ? [] : [a]),
          ...(srcLen > 0
            ? [
                {
                  change: makeTextChange(
                    targetLenAfterJoin,
                    b.at,
                    b.at + srcLen,
                    []
                  ),
                  id: b.id,
                  type: 'text' as const,
                },
              ]
            : []),
        ];
      }
      if (gone(b.id) && !gone(b.source) && ruleOn(17)) {
        return [
          {
            nodes: [cloneNodeWithExplicitIds(srcNode, srcLoc.id)],
            to: prevGap(s, b.source),
            type: 'insert',
          },
          a,
        ];
      }
    }
    return [a];
  }

  if (a.type === 'move') {
    if (b.type === 'move' && b.id === a.id) {
      if (!first && ruleOn(18)) return [];
      const to = transformGap(a.to);
      return to ? [{ from: b.to, id: a.id, to, type: 'move' }] : [];
    }
    if (b.type === 'move' && ruleOn(19)) {
      const t = applyOp(s, b);
      if (a.to.parent === a.id || isInside(t, a.to.parent, a.id)) {
        const bOrigFrom = prevGap(s, b.id);
        return first
          ? [{ from: b.to, id: b.id, to: bOrigFrom, type: 'move' }, a]
          : [];
      }
    }
    if (b.type === 'join' && b.source === a.id && ruleOn(20)) {
      return [];
    }
    if (
      b.type === 'remove' &&
      (a.to.parent === b.id || isInside(s, a.to.parent, b.id))
    ) {
      return [
        {
          from: a.from,
          id: a.id,
          to: prevGap(applyOp(s, a), b.id),
          type: 'move',
        },
      ];
    }
    const to = transformGap(a.to);
    if (!to) return [];
    if (b.type === 'split' && b.id === a.id && ruleOn(25)) {
      return [
        { ...a, to },
        {
          from: { after: a.id, parent: a.from.parent },
          id: b.newId,
          to: { after: a.id, parent: to.parent },
          type: 'move',
        },
      ];
    }
    return [{ ...a, to }];
  }

  if (a.type === 'split') {
    if (b.type === 'attrs' && b.id === a.id && ruleOn(28)) {
      const mergedAttrs = applyAttrsPatch(a.attrs, b.set) ?? {};
      return [{ ...a, attrs: mergedAttrs }];
    }
    if (b.type === 'text' && b.id === a.id && ruleOn(21)) {
      const nextAt = mapSplitAtThroughSections(a.at, b.change.sections);
      return [{ ...a, at: nextAt }];
    }
    if (b.type === 'split' && b.id === a.id && ruleOn(22)) {
      if (a.at < b.at || (a.at === b.at && first)) return [a];
      return [{ ...a, at: a.at - b.at, id: b.newId }];
    }
    if (b.type === 'join' && b.id === a.id && a.at > b.at) {
      const srcNode = requireTextNode(s, b.source);
      return [{ ...a, at: a.at + contentLength(srcNode.content) }];
    }
    if (b.type === 'join' && b.source === a.id && ruleOn(23)) {
      const origGap = prevGap(s, a.id);
      const srcNode = requireTextNode(s, a.id);
      const targetNode = requireTextNode(s, b.id);
      const srcLen = contentLength(srcNode.content);
      const targetLen = contentLength(targetNode.content);
      const restLen = srcLen - a.at;
      const tailLen = targetLen - b.at;
      const tail =
        tailLen > 0 ? sliceContent(targetNode.content, b.at, targetLen) : [];
      return [
        { ...a, at: a.at + b.at, id: b.id },
        ...(tailLen > 0
          ? [
              {
                change: makeTextChange(
                  restLen + tailLen,
                  restLen,
                  restLen + tailLen,
                  []
                ),
                id: a.newId,
                type: 'text' as const,
              },
              {
                change: makeTextChange(
                  a.at + b.at,
                  a.at + b.at,
                  a.at + b.at,
                  tail
                ),
                id: b.id,
                type: 'text' as const,
              },
            ]
          : []),
        { from: origGap, id: a.newId, to: origGap, type: 'move' },
      ];
    }
    return [a];
  }

  // a.type === 'join'
  if (
    b.type === 'remove' &&
    (b.id === a.source || isInside(s, a.source, b.id))
  ) {
    return [];
  }
  if (b.type === 'join' && b.source === a.id && b.id === a.source) {
    if (!first) return [];
    const meLoc = requireNode(s, a.id);
    const meNode = requireTextNode(s, a.id);
    const meLen = contentLength(meNode.content);
    const p = prevGap(s, a.id);
    const dstGap: Gap =
      p.after === a.source ? { after: a.source, parent: p.parent } : p;
    const bTargetLenAfter =
      contentLength(requireTextNode(s, b.id).content) + meLen;
    return [
      {
        nodes: [cloneNodeWithExplicitIds(meNode, meLoc.id)],
        to: dstGap,
        type: 'insert',
      },
      ...(meLen > 0
        ? [
            {
              change: makeTextChange(bTargetLenAfter, b.at, b.at + meLen, []),
              id: b.id,
              type: 'text' as const,
            },
          ]
        : []),
      a,
    ];
  }
  if (
    b.type === 'join' &&
    b.id === a.id &&
    b.source !== a.source &&
    ruleOn(30)
  ) {
    const bSrcLen = contentLength(requireTextNode(s, b.source).content);
    const shift = b.at < a.at || (b.at === a.at && !first);
    return [{ ...a, at: shift ? a.at + bSrcLen : a.at }];
  }
  if (b.type === 'join' && b.source === a.source) {
    if (b.id === a.id) {
      if (b.at === a.at || !first || !ruleOn(35)) return [];
      const srcNode = requireTextNode(s, a.source);
      const srcLen = contentLength(srcNode.content);
      if (srcLen === 0) return [];
      const targetLen = contentLength(requireTextNode(s, a.id).content);
      return [
        {
          change: makeTextChange(targetLen + srcLen, b.at, b.at + srcLen, []),
          id: a.id,
          type: 'text',
        },
        {
          change: makeTextChange(targetLen, a.at, a.at, srcNode.content),
          id: a.id,
          type: 'text',
        },
      ];
    }
    if (!first) return [];
    const srcNode = requireTextNode(s, a.source);
    const srcLen = contentLength(srcNode.content);
    if (srcLen === 0) return [];
    const bTargetLenAfter =
      contentLength(requireTextNode(s, b.id).content) + srcLen;
    const aTargetLen = contentLength(requireTextNode(s, a.id).content);
    return [
      {
        change: makeTextChange(bTargetLenAfter, b.at, b.at + srcLen, []),
        id: b.id,
        type: 'text',
      },
      {
        change: makeTextChange(aTargetLen, a.at, a.at, srcNode.content),
        id: a.id,
        type: 'text',
      },
    ];
  }
  if (b.type === 'join' && b.source === a.id && ruleOn(27)) {
    return [{ ...a, at: a.at + b.at, id: b.id }];
  }
  if (b.type === 'split' && b.id === a.id) {
    if (a.at < b.at) return [a];
    if (ruleOn(26)) return [{ ...a, at: a.at - b.at, id: b.newId }];
  }
  if (b.type === 'text' && b.id === a.id) {
    return [{ ...a, at: mapJoinAtThroughSections(a.at, b.change.sections) }];
  }
  return [a];
}

/** Transforms single op `a` so it applies after concurrent op `b` on base `s`. */
export function transformSingleOp(
  a: Op,
  b: Op,
  s: OpDoc,
  first: boolean
): Op[] {
  let st = applyOp(s, b);
  const out: Op[] = [];
  for (const raw of xfRaw(a, b, s, first)) {
    let op = raw;
    if (op.type === 'move') {
      const from = prevGap(st, op.id);
      if (op.to.after === op.id || sameGap(op.to, from)) continue;
      op = { ...op, from };
    } else if (op.type === 'remove') {
      const loc = requireNode(st, op.id);
      op = {
        id: op.id,
        type: 'remove',
        was: {
          gap: prevGap(st, op.id),
          node: cloneNodeWithExplicitIds(loc.node, loc.id),
        },
      };
    } else if (op.type === 'attrs') {
      const loc = requireNode(st, op.id);
      op = {
        id: op.id,
        set: op.set,
        type: 'attrs',
        was: captureWasAttrs(loc.node.attrs, op.set),
      };
    } else if (op.type === 'text' && isIdentityTextChange(op.change)) {
      continue;
    }
    st = applyOp(st, op);
    out.push(op);
  }
  return out;
}

/** Transforms two op lists `(A, B)` authored on common base `s` via the 2D OT grid. */
export function transformOpLists(
  aOps: readonly Op[],
  bOps: readonly Op[],
  base: OpDoc,
  aFirst: boolean
): readonly [Op[], Op[]] {
  if (aOps.length === 0 || bOps.length === 0) {
    return [[...aOps], [...bOps]];
  }
  if (aOps.length === 1 && bOps.length === 1) {
    const aPrime = transformSingleOp(aOps[0], bOps[0], base, aFirst);
    const bPrime = transformSingleOp(bOps[0], aOps[0], base, !aFirst);
    return [aPrime, bPrime];
  }
  if (aOps.length > 1) {
    const [a1, b1] = transformOpLists([aOps[0]], bOps, base, aFirst);
    const [a2, b2] = transformOpLists(
      aOps.slice(1),
      b1,
      applyOp(base, aOps[0]),
      aFirst
    );
    return [[...a1, ...a2], b2];
  }
  const [a1, b1] = transformOpLists(aOps, [bOps[0]], base, aFirst);
  const [a2, b2] = transformOpLists(
    a1,
    bOps.slice(1),
    applyOp(base, bOps[0]),
    aFirst
  );
  return [a2, [...b1, ...b2]];
}

/**
 * Transforms ChangeSet `a` against concurrent ChangeSet `b` on common `base`.
 * `order === 'before'` gives `a` priority on ties; `'after'` gives `b` priority.
 */
export function transform(
  a: ChangeSet,
  b: ChangeSet,
  base: OpDoc,
  order: 'after' | 'before'
): ChangeSet {
  const [aPrime] = transformOpLists(a.ops, b.ops, base, order === 'before');
  return {
    base: b.base,
    effects: a.effects,
    ops: aPrime,
  };
}
