import {
  type TextNode,
  type Transaction,
  type Path,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Descendant,
  type DocumentValue,
  type Point,
  pathEquals,
  type Editor,
  pathCompare,
  type Selection as CoreSelection,
  SelectionApi,
  type ElementNode,
  LockPolicyPort,
} from '../../core';

function hasSameLeafMarksForMerge(a: TextNode, b: TextNode): boolean {
  const aKeys = Object.keys(a).filter(
    (k) => k !== 'text' && a[k] !== undefined
  );
  const bKeys = Object.keys(b).filter(
    (k) => k !== 'text' && b[k] !== undefined
  );
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.is(a[k], b[k])) return false;
  }
  return true;
}

export function mergeAdjacentEqualMarkLeaves(
  tx: Transaction,
  parentPath: Path,
  root?: string
): void {
  if (parentPath.length === 0) return;
  const initial = getNodeAtDoc(tx.getValue(), parentPath, root);
  if (!initial || !isElementNode(initial) || initial.children.length <= 1) {
    return;
  }
  for (let i = initial.children.length - 1; i >= 1; i -= 1) {
    const live = getNodeAtDoc(tx.getValue(), parentPath, root);
    if (!live || !isElementNode(live) || i >= live.children.length) continue;
    const left = live.children[i - 1];
    const right = live.children[i];
    if (
      isTextNode(left) &&
      isTextNode(right) &&
      hasSameLeafMarksForMerge(left, right)
    ) {
      tx.joinNodes([...parentPath, i], root);
    }
  }
}

export function collectBlockTextLeaves(
  node: Descendant,
  prefix: Path,
  out: Array<readonly [TextNode, Path]> = []
): Array<readonly [TextNode, Path]> {
  if (isTextNode(node)) {
    out.push([node, prefix]);
    return out;
  }
  if (isElementNode(node)) {
    for (let i = 0; i < node.children.length; i += 1) {
      collectBlockTextLeaves(node.children[i], [...prefix, i], out);
    }
  }
  return out;
}

export function calcFlatOffsetInParent(
  doc: DocumentValue,
  parentPath: Path,
  point: Point,
  root?: string
): number {
  const parent = getNodeAtDoc(doc, parentPath, root);
  if (!parent || !isElementNode(parent)) return point.offset;
  let acc = 0;
  for (const [leaf, p] of collectBlockTextLeaves(parent, parentPath)) {
    if (pathEquals(p, point.path)) {
      return acc + Math.max(0, Math.min(point.offset, leaf.text.length));
    }
    acc += leaf.text.length;
  }
  return acc;
}

export function resolveFlatOffsetInParent(
  doc: DocumentValue,
  parentPath: Path,
  flatOffset: number,
  edge: 'end' | 'start',
  root?: string
): Point | null {
  const parent = getNodeAtDoc(doc, parentPath, root);
  if (!parent || !isElementNode(parent)) return null;
  const leaves = collectBlockTextLeaves(parent, parentPath);
  if (leaves.length === 0) return null;
  let acc = 0;
  for (const [leaf, p] of leaves) {
    const nextAcc = acc + leaf.text.length;
    if (
      edge === 'start'
        ? flatOffset >= acc && flatOffset < nextAcc
        : flatOffset >= acc && flatOffset <= nextAcc
    ) {
      return { offset: flatOffset - acc, path: p };
    }
    acc = nextAcc;
  }
  const last = leaves.at(-1);
  return last ? { offset: last[0].text.length, path: last[1] } : null;
}

export function applySelectionMarkValue(
  editor: Editor,
  key: string,
  value: unknown
): boolean {
  const sel = editor.read.selection();
  if (!sel || sel.kind !== 'text') return false;
  const { anchor, focus } = sel;
  const cmp = pathCompare(anchor.path, focus.path);
  if (cmp === 0 && anchor.offset === focus.offset) {
    const nextMarks: Record<string, unknown> = { ...editor.read.marks() };
    if (value === undefined) delete nextMarks[key];
    else nextMarks[key] = value;
    return (
      editor.tx((tx) => {
        tx.setStoredMarks(Object.keys(nextMarks).length > 0 ? nextMarks : null);
      }) !== null
    );
  }
  const backward = cmp > 0 || (cmp === 0 && anchor.offset > focus.offset);
  const start = backward ? focus : anchor;
  const end = backward ? anchor : focus;
  const leafEntries: Array<readonly [TextNode, Path]> = [];
  for (const [node, path] of editor.read.nodes({ root: sel.root })) {
    if (!isTextNode(node)) continue;
    if (pathCompare(path, start.path) < 0) continue;
    if (pathCompare(path, end.path) > 0) break;
    leafEntries.push([node, path]);
  }
  if (leafEntries.length === 0) return false;
  const patch = { [key]: value };
  const startParent = start.path.slice(0, -1);
  const endParent = end.path.slice(0, -1);
  return (
    editor.tx((tx) => {
      const startFlat = calcFlatOffsetInParent(
        tx.getValue(),
        startParent,
        start,
        sel.root
      );
      const endFlat = calcFlatOffsetInParent(
        tx.getValue(),
        endParent,
        end,
        sel.root
      );
      const touchedParents = new Map<string, Path>();
      let firstTarget: Path | null = null;
      let lastTarget: Path | null = null;
      let lastTargetLen = 0;

      for (let i = leafEntries.length - 1; i >= 0; i -= 1) {
        const [leaf, path] = leafEntries[i];
        const len = leaf.text.length;
        const from =
          pathCompare(path, start.path) === 0
            ? Math.max(0, Math.min(start.offset, len))
            : 0;
        const to =
          pathCompare(path, end.path) === 0
            ? Math.max(from, Math.min(end.offset, len))
            : len;
        if (from === to && len > 0) continue;
        if (to < len) tx.splitLeaf(path, to, sel.root);
        if (from > 0) tx.splitLeaf(path, from, sel.root);
        const target: Path =
          from > 0 ? [...path.slice(0, -1), (path.at(-1) ?? 0) + 1] : path;
        tx.setLeafMarks(target, patch, sel.root);
        const parent = target.slice(0, -1);
        touchedParents.set(parent.join(','), parent);
        if (lastTarget === null) {
          lastTarget = target;
          lastTargetLen = to - from;
        }
        firstTarget = target;
      }

      for (const parentPath of touchedParents.values()) {
        mergeAdjacentEqualMarkLeaves(tx, parentPath, sel.root);
      }

      if (firstTarget && lastTarget) {
        const nextStart = resolveFlatOffsetInParent(
          tx.getValue(),
          startParent,
          startFlat,
          'start',
          sel.root
        ) ?? { offset: 0, path: firstTarget };
        const nextEnd = resolveFlatOffsetInParent(
          tx.getValue(),
          endParent,
          endFlat,
          'end',
          sel.root
        ) ?? { offset: lastTargetLen, path: lastTarget };
        tx.setSelection({
          anchor: backward ? nextEnd : nextStart,
          focus: backward ? nextStart : nextEnd,
          kind: 'text',
          ...(sel.root !== undefined ? { root: sel.root } : {}),
        });
      }
    }) !== null
  );
}

export const getSelectionRoot = (
  sel: CoreSelection | null | undefined
): string | undefined => {
  if (!sel) return undefined;
  return SelectionApi.root(sel);
};

export type BlockStyleTarget = {
  at?: Path | { id: string };
  match?: (node: ElementNode, path: Path) => boolean;
};
export function setBlockProps(
  editor: Editor,
  props:
    | Readonly<Record<string, unknown>>
    | ((block: ElementNode) => Readonly<Record<string, unknown>>),
  opts?: BlockStyleTarget
): boolean {
  const at = opts?.at;
  const byId = at && 'id' in at ? editor.read.nodes.byId(at.id) : undefined;
  if (at && 'id' in at && !byId) return false;
  const sel = editor.read.selection();
  const root = byId?.root ?? getSelectionRoot(sel);
  const target = byId?.path ?? (at && !('id' in at) ? at : (sel ?? [0]));
  const blocks = editor.read.nodes.blocks({ at: target, mode: 'lowest', root });
  return (
    editor.tx((tx) => {
      for (const [node, path] of blocks) {
        if (
          !writableFormatTarget(editor, tx.getValue(), path, root) ||
          (opts?.match && !opts.match(node, path))
        ) {
          continue;
        }
        tx.setNodeProps(
          path,
          typeof props === 'function' ? props(node) : props,
          root
        );
      }
    }) !== null
  );
}

export const toggleMarkOnSelection = (editor: Editor, key: string): boolean => {
  const sel = editor.read.selection();
  const leaf =
    sel?.kind === 'text' ? editor.read.node(sel.anchor.path, sel.root) : null;
  return applySelectionMarkValue(
    editor,
    key,
    leaf && isTextNode(leaf) && leaf[key] ? undefined : true
  );
};

export function readSelectionMarkValue(editor: Editor, key: string): unknown {
  const sel = editor.read.selection();
  if (!sel || sel.kind !== 'text') return undefined;
  const stored = editor.read.marks();
  if (stored && Object.hasOwn(stored, key)) {
    return stored[key];
  }
  const leaf = editor.read.node(sel.anchor.path, sel.root);
  if (!leaf || !isTextNode(leaf)) return undefined;
  return (leaf as Record<string, unknown>)[key];
}

export function readSelectionBlockValue<T = unknown>(
  editor: Editor,
  key: string
): T | undefined {
  const sel = editor.read.selection();
  const root = getSelectionRoot(sel);
  const blockPath =
    sel?.kind === 'text' && sel.anchor.path.length > 0
      ? sel.anchor.path.length > 1
        ? sel.anchor.path.slice(0, -1)
        : [sel.anchor.path[0]]
      : sel?.kind === 'node' && sel.paths.length > 0
        ? sel.paths[0]
        : [0];
  const block = editor.read.node(blockPath, root) as Record<
    string,
    unknown
  > | null;
  return block?.[key] as T | undefined;
}

export function writableFormatTarget(
  editor: Editor,
  doc: DocumentValue,
  path: Path,
  root?: string
) {
  if (editor.getPort(LockPolicyPort)?.isPathLocked(path, root)) return false;
  for (let i = path.length; i > 0; i--) {
    const n = getNodeAtDoc(doc, path.slice(0, i), root);
    if (!n || !isElementNode(n)) continue;
    const def = editor.kit.schema.nodes.get(n.type);
    if (n.locked || def?.readOnly || (def?.void && !def.markableVoid)) {
      return false;
    }
  }
  return true;
}
