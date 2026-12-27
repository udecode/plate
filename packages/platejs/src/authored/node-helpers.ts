import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  facet,
  getNodeAtDoc,
  inputRuleFacet,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  nodeGet,
  type Path,
  pathCompare,
  pathEquals,
  pathHasPrevious,
  pathPrevious,
  type Point,
  sameValue,
  schemaFacet,
  type Selection,
  type TextNode,
  type TextSelection,
} from '../core';
import {
  firstNonEmptyString,
  getDocRootNodes,
  isPlainRecord,
  isReviewMarkKey,
} from './verdict-helpers';

export { getDocRootNodes, isReviewMarkKey };

export function getAuthoredEntries(
  node: unknown
): ReadonlyArray<Record<string, unknown>> {
  if (!node || typeof node !== 'object') return [];
  const raw = (node as Record<string, unknown>).authored;
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is Record<string, unknown> =>
    isPlainRecord(item)
  );
}

export function hasAuthoredKind(node: unknown, kind: string): boolean {
  return getAuthoredEntries(node).some((entry) => entry.kind === kind);
}

export function isStruckNode(node: unknown): boolean {
  return hasAuthoredKind(node, 'delete');
}

export function isFormatMark(mark: Readonly<Record<string, unknown>>): boolean {
  return mark.kind === 'format' || mark.kind === 'update';
}

export function isSafePropKey(key: string): boolean {
  return (
    isSafeObjectKey(key) &&
    key !== 'children' &&
    key !== 'text' &&
    key !== 'authored'
  );
}

export function readMarkBeforeValue(
  mark: Readonly<Record<string, unknown>>,
  key: string
): { readonly has: boolean; readonly value: unknown } {
  if (Object.hasOwn(mark, 'before')) return { has: true, value: mark.before };
  if (isPlainRecord(mark.prev) && Object.hasOwn(mark.prev, key)) {
    return { has: true, value: mark.prev[key] };
  }
  return { has: false, value: undefined };
}

export function toAuthoredProp(
  entries: ReadonlyArray<Record<string, unknown>>
): ReadonlyArray<Record<string, unknown>> | undefined {
  return entries.length > 0 ? entries : undefined;
}

export function isEmptyTextBlock(node: unknown): boolean {
  return (
    isElementNode(node) &&
    node.children.length === 1 &&
    isTextNode(node.children[0]) &&
    node.children[0].text.length === 0
  );
}

export function isVoidLikeHeuristic(node: unknown): boolean {
  return (
    isElementNode(node) &&
    isEmptyTextBlock(node) &&
    node.type !== 'paragraph' &&
    node.type !== 'p'
  );
}

export function isInlineOrLinkType(
  editor: Editor | undefined,
  type: string
): boolean {
  return (
    type === 'link' ||
    type === 'a' ||
    Boolean(editor?.state.schema.isInline(type))
  );
}

export function isTablePart(node: unknown): boolean {
  return (
    isTableElement(node) || isTableRowElement(node) || isTableCellElement(node)
  );
}

export function getChildrenAt(
  doc: DocumentValue,
  parentPath: Path,
  root?: string
): readonly Descendant[] {
  if (parentPath.length === 0) return getDocRootNodes(doc, root);
  const parent = getNodeAtDoc(doc, parentPath, root);
  return parent && isElementNode(parent) ? parent.children : [];
}

export function isRequiredPrefixSlot(
  editor: Editor | undefined,
  doc: DocumentValue,
  parentPath: Path,
  idx: number,
  root: string | undefined
): boolean {
  if (!editor) return false;
  if (parentPath.length === 0) {
    return !root && Boolean(editor.state.schema.rootConstraint?.prefix[idx]);
  }
  const parent = getNodeAtDoc(doc, parentPath, root);
  return (
    isElementNode(parent) &&
    Boolean(editor.state.schema.nodes.get(parent.type)?.contentPrefix?.[idx])
  );
}

export function isPathPrefix(prefix: Path, target: Path): boolean {
  return (
    prefix.length <= target.length &&
    prefix.every((seg, i) => target[i] === seg)
  );
}

export function isNextSiblingPath(left: Path, right: Path): boolean {
  return (
    left.length === right.length &&
    left.length > 0 &&
    pathEquals(left.slice(0, -1), right.slice(0, -1)) &&
    (right.at(-1) ?? 0) === (left.at(-1) ?? 0) + 1
  );
}

export function findFirstTextPath(
  nodes: readonly Descendant[],
  prefix: readonly number[] = []
): Path | null {
  for (let i = 0; i < nodes.length; i += 1) {
    const cur = nodes[i];
    const path = [...prefix, i];
    if (isTextNode(cur)) return path;
    if (isElementNode(cur)) {
      const hit = findFirstTextPath(cur.children, path);
      if (hit) return hit;
    }
  }
  return null;
}

export function isCollapsedTextSel(
  sel: Selection | null | undefined
): sel is TextSelection & {
  readonly __collapsed: true;
  readonly kind: 'text';
} {
  return Boolean(
    sel?.kind === 'text' &&
    pathEquals(sel.anchor.path, sel.focus.path) &&
    sel.anchor.offset === sel.focus.offset
  );
}

export function orderRangePoints<
  T extends { readonly offset: number; readonly path: Path },
>(anchor: T, focus: T): readonly [T, T] {
  const cmp = pathCompare(anchor.path, focus.path);
  return cmp < 0 || (cmp === 0 && anchor.offset <= focus.offset)
    ? [anchor, focus]
    : [focus, anchor];
}

export function getSelectionRoot(
  sel: Selection | null | undefined,
  explicitRoot?: string
): string | undefined {
  return (
    explicitRoot ??
    (sel && 'root' in sel && typeof sel.root === 'string'
      ? sel.root
      : undefined)
  );
}

export function compositionPoint(
  editor: Editor,
  point: Point,
  text: string,
  root?: string
) {
  if (
    !pathHasPrevious(point.path) ||
    !isStruckNode(nodeGet(editor, point.path, root))
  ) {
    return point;
  }
  const path = pathPrevious(point.path);
  const before = nodeGet(editor, path, root);
  if (!isTextNode(before) || isStruckNode(before)) return point;
  const source = before.text + text;
  return facet(editor, inputRuleFacet).some(
    ({ on, match }) =>
      (on ?? 'insert') === 'insert' && match && source.match(match)
  )
    ? { path, offset: before.text.length }
    : point;
}

const findRawSchemaElement = (
  editor: Editor | undefined,
  type: string
): Readonly<Record<string, unknown>> | undefined => {
  if (!editor) return undefined;
  for (const item of facet(editor, schemaFacet)) {
    if (item.kind !== 'raw') continue;
    const rawSchema =
      item.schema && typeof item.schema === 'object'
        ? (item.schema as {
            readonly elements?: Record<string, Record<string, unknown>>;
          })
        : undefined;
    if (rawSchema?.elements && Object.hasOwn(rawSchema.elements, type)) {
      return rawSchema.elements[type];
    }
  }
  return undefined;
};

export function isSingleTextElement(
  editor: Editor | undefined,
  type: string
): boolean {
  if (!editor) return false;
  const nodeDef = editor.state.schema.nodes.get(type);
  if (nodeDef?.content === 'text' && nodeDef.contentMax === 1) {
    return true;
  }
  const elSpec = findRawSchemaElement(editor, type) as
    | {
        readonly content?: {
          readonly allowed?: { readonly kind?: string };
          readonly max?: number;
        };
      }
    | undefined;
  return Boolean(
    elSpec?.content &&
    typeof elSpec.content === 'object' &&
    elSpec.content.allowed?.kind === 'text' &&
    elSpec.content.max === 1
  );
}

export function isVoidElementLike(
  editor: Editor | undefined,
  node: Descendant
): boolean {
  if (!isElementNode(node)) return false;
  if (editor?.state.schema.isVoid(node.type)) return true;
  if (editor) {
    if (findRawSchemaElement(editor, node.type)?.void) return true;
    if (editor.state.schema.nodes.has(node.type)) return false;
  }
  return isVoidLikeHeuristic(node) && node.type !== 'code';
}

export function isTableElement(
  node: unknown
): node is ElementNode & { readonly type: 'table' } {
  return isElementNode(node) && node.type === 'table';
}

export function isBlockContainerElement(
  editor: Editor | undefined,
  node: Descendant
): boolean {
  if (!isElementNode(node) || node.children.length === 0) return false;
  if (isTableElement(node) || isVoidElementLike(editor, node)) return false;
  return node.children.every(
    (child) => isElementNode(child) && !isInlineOrLinkType(editor, child.type)
  );
}

export function findEdgeContentBlockPath(
  editor: Editor | undefined,
  doc: DocumentValue,
  startPath: Path,
  root: string | undefined,
  edge: 'first' | 'last',
  skipStruck: boolean
): Path | null {
  const curPath = [...startPath];
  for (;;) {
    const cur = getNodeAtDoc(doc, curPath, root);
    if (!cur || !isElementNode(cur)) return null;
    const schemaDef = editor?.state.schema.nodes.get(cur.type);
    const isVoid = schemaDef
      ? Boolean(editor?.state.schema.isVoid(cur.type))
      : isVoidElementLike(editor, cur);
    if (isTableElement(cur) || isVoid || schemaDef?.isolating) {
      return null;
    }
    if (!isBlockContainerElement(editor, cur)) {
      return curPath;
    }
    let childIdx = -1;
    const start = edge === 'first' ? 0 : cur.children.length - 1;
    const step = edge === 'first' ? 1 : -1;
    for (let i = start; i >= 0 && i < cur.children.length; i += step) {
      if (!skipStruck || !isStruckNode(cur.children[i])) {
        childIdx = i;
        break;
      }
    }
    if (childIdx < 0) return null;
    curPath.push(childIdx);
  }
}

export function isTableRowElement(
  node: unknown
): node is ElementNode & { readonly type: 'table-row' | 'tableRow' | 'tr' } {
  if (!isElementNode(node)) return false;
  const t = node.type;
  return t === 'tableRow' || t === 'tr' || t === 'table-row';
}

export function isTableCellElement(node: unknown): node is ElementNode & {
  readonly type: 'tableCell' | 'tableHeaderCell' | 'td' | 'th';
} {
  if (!isElementNode(node)) return false;
  const t = node.type;
  return (
    t === 'tableCell' || t === 'tableHeaderCell' || t === 'td' || t === 'th'
  );
}

export function containsTableElement(node: unknown): boolean {
  if (!isElementNode(node)) return false;
  return isTableElement(node) || node.children.some(containsTableElement);
}

export function getMarkAuthor(
  entry: Readonly<Record<string, unknown>>
): string | null {
  return firstNonEmptyString(entry.author, entry.authorId) ?? null;
}

export function getMarkChangeId(
  entry: Readonly<Record<string, unknown>>
): string | null {
  return firstNonEmptyString(entry.change, entry.id, entry.groupId) ?? null;
}

export function sanitizeStoredMarks(
  marks: Readonly<Record<string, unknown>> | null | undefined
): Record<string, unknown> | null {
  if (!marks) return null;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(marks)) {
    if (key === 'text' || isReviewMarkKey(key) || !isSafeObjectKey(key)) {
      continue;
    }
    const val = marks[key];
    if (val !== undefined && val !== false) {
      out[key] = cloneValue(val);
    }
  }
  return out;
}

export function hasOtherAuthorMarksInSubtree(
  node: Descendant,
  actor: string,
  ignoreChangeIds?: ReadonlySet<string>
): boolean {
  for (const entry of getAuthoredEntries(node)) {
    const cid = getMarkChangeId(entry);
    if (cid && ignoreChangeIds?.has(cid)) continue;
    const author = getMarkAuthor(entry);
    if (author && author !== actor) return true;
  }
  return (
    isElementNode(node) &&
    node.children.some((ch) =>
      hasOtherAuthorMarksInSubtree(ch, actor, ignoreChangeIds)
    )
  );
}

export function getSingleInlineAuthor(
  node: unknown,
  kind:
    | 'delete'
    | 'end'
    | 'format'
    | 'insert'
    | 'join'
    | 'reserve'
    | 'split'
    | 'unwrap'
    | 'update'
    | 'wrap'
): string | null {
  const entries = getAuthoredEntries(node);
  if (entries.length === 0) return null;
  let author: string | null = null;
  for (const entry of entries) {
    if (entry.kind !== kind) return null;
    const cur = getMarkAuthor(entry);
    if (!cur || (author !== null && author !== cur)) return null;
    author = cur;
  }
  return author;
}

export function isStruckBlockWithoutJoin(node: unknown): node is ElementNode {
  return (
    isElementNode(node) && isStruckNode(node) && !hasAuthoredKind(node, 'join')
  );
}

export function samePropsObj(
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>
): boolean {
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  return aKeys.every((k) => Object.hasOwn(b, k) && sameValue(a[k], b[k]));
}

export function nonReviewLeafProps(leaf: TextNode): Record<string, unknown> {
  return sanitizeStoredMarks(leaf) ?? {};
}

export function sameNonReviewMarks(a: TextNode, b: TextNode): boolean {
  return samePropsObj(nonReviewLeafProps(a), nonReviewLeafProps(b));
}

export function sameAllLeafProps(a: TextNode, b: TextNode): boolean {
  const aKeys = Object.keys(a).filter(
    (k) => k !== 'text' && a[k] !== undefined && a[k] !== false
  );
  const bKeys = Object.keys(b).filter(
    (k) => k !== 'text' && b[k] !== undefined && b[k] !== false
  );
  return (
    aKeys.length === bKeys.length &&
    aKeys.every((k) => Object.hasOwn(b, k) && sameValue(a[k], b[k]))
  );
}

export function stripReviewMarksFromNode<T extends Descendant>(node: T): T {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(node)) {
    if (isReviewMarkKey(key) || !isSafeObjectKey(key)) continue;
    const val = (node as Record<string, unknown>)[key];
    if (key === 'children' && Array.isArray(val)) {
      out.children = (val as readonly Descendant[]).map(
        stripReviewMarksFromNode
      );
    } else if (val !== undefined) {
      out[key] = cloneValue(val);
    }
  }
  return out as unknown as T;
}

export function makeCollapsedTextSel(point: Point, root?: string): Selection {
  return {
    anchor: point,
    focus: point,
    kind: 'text',
    ...(root !== undefined ? { root } : {}),
  };
}

export function collectLeafPathsBetween(
  doc: DocumentValue,
  startPath: Path,
  endPath: Path,
  compare: (a: Path, b: Path) => number,
  root?: string
): Array<{ readonly isElement: boolean; readonly path: Path }> {
  const out: Array<{ readonly isElement: boolean; readonly path: Path }> = [];
  const walk = (nodes: readonly Descendant[], prefix: readonly number[]) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const path = [...prefix, i];
      if (isTextNode(node)) {
        if (compare(path, startPath) >= 0 && compare(path, endPath) <= 0) {
          out.push({ isElement: false, path });
        }
      } else if (isElementNode(node)) {
        if (
          isVoidLikeHeuristic(node) &&
          compare(path, startPath) > 0 &&
          compare(path, endPath) < 0
        ) {
          out.push({ isElement: true, path });
        } else {
          walk(node.children, path);
        }
      }
    }
  };
  walk(getDocRootNodes(doc, root), []);
  return out;
}
