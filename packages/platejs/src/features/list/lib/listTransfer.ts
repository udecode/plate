import {
  countWork,
  getPlainText,
  isElementNode,
  isTextNode,
  pathEquals,
  type Editor,
  type ElementNode,
  type NodeKey,
  type Point,
  childrenGet,
  nodesChildren,
  nodesPath,
  textDeleteAt,
  textInsertAt,
  transferCheck,
  nodeGet,
  nodesInsert,
  nodesMove,
  nodesReplaceChildren,
  nodesSet,
  transferNodes,
} from '../../../core';

type TransferInput = {
  from?: Editor;
  nodes?: readonly NodeKey[];
  range?: { anchor: Point; focus: Point };
  to?:
    | 'previous'
    | 'next'
    | { edge: 'before' | 'after'; key: NodeKey }
    | { point: Point };
};
const refused = { status: 'refused', reason: 'policy' } as const;
const depth = (node: ElementNode) =>
  typeof node.indent === 'number' ? node.indent : node.listType ? 1 : 0;
const freshId = () => crypto.randomUUID();
const adopt = (
  nodes: readonly ElementNode[],
  before: ElementNode | undefined,
  after: ElementNode | undefined,
  copy: boolean
) => {
  const first = nodes.find((n) => n.listType);
  if (!first) return nodes;
  const level = Math.min(...nodes.filter((n) => n.listType).map(depth));
  const top = nodes.filter((n) => depth(n) === level && n.listType);
  const left = top[0];
  const right = top.at(-1) ?? left;
  const prev = before?.listType === left.listType ? before : undefined;
  const next = after?.listType === right.listType ? after : undefined;
  let neighbor = prev ?? next;
  if (!copy && next && next.listId === right.listId) neighbor = next;
  const source = neighbor === prev ? left : right;
  if (
    copy &&
    nodes.some(
      (n) =>
        n.listId === source.listId &&
        ((n !== left && n.listRestart !== undefined) ||
          (depth(n) > level && n.listStart !== undefined))
    )
  ) {
    neighbor = undefined;
  }
  const ids = new Map<unknown, string>();
  return nodes.map((n) => {
    if (!n.listType) return n;
    const out = { ...n };
    if (neighbor && source.listId === n.listId) {
      if (copy || neighbor.listId !== n.listId) {
        if (neighbor.listId === undefined) delete out.listId;
        else out.listId = neighbor.listId;
        if (depth(n) === level) {
          delete out.listRestart;
          delete out.listStart;
          if (
            neighbor === next &&
            n === source &&
            next?.listStart !== undefined
          ) {
            out.listStart = next.listStart;
          }
          if (!n.listStyle && neighbor.listStyle) {
            out.listStyle = neighbor.listStyle;
          }
        }
      }
    } else if (copy) {
      const id = ids.get(n.listId) ?? freshId();
      ids.set(n.listId, id);
      out.listId = id;
    }
    return out;
  });
};

const moveRange = (
  editor: Editor,
  from: Editor,
  range: NonNullable<TransferInput['range']>,
  point: Point,
  copy: boolean
) => {
  const { anchor, focus } = range;
  const parent = anchor.path.slice(0, -2);
  if (!pathEquals(parent, focus.path.slice(0, -2)) || point.path.length !== 2) {
    return undefined;
  }
  const start = anchor.path.at(-2);
  const end = focus.path.at(-2);
  if (start === undefined || end === undefined || start > end) return undefined;
  const at = point.path[0];
  const target = childrenGet(editor)[at];
  const container = parent.length ? nodeGet(from, parent) : undefined;
  const siblings =
    container && isElementNode(container)
      ? container.children
      : childrenGet(from);
  const items = siblings.slice(start, end + 1);
  if (
    !target ||
    !items.length ||
    !items.every(isElementNode) ||
    !items[0].listType
  ) {
    return undefined;
  }
  const head = items[0];
  const leaf = head.children[0];
  const last = items.at(-1) ?? head;
  if (
    !isTextNode(leaf) ||
    focus.offset !== getPlainText([last]).length ||
    head.children.length !== 1 ||
    point.offset !== getPlainText([target]).length
  ) {
    return undefined;
  }
  if (
    anchor.path.at(-1) !== 0 ||
    point.path.at(-1) !== 0 ||
    anchor.offset < 0 ||
    anchor.offset > leaf.text.length ||
    target.children.length !== 1 ||
    !isTextNode(target.children[0])
  ) {
    return undefined;
  }
  const empty = !point.offset;
  if (empty && anchor.offset > 0) return undefined;
  if (!copy && !parent.length && at >= start && at <= end) return refused;
  const neighbor = empty ? childrenGet(editor)[at - 1] : target;
  const join = neighbor?.listType === head.listType;
  const shift = target.listType ? depth(target) - depth(head) : 0;
  const remap = new Map<unknown, string>();
  const blocks = items.slice(empty ? 0 : 1).map((node) => {
    const out: { listId?: unknown } & ElementNode = {
      ...node,
      indent: Math.max(1, depth(node) + shift),
    };
    if (join && head.listId === node.listId) {
      if (neighbor.listId === undefined) delete out.listId;
      else out.listId = neighbor.listId;
    } else if (copy) {
      const id = remap.get(node.listId) ?? freshId();
      remap.set(node.listId, id);
      out.listId = id;
    }
    return out;
  });
  const commit = editor.tx(
    (tx) => {
      if (empty) nodesReplaceChildren(tx, [], { at: [], count: 1, index: at });
      else {
        textInsertAt(
          tx,
          { offset: point.offset, path: point.path },
          leaf.text.slice(anchor.offset)
        );
      }
      let landing = at + (empty ? 0 : 1);
      if (!copy) {
        const sourcePath = [...parent, start];
        if (empty && sourcePath[0] > at) sourcePath[0] -= 1;
        if (anchor.offset) {
          textDeleteAt(
            tx,
            { offset: anchor.offset, path: [...sourcePath, 0] },
            leaf.text.length - anchor.offset
          );
        }
        const count = items.length - (anchor.offset ? 1 : 0);
        if (
          parent.length &&
          !anchor.offset &&
          items.length === siblings.length
        ) {
          nodesReplaceChildren(tx, [], {
            at: parent.slice(0, -1),
            count: 1,
            index: sourcePath[parent.length - 1],
          });
          if (parent.length === 1 && parent[0] < at) landing -= 1;
        } else if (count) {
          nodesReplaceChildren(tx, [], {
            at: sourcePath.slice(0, -1),
            count,
            index: (sourcePath.at(-1) ?? 0) + (anchor.offset ? 1 : 0),
          });
          if (!parent.length && start < at) landing -= count;
        }
      }
      if (blocks.length) nodesInsert(tx, blocks, { at: [landing] });
    },
    { merge: false, origin: 'transfer:move' }
  );
  return commit
    ? { status: copy ? 'copied' : 'moved', diagnostics: [] }
    : refused;
};
export function transferList(
  editor: Editor,
  input: TransferInput | undefined,
  intent: 'copy' | 'move',
  next: (input: TransferInput) => unknown
) {
  if (!input?.to) return undefined;
  if (editor.state.readOnly) return refused;
  const from = input.from ?? editor;
  const same = from.getSession() === editor.getSession();
  const copy = intent === 'copy' || !same;
  const { to } = input;
  if (typeof to === 'object' && 'point' in to) {
    return input.range
      ? moveRange(editor, from, input.range, to.point, copy)
      : undefined;
  }
  const source = childrenGet(from);
  const target = childrenGet(editor);
  const indices = new Set<number>();
  const keys = input.nodes ?? transferNodes(from);
  for (const key of keys) {
    const path = nodesPath(from, key);
    if (path?.length !== 1) return undefined;
    const index = path[0];
    const node = source[index];
    if (!node) return undefined;
    indices.add(index);
    if (node.listType) {
      for (
        let i = index + 1;
        i < source.length && depth(source[i]) > depth(node);
        i++
      ) {
        indices.add(i);
      }
    }
  }
  const sorted = [...indices].sort((a, b) => a - b);
  const nodes = sorted.map((i) => source[i]);
  if (!nodes.some((n) => n.listType)) return undefined;
  const level = Math.min(...nodes.filter((n) => n.listType).map(depth));
  let gap: number;
  if (typeof to === 'string') {
    gap = to === 'next' ? (sorted.at(-1) ?? 0) + 2 : sorted[0] - 1;
    if (gap < 0 || gap > target.length) return refused;
    if (to === 'previous') {
      while (gap > 0 && depth(target[gap]) > level) gap -= 1;
    }
  } else {
    if (!['before', 'after'].includes(to.edge)) return undefined;
    const path = nodesPath(editor, to.key);
    if (!path) return undefined;
    if (path.length > 1) {
      if (copy || !same) return undefined;
      const parent = path.slice(0, -1);
      const siblings = nodesChildren(editor, parent);
      let index = (path.at(-1) ?? 0) + (to.edge === 'after' ? 1 : 0);
      const deeper = () => {
        const child = siblings[index];
        return child && isElementNode(child) && depth(child) > level;
      };
      if (!deeper()) return undefined;
      while (deeper()) index += 1;
      return next({
        ...input,
        nodes: sorted.map((i) => from.key([i])),
        to: { edge: 'after', key: editor.key([...parent, index - 1]) },
      });
    }
    gap = path[0] + (to.edge === 'after' ? 1 : 0);
  }
  const within = source === target;
  const rawGap = gap;
  if (!copy) while (gap < target.length && depth(target[gap]) > level) gap += 1;
  const edge =
    gap !== rawGap ||
    to === 'next' ||
    (typeof to === 'object' && to.edge === 'after')
      ? 'after'
      : 'before';
  const hitIndex = gap - (edge === 'after' ? 1 : 0);
  const hit = target[hitIndex];
  if (!hit) return refused;
  if (within) {
    const admission = transferCheck(
      editor,
      {
        nodes:
          copy && indices.has(hitIndex)
            ? keys
            : sorted.map((i) => editor.key([i])),
        to: { edge, key: editor.key([hitIndex]) },
      },
      { intent }
    );
    if (!admission.admitted && !(copy && admission.reason === 'no-op')) {
      return refused;
    }
  }
  const beside = (direction: 1 | -1) => {
    for (
      let i = gap + (direction === 1 ? 0 : -1);
      i >= 0 && i < target.length;
      i += direction
    ) {
      if (within && !copy && indices.has(i)) continue;
      countWork('list.adopt');
      const n = target[i];
      if (depth(n) > level) continue;
      return depth(n) === level ? n : undefined;
    }
    return undefined;
  };
  const before = beside(-1);
  const after =
    before?.listType === nodes.find((n) => depth(n) === level)?.listType && copy
      ? undefined
      : beside(1);
  const landed = adopt(nodes, before, after, copy);
  const destination =
    gap - (within && !copy ? sorted.filter((i) => i < gap).length : 0);
  const commit = editor.tx(
    (tx) => {
      if (copy) nodesInsert(tx, landed, { at: [destination] });
      else {
        const current = [...sorted];
        const order = sorted.map((_, i) => i);
        if (within && sorted[0] < destination) order.reverse();
        for (const i of order) {
          const src = current[i];
          const dest = destination + i;
          if (!within || src !== dest) {
            nodesMove(tx, { at: [src], to: [dest], root: from.state.root });
          }
          if (within) {
            for (const j of order) {
              if (current[j] > src) current[j] -= 1;
              if (current[j] >= dest) current[j] += 1;
            }
          }
        }
        for (const [i, n] of landed.entries()) {
          const patch: Record<string, unknown> = {};
          for (const k of ['listId', 'listStyle', 'listStart', 'listRestart']) {
            if (n[k] !== nodes[i][k]) patch[k] = n[k];
          }
          if (Object.keys(patch).length) {
            nodesSet(tx, patch, { at: [destination + i] });
          }
        }
      }
    },
    { origin: `transfer:${intent}`, merge: false }
  );
  return commit
    ? { status: copy ? 'copied' : 'moved', diagnostics: [] }
    : refused;
}
