import {
  applyAttrsPatch,
  captureWasAttrs,
  cloneNodeWithExplicitIds,
  findNode,
  isInside,
  materializeIdentity,
  prevGap,
  requireExplicitId,
  requireNode,
  resolveGapIndex,
  sameGap,
  spliceContainerAtPath,
  updateAtPath,
} from './op-doc';
import {
  applyTextChange,
  composeTextChanges,
  contentLength,
  invertTextChange,
  isIdentityTextChange,
  makeTextChange,
  mapOffsetThroughSections,
  normalizeInline,
  sliceContent,
} from './op-text-core';
import {
  type ChangeSet,
  normalizeAttrs,
  type Op,
  type OpDoc,
  type OpPoint,
  type OpTextNode,
} from './op-types';

export function applyOp(doc: OpDoc, op: Op): OpDoc {
  switch (op.type) {
    case 'text': {
      const loc = findNode(doc, op.id);
      if (!loc || loc.node.kind !== 'text') {
        throw new Error(`Missing text node ${op.id}`);
      }
      const nextContent = applyTextChange(loc.node.content, op.change);
      const nextRoot = updateAtPath(doc.root, doc.rootId, loc.path, (n, id) => {
        if (n.kind !== 'text') throw new Error(`Expected text node ${id}`);
        return {
          ...(n.attrs ? { attrs: n.attrs } : {}),
          content: nextContent,
          id,
          kind: 'text',
          type: n.type,
        };
      });
      return { ...doc, root: nextRoot };
    }
    case 'attrs': {
      const loc = findNode(doc, op.id);
      if (!loc) throw new Error(`Missing node ${op.id}`);
      const nextRoot = updateAtPath(doc.root, doc.rootId, loc.path, (n, id) => {
        const nextAttrs = applyAttrsPatch(n.attrs, op.set);
        if (n.kind === 'text') {
          return {
            ...(nextAttrs ? { attrs: nextAttrs } : {}),
            content: n.content,
            id,
            kind: 'text',
            type: n.type,
          };
        }
        const { attrs: _oldAttrs, ...rest } = n;
        return {
          ...rest,
          ...(nextAttrs ? { attrs: nextAttrs } : {}),
          id,
        };
      });
      return { ...doc, root: nextRoot };
    }
    case 'insert': {
      if (op.nodes.length === 0) return doc;
      const { index, parentLoc } = resolveGapIndex(doc, op.to);
      const materialized = op.nodes.map((n) => {
        if (!n.id) throw new Error('Inserted node must have an explicit id');
        return cloneNodeWithExplicitIds(n, n.id);
      });
      return spliceContainerAtPath(doc, parentLoc.path, index, 0, materialized);
    }
    case 'remove': {
      const loc = findNode(doc, op.id);
      if (!loc || !loc.parent || !loc.parentId) {
        throw new Error(`Missing removable node ${op.id}`);
      }
      const parentPath = loc.path.slice(0, -1);
      return spliceContainerAtPath(doc, parentPath, loc.index, 1, []);
    }
    case 'move': {
      if (op.to.after === op.id) return doc;
      const loc = findNode(doc, op.id);
      if (!loc || !loc.parent || !loc.parentId) {
        throw new Error(`Missing movable node ${op.id}`);
      }
      if (op.to.parent === op.id || isInside(doc, op.to.parent, op.id)) {
        throw new Error(`Cannot move ${op.id} into itself or descendant`);
      }
      const currentFrom = prevGap(doc, op.id);
      if (sameGap(op.to, currentFrom)) return doc;
      const movedNode = materializeIdentity(loc.node, loc.id);
      const removedDoc = spliceContainerAtPath(
        doc,
        loc.path.slice(0, -1),
        loc.index,
        1,
        []
      );
      const { index, parentLoc } = resolveGapIndex(removedDoc, op.to);
      return spliceContainerAtPath(removedDoc, parentLoc.path, index, 0, [
        movedNode,
      ]);
    }
    case 'split': {
      const loc = findNode(doc, op.id);
      if (!loc || loc.node.kind !== 'text' || !loc.parent) {
        throw new Error(`Missing splittable text node ${op.id}`);
      }
      const total = contentLength(loc.node.content);
      if (op.at < 0 || op.at > total) {
        throw new RangeError(`Split offset ${op.at} out of bounds (${total})`);
      }
      const leftContent = sliceContent(loc.node.content, 0, op.at);
      const rightContent = sliceContent(loc.node.content, op.at, total);
      const leftNode: OpTextNode = {
        ...(loc.node.attrs ? { attrs: loc.node.attrs } : {}),
        content: leftContent,
        id: loc.id,
        kind: 'text',
        type: loc.node.type,
      };
      const rightAttrs = normalizeAttrs(op.attrs);
      const rightNode: OpTextNode = {
        ...(rightAttrs ? { attrs: rightAttrs } : {}),
        content: rightContent,
        id: op.newId,
        kind: 'text',
        type: loc.node.type,
      };
      return spliceContainerAtPath(doc, loc.path.slice(0, -1), loc.index, 1, [
        leftNode,
        rightNode,
      ]);
    }
    case 'join': {
      const targetLoc = findNode(doc, op.id);
      const sourceLoc = findNode(doc, op.source);
      if (!targetLoc || targetLoc.node.kind !== 'text') {
        throw new Error(`Missing join target ${op.id}`);
      }
      if (!sourceLoc || sourceLoc.node.kind !== 'text' || !sourceLoc.parent) {
        throw new Error(`Missing join source ${op.source}`);
      }
      if (op.id === op.source) {
        throw new Error(`Cannot join node ${op.id} into itself`);
      }
      const total = contentLength(targetLoc.node.content);
      if (op.at < 0 || op.at > total) {
        throw new RangeError(`Join offset ${op.at} out of bounds (${total})`);
      }
      const before = sliceContent(targetLoc.node.content, 0, op.at);
      const after = sliceContent(targetLoc.node.content, op.at, total);
      const merged = normalizeInline([
        ...before,
        ...sourceLoc.node.content,
        ...after,
      ]);
      const updatedRoot = updateAtPath(
        doc.root,
        doc.rootId,
        targetLoc.path,
        (n, id) => {
          if (n.kind !== 'text') throw new Error(`Expected text node ${id}`);
          return {
            ...(n.attrs ? { attrs: n.attrs } : {}),
            content: merged,
            id,
            kind: 'text',
            type: n.type,
          };
        }
      );
      const updatedDoc: OpDoc = { ...doc, root: updatedRoot };
      const freshSource = findNode(updatedDoc, op.source);
      if (!freshSource || !freshSource.parent) {
        throw new Error(`Missing join source ${op.source} after update`);
      }
      return spliceContainerAtPath(
        updatedDoc,
        freshSource.path.slice(0, -1),
        freshSource.index,
        1,
        []
      );
    }
    default: {
      throw new Error(`Unsupported op ${(op as { type: string }).type}`);
    }
  }
}

export function applyOps(doc: OpDoc, ops: readonly Op[]): OpDoc {
  let cur = doc;
  for (const op of ops) cur = applyOp(cur, op);
  return cur;
}

export function apply(doc: OpDoc, change: ChangeSet): OpDoc {
  return applyOps(doc, change.ops);
}

function invertOp(op: Op, before: OpDoc): Op[] {
  switch (op.type) {
    case 'text': {
      const loc = findNode(before, op.id);
      if (!loc || loc.node.kind !== 'text') {
        throw new Error(`Cannot invert text op: missing ${op.id}`);
      }
      return [
        {
          change: invertTextChange(op.change, loc.node.content),
          id: op.id,
          type: 'text',
        },
      ];
    }
    case 'attrs': {
      const loc = findNode(before, op.id);
      if (!loc) throw new Error(`Cannot invert attrs op: missing ${op.id}`);
      const was = captureWasAttrs(loc.node.attrs, op.set);
      return [{ id: op.id, set: was, type: 'attrs', was: op.set }];
    }
    case 'insert': {
      if (op.nodes.length === 0) return [];
      const after = applyOp(before, op);
      const out: Op[] = [];
      let st = after;
      for (let i = op.nodes.length - 1; i >= 0; i -= 1) {
        const id = requireExplicitId(op.nodes[i]);
        const loc = requireNode(st, id);
        const rem: Op = {
          id,
          type: 'remove',
          was: {
            gap: prevGap(st, id),
            node: cloneNodeWithExplicitIds(loc.node, id),
          },
        };
        out.push(rem);
        st = applyOp(st, rem);
      }
      return out;
    }
    case 'remove': {
      const loc = findNode(before, op.id);
      if (!loc) throw new Error(`Cannot invert remove op: missing ${op.id}`);
      return [
        {
          nodes: [cloneNodeWithExplicitIds(loc.node, loc.id)],
          to: prevGap(before, op.id),
          type: 'insert',
        },
      ];
    }
    case 'move': {
      const actualFrom = prevGap(before, op.id);
      if (sameGap(op.to, actualFrom)) return [];
      return [
        {
          from: op.to,
          id: op.id,
          to: actualFrom,
          type: 'move',
        },
      ];
    }
    case 'split': {
      return [{ at: op.at, id: op.id, source: op.newId, type: 'join' }];
    }
    case 'join': {
      const sourceLoc = findNode(before, op.source);
      if (!sourceLoc || sourceLoc.node.kind !== 'text') {
        throw new Error(`Cannot invert join op: missing ${op.source}`);
      }
      const targetLoc = findNode(before, op.id);
      if (!targetLoc || targetLoc.node.kind !== 'text') {
        throw new Error(`Cannot invert join op: missing ${op.id}`);
      }
      const srcLen = contentLength(sourceLoc.node.content);
      const targetLen = contentLength(targetLoc.node.content);
      const srcGap = prevGap(before, op.source);
      const out: Op[] = [];
      if (srcLen > 0) {
        out.push({
          change: makeTextChange(targetLen + srcLen, op.at, op.at + srcLen, []),
          id: op.id,
          type: 'text',
        });
      }
      out.push({
        nodes: [cloneNodeWithExplicitIds(sourceLoc.node, sourceLoc.id)],
        to: srcGap,
        type: 'insert',
      });
      return out;
    }
    default: {
      throw new Error(`Unsupported op ${(op as { type: string }).type}`);
    }
  }
}

export function invert(change: ChangeSet, before: OpDoc): ChangeSet {
  const states: OpDoc[] = [before];
  let cur = before;
  for (const op of change.ops) {
    cur = applyOp(cur, op);
    states.push(cur);
  }
  const invOps: Op[] = [];
  for (let i = change.ops.length - 1; i >= 0; i -= 1) {
    invOps.push(...invertOp(change.ops[i], states[i]));
  }
  return {
    base: change.base,
    effects: [],
    ops: invOps,
  };
}

export function compose(a: ChangeSet, b: ChangeSet): ChangeSet {
  const ops: Op[] = [];
  const pushOp = (op: Op) => {
    if (op.type === 'text' && isIdentityTextChange(op.change)) return;
    if (op.type === 'insert' && op.nodes.length === 0) return;
    if (op.type === 'attrs' && Object.keys(op.set).length === 0) return;
    if (
      op.type === 'move' &&
      (op.to.after === op.id || sameGap(op.from, op.to))
    ) {
      return;
    }
    const prev = ops.at(-1);
    if (
      prev &&
      prev.type === 'text' &&
      op.type === 'text' &&
      prev.id === op.id
    ) {
      const merged = composeTextChanges(prev.change, op.change);
      if (isIdentityTextChange(merged)) ops.pop();
      else ops[ops.length - 1] = { change: merged, id: op.id, type: 'text' };
      return;
    }
    if (
      prev &&
      prev.type === 'attrs' &&
      op.type === 'attrs' &&
      prev.id === op.id
    ) {
      const set: Record<string, unknown> = { ...prev.set, ...op.set };
      const was: Record<string, unknown> = { ...op.was, ...prev.was };
      ops[ops.length - 1] = { id: op.id, set, type: 'attrs', was };
      return;
    }
    ops.push(op);
  };
  for (const op of a.ops) pushOp(op);
  for (const op of b.ops) pushOp(op);
  return {
    base: a.base,
    effects: [...a.effects, ...b.effects],
    ops,
  };
}

/** Maps a text point across a ChangeSet. Returns `null` if the containing block was removed. */
export function mapPoint(
  point: OpPoint,
  change: ChangeSet,
  side: -1 | 1,
  before?: OpDoc
): OpPoint | null {
  let cur: OpPoint | null = point;
  let doc = before;
  for (const op of change.ops) {
    if (!cur) return null;
    switch (op.type) {
      case 'text': {
        if (op.id === cur.id) {
          cur = {
            id: cur.id,
            offset: mapOffsetThroughSections(
              cur.offset,
              op.change.sections,
              side
            ),
          };
        }
        break;
      }
      case 'remove': {
        if (op.id === cur.id || (doc && isInside(doc, cur.id, op.id))) {
          cur = null;
        }
        break;
      }
      case 'split': {
        if (
          op.id === cur.id &&
          (cur.offset > op.at || (cur.offset === op.at && side > 0))
        ) {
          cur = { id: op.newId, offset: cur.offset - op.at };
        }
        break;
      }
      case 'join': {
        if (op.source === cur.id) {
          cur = { id: op.id, offset: op.at + cur.offset };
        } else if (
          op.id === cur.id &&
          doc &&
          (cur.offset > op.at || (cur.offset === op.at && side > 0))
        ) {
          const src = findNode(doc, op.source);
          const srcLen =
            src?.node.kind === 'text' ? contentLength(src.node.content) : 0;
          cur = { id: cur.id, offset: cur.offset + srcLen };
        }
        break;
      }
      case 'attrs':
      case 'insert':
      case 'move': {
        break;
      }
    }
    if (doc) doc = applyOp(doc, op);
  }
  return cur;
}
