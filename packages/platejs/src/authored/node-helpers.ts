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
  type Path,
  type Point,
  sameValue,
  schemaFacet,
  type Selection,
  type TextNode,
  pathHasPrevious,
  pathPrevious,
  nodeGet,
} from '../core';
import { isPlainRecord, isReviewMarkKey } from './verdict-helpers';

export { isReviewMarkKey };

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

export function isSingleTextElement(
  editor: Editor | undefined,
  type: string
): boolean {
  if (!editor) return false;
  const nodeDef = editor.state.schema.nodes.get(type);
  if (nodeDef?.content === 'text' && nodeDef.contentMax === 1) {
    return true;
  }
  for (const item of facet(editor, schemaFacet)) {
    if (item.kind !== 'raw') continue;
    const rawSchema =
      item.schema && typeof item.schema === 'object'
        ? (item.schema as {
            readonly elements?: Record<
              string,
              {
                readonly content?: {
                  readonly allowed?: { readonly kind?: string };
                  readonly max?: number;
                };
              }
            >;
          })
        : undefined;
    const elSpec =
      rawSchema?.elements && Object.hasOwn(rawSchema.elements, type)
        ? rawSchema.elements[type]
        : undefined;
    if (
      elSpec?.content &&
      typeof elSpec.content === 'object' &&
      elSpec.content.allowed?.kind === 'text' &&
      elSpec.content.max === 1
    ) {
      return true;
    }
  }
  return false;
}

export function isVoidElementLike(
  editor: Editor | undefined,
  node: Descendant
): boolean {
  if (!isElementNode(node)) return false;
  if (editor?.state.schema.isVoid(node.type)) return true;
  if (editor) {
    for (const item of facet(editor, schemaFacet)) {
      if (item.kind !== 'raw') continue;
      const rawSchema =
        item.schema && typeof item.schema === 'object'
          ? (item.schema as {
              readonly elements?: Record<string, { readonly void?: unknown }>;
            })
          : undefined;
      const elSpec =
        rawSchema?.elements && Object.hasOwn(rawSchema.elements, node.type)
          ? rawSchema.elements[node.type]
          : undefined;
      if (elSpec && Boolean(elSpec.void)) return true;
    }
    if (editor.state.schema.nodes.has(node.type)) {
      return false;
    }
  }
  return (
    node.children.length === 1 &&
    isTextNode(node.children[0]) &&
    node.children[0].text === '' &&
    node.type !== 'paragraph' &&
    node.type !== 'p' &&
    node.type !== 'code'
  );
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
    (child) =>
      isElementNode(child) &&
      !editor?.state.schema.isInline(child.type) &&
      child.type !== 'link' &&
      child.type !== 'a'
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
    if (edge === 'first') {
      for (let i = 0; i < cur.children.length; i += 1) {
        if (!skipStruck || !isStruckNode(cur.children[i])) {
          childIdx = i;
          break;
        }
      }
    } else {
      for (let i = cur.children.length - 1; i >= 0; i -= 1) {
        if (!skipStruck || !isStruckNode(cur.children[i])) {
          childIdx = i;
          break;
        }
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
  if (isTableElement(node)) return true;
  return node.children.some((ch) => containsTableElement(ch));
}

export function getMarkAuthor(
  entry: Readonly<Record<string, unknown>>
): string | null {
  if (typeof entry.author === 'string' && entry.author.length > 0) {
    return entry.author;
  }
  if (typeof entry.authorId === 'string' && entry.authorId.length > 0) {
    return entry.authorId;
  }
  return null;
}

export function getMarkChangeId(
  entry: Readonly<Record<string, unknown>>
): string | null {
  if (typeof entry.change === 'string' && entry.change.length > 0) {
    return entry.change;
  }
  if (typeof entry.id === 'string' && entry.id.length > 0) {
    return entry.id;
  }
  if (typeof entry.groupId === 'string' && entry.groupId.length > 0) {
    return entry.groupId;
  }
  return null;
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
  if (isElementNode(node)) {
    return node.children.some((ch) =>
      hasOtherAuthorMarksInSubtree(ch, actor, ignoreChangeIds)
    );
  }
  return false;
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
    if (!cur) return null;
    if (author !== null && author !== cur) return null;
    author = cur;
  }
  return author;
}

export function nonReviewLeafProps(leaf: TextNode): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(leaf)) {
    if (key === 'text' || isReviewMarkKey(key) || !isSafeObjectKey(key)) {
      continue;
    }
    const val = leaf[key];
    if (val !== undefined && val !== false) {
      out[key] = cloneValue(val);
    }
  }
  return out;
}

export function sameNonReviewMarks(a: TextNode, b: TextNode): boolean {
  const pa = nonReviewLeafProps(a);
  const pb = nonReviewLeafProps(b);
  const aKeys = Object.keys(pa);
  const bKeys = Object.keys(pb);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.hasOwn(pb, k) || !sameValue(pa[k], pb[k])) return false;
  }
  return true;
}

export function sameAllLeafProps(a: TextNode, b: TextNode): boolean {
  const aKeys = Object.keys(a).filter(
    (k) => k !== 'text' && a[k] !== undefined && a[k] !== false
  );
  const bKeys = Object.keys(b).filter(
    (k) => k !== 'text' && b[k] !== undefined && b[k] !== false
  );
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.hasOwn(b, k) || !sameValue(a[k], b[k])) return false;
  }
  return true;
}

export function stripReviewMarksFromNode<T extends Descendant>(node: T): T {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(node)) {
    if (isReviewMarkKey(key) || !isSafeObjectKey(key)) continue;
    const val = (node as Record<string, unknown>)[key];
    if (key === 'children' && Array.isArray(val)) {
      out.children = (val as readonly Descendant[]).map((child) =>
        stripReviewMarksFromNode(child)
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
  const rootNodes =
    root && doc.roots && Object.hasOwn(doc.roots, root)
      ? doc.roots[root]
      : doc.children;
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
        const isVoidLike =
          node.children.length === 1 &&
          isTextNode(node.children[0]) &&
          node.children[0].text === '' &&
          node.type !== 'paragraph' &&
          node.type !== 'p';
        if (
          isVoidLike &&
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
  walk(rootNodes, []);
  return out;
}
