import { getDefined } from '../internal/get-defined';
import { assertJsonNodeShallow, type JsonNode } from './change/tokens';
import { rememberDocumentNode } from './clone';
import { MeasuredSequence } from './measured-sequence';
import { countCoreWork } from './work';

type NodeKind = 'element' | 'text';

export type TreeIndexNode = {
  children?: TreeIndexChildren;
  kind: NodeKind;
  length: number;
  node: JsonNode;
};

export type TreeIndexChildren = MeasuredSequence<TreeIndexNode>;

export type ResolvedTokenEntry = {
  contentFrom: number;
  contentTo: number;
  from: number;
  kind: NodeKind;
  path: readonly number[];
  to: number;
};

export type ResolvedTokenNodeEntry = ResolvedTokenEntry & {
  node: JsonNode;
};

type CursorFrame = {
  children: TreeIndexChildren;
  contentFrom: number;
  index: number;
};

const isTextNode = (node: JsonNode) => typeof node.text === 'string';

export const createTreeIndexNode = (node: JsonNode): TreeIndexNode => {
  assertJsonNodeShallow(node);
  rememberDocumentNode(node);
  if (isTextNode(node)) {
    return { kind: 'text', length: node.text.length + 2, node };
  }

  const children = createTreeIndex(node.children);

  return { children, kind: 'element', length: children.totalLength + 2, node };
};

export const createTreeIndex = (nodes: readonly JsonNode[]) =>
  MeasuredSequence.from(nodes.map(createTreeIndexNode));

const childAtPosition = (
  children: TreeIndexChildren,
  contentFrom: number,
  position: number
) => {
  const found = children.locateWithStart(position - contentFrom);

  return found
    ? {
        child: found.item,
        from: contentFrom + found.start,
        index: found.index,
      }
    : null;
};

const firstIndexTouching = (
  children: TreeIndexChildren,
  contentFrom: number,
  from: number
) => {
  const found = children.locateWithStart(from - contentFrom);

  if (!found) return 0;

  return found.index > 0 && contentFrom + found.start === from
    ? found.index - 1
    : found.index;
};

/** Package-private cursor for resolving token positions against a tree index. */
export class ResolvedTokenCursor {
  private readonly frames: CursorFrame[] = [];
  private readonly tree: TreeIndexChildren;

  constructor(tree: TreeIndexChildren) {
    this.tree = tree;
  }

  childBoundaryAt(position: number) {
    if (position < 0 || position > this.tree.totalLength) return null;

    let children = this.tree;
    let contentFrom = 0;
    const parentPath: number[] = [];

    while (true) {
      const found = childAtPosition(children, contentFrom, position);

      if (found) {
        const { child, from, index } = found;

        if (position === from) {
          return { index, parentPath: [...parentPath] };
        }

        if (
          child.children &&
          from < position &&
          position < from + child.length
        ) {
          parentPath.push(index);
          ({ children } = child);
          contentFrom = from + 1;
          continue;
        }
      }

      return position === contentFrom + children.totalLength
        ? { index: children.size, parentPath: [...parentPath] }
        : null;
    }
  }

  /**
   * Return the deepest sibling run whose nodes together contain a non-empty
   * token range.
   */
  siblingRunCovering(from: number, to: number) {
    if (from < 0 || to <= from || to > this.tree.totalLength) {
      throw new RangeError(`Invalid document range ${from}..${to}.`);
    }

    let children = this.tree;
    let contentFrom = 0;
    const parentPath: number[] = [];

    while (true) {
      const {
        child,
        from: childFrom,
        index: first,
      } = getDefined(childAtPosition(children, contentFrom, from));
      const last = children.locate(to - 1 - contentFrom);

      if (
        first === last &&
        child.children &&
        childFrom < from &&
        to < childFrom + child.length
      ) {
        parentPath.push(first);
        ({ children } = child);
        contentFrom = childFrom + 1;
        continue;
      }

      return { first, from: childFrom, last, parentPath };
    }
  }

  /** Return the outer-to-inner node stack containing one token position. */
  openContextAt(position: number): readonly ResolvedTokenEntry[] {
    if (position < 0 || position > this.tree.totalLength) {
      throw new RangeError(`Invalid document position ${position}.`);
    }

    const entries: ResolvedTokenEntry[] = [];
    const path: number[] = [];
    let children = this.tree;
    let contentFrom = 0;

    while (true) {
      const found = childAtPosition(children, contentFrom, position);

      if (!found) break;
      const { child, from, index } = found;
      const to = from + child.length;

      if (position < from || to < position) break;

      path.push(index);
      entries.push(this.createEntry(child.node, from, to, child.kind, path));

      if (!child.children || position <= from || to <= position) break;

      ({ children } = child);
      contentFrom = from + 1;
    }

    return Object.freeze(entries);
  }

  forEachNodeTouching(
    from: number,
    to: number,
    visitNode: (
      path: readonly number[],
      nodeFrom: number,
      nodeTo: number,
      node: JsonNode
    ) => boolean | void
  ): void {
    if (from < 0 || to < from || to > this.tree.totalLength) {
      throw new RangeError(`Invalid document range ${from}..${to}.`);
    }

    const path: number[] = [];

    const visit = (children: TreeIndexChildren, contentFrom: number) => {
      const first = firstIndexTouching(children, contentFrom, from);

      children.forEach(first, (child, index, start) => {
        const childFrom = contentFrom + start;
        const childTo = childFrom + child.length;

        countCoreWork('tokenRangeVisits');
        if (childFrom > to) return false;
        if (childTo < from) return true;

        path.push(index);

        const descend = visitNode(path, childFrom, childTo, child.node);

        if (descend !== false && child.children) {
          visit(child.children, childFrom + 1);
        }

        path.pop();

        return true;
      });
    };

    visit(this.tree, 0);
  }

  nodeRangesTouching(
    from: number,
    to?: number,
    skipSubtrees?: Readonly<WeakSet<object>>,
    includeNode?: false
  ): readonly ResolvedTokenEntry[];
  nodeRangesTouching(
    from: number,
    to: number,
    skipSubtrees: Readonly<WeakSet<object>> | undefined,
    includeNode: true
  ): readonly ResolvedTokenNodeEntry[];
  nodeRangesTouching(
    from: number,
    to: number,
    skipSubtrees: Readonly<WeakSet<object>> | undefined,
    includeNode: boolean
  ): readonly ResolvedTokenEntry[];
  nodeRangesTouching(
    from: number,
    to = from,
    skipSubtrees?: Readonly<WeakSet<object>>,
    includeNode = false
  ): readonly ResolvedTokenEntry[] {
    const byDepth: ResolvedTokenEntry[][] = [];

    this.forEachNodeTouching(from, to, (path, nodeFrom, nodeTo, node) => {
      const depth = path.length - 1;

      byDepth[depth] ??= [];
      byDepth[depth].push(
        this.createEntry(
          node,
          nodeFrom,
          nodeTo,
          isTextNode(node) ? 'text' : 'element',
          path,
          includeNode
        )
      );

      return !skipSubtrees?.has(node);
    });

    if (byDepth.length <= 1) return byDepth[0] ?? [];

    const out: ResolvedTokenEntry[] = [];

    for (const level of byDepth) {
      if (level) {
        for (const entry of level) out.push(entry);
      }
    }

    return out;
  }

  elementsOpeningIn(
    from: number,
    to: number,
    visit: (node: JsonNode, from: number) => void,
    children: TreeIndexChildren = this.tree,
    base = 0
  ) {
    const first = Math.max(0, children.locate(from - base));

    children.forEach(first, (child, _index, start) => {
      const at = base + start;

      if (at >= to) return false;
      if (child.children && at >= from) visit(child.node, at);
      if (child.children && at + child.length > from) {
        this.elementsOpeningIn(from, to, visit, child.children, at + 1);
      }

      return true;
    });
  }

  nodeStartingAt(position: number) {
    if (
      position < 0 ||
      position > this.tree.totalLength ||
      !this.seek(position)
    ) {
      return null;
    }
    const entry = this.currentEntry();

    return entry?.from === position ? entry : null;
  }

  pointAt(position: number, assoc: -1 | 1 = -1) {
    if (position < 0 || position > this.tree.totalLength) {
      throw new RangeError(`Position ${position} is outside the document.`);
    }

    this.seek(position);

    const containing = this.currentTextContaining(position);

    if (containing) return this.pointIn(containing, position);

    let target = this.findText(position, assoc >= 0);

    if (!target) {
      this.seek(position);
      target = this.findText(position, assoc < 0);
    }

    return target ? this.pointIn(target, position) : null;
  }

  textAt(position: number) {
    if (position < 0 || position > this.tree.totalLength) return null;

    this.seek(position);

    return this.currentTextContaining(position);
  }

  private createEntry(
    node: JsonNode,
    from: number,
    to: number,
    kind: NodeKind,
    path: readonly number[],
    includeNode = false
  ): ResolvedTokenEntry {
    countCoreWork('pathComponents', path.length);
    const entry: {
      contentFrom: number;
      contentTo: number;
      from: number;
      kind: NodeKind;
      node?: JsonNode;
      path: readonly number[];
      to: number;
    } = {
      contentFrom: from + 1,
      contentTo: to - 1,
      from,
      kind,
      path: includeNode ? Object.freeze(path.slice()) : [...path],
      to,
    };

    if (includeNode) entry.node = node;

    return entry;
  }

  private currentEntry() {
    const frame = this.frames.at(-1);

    if (!frame) return null;

    const found = frame.children.atWithStart(frame.index);

    if (!found) return null;

    const path = new Array<number>(this.frames.length);

    for (let i = 0; i < this.frames.length; i += 1) {
      path[i] = this.frames[i].index;
    }

    const from = frame.contentFrom + found.start;

    return this.createEntry(
      found.item.node,
      from,
      from + found.item.length,
      found.item.kind,
      path
    );
  }

  private currentTextContaining(position: number) {
    const entry = this.currentEntry();

    return entry?.kind === 'text' &&
      entry.contentFrom <= position &&
      position <= entry.contentTo
      ? entry
      : null;
  }

  private next() {
    const current = this.currentEntry();
    const currentNode = this.currentNode();

    if (current && currentNode?.children?.size) {
      this.frames.push({
        children: currentNode.children,
        contentFrom: current.from + 1,
        index: 0,
      });

      return true;
    }

    while (this.frames.length > 0) {
      const frame = getDefined(this.frames.at(-1));

      if (frame.index + 1 < frame.children.size) {
        frame.index += 1;

        return true;
      }

      this.frames.pop();
    }

    return false;
  }

  private previous() {
    if (this.frames.length === 0) return false;

    const frame = getDefined(this.frames.at(-1));

    if (frame.index === 0) {
      this.frames.pop();

      return this.frames.length > 0;
    }

    frame.index -= 1;

    while (true) {
      const entry = getDefined(this.currentEntry());
      const node = getDefined(this.currentNode());

      if (!node.children?.size) return true;

      this.frames.push({
        children: node.children,
        contentFrom: entry.from + 1,
        index: node.children.size - 1,
      });
    }
  }

  private currentNode() {
    const frame = this.frames.at(-1);

    return frame?.children.at(frame.index) ?? null;
  }

  private pointIn(entry: ResolvedTokenEntry, position: number) {
    return {
      offset: Math.max(
        0,
        Math.min(
          entry.contentTo - entry.contentFrom,
          position - entry.contentFrom
        )
      ),
      path: [...entry.path],
    };
  }

  private seek(position: number) {
    this.frames.length = 0;

    let children = this.tree;
    let contentFrom = 0;

    while (true) {
      const found = childAtPosition(children, contentFrom, position);

      if (!found) return false;

      const { child, from, index } = found;

      this.frames.push({ children, contentFrom, index });

      if (!child.children || position === from) return true;

      ({ children } = child);
      contentFrom = from + 1;
    }
  }

  private findText(position: number, after: boolean) {
    const matches = (entry: ResolvedTokenEntry | null) =>
      entry?.kind === 'text' &&
      (after ? entry.contentFrom > position : entry.contentTo < position);
    let entry = this.currentEntry();

    if (matches(entry)) return entry;
    while (after ? this.next() : this.previous()) {
      entry = this.currentEntry();
      if (matches(entry)) return entry;
    }

    return null;
  }
}
