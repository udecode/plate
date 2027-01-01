import {
  type DocumentJSON,
  type EditorSchema,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Json,
  type NodeJSON,
  type Span,
  type TextNode,
} from '../core';
import { hasAsciiControl } from '../core/render-values';
import { selectionRoot as coreSelectionRoot } from '../core/tree-selection';
import {
  cloneValue,
  isPlainRecord,
  isSafeObjectKey,
  nodePlainText,
  sameValue,
} from '../interchange/json-helpers';

export {
  cloneValue,
  hasAsciiControl,
  isPlainRecord,
  isSafeObjectKey,
  nodePlainText as nodeText,
  sameValue,
};

export const MAIN_ROOT_KEY = 'main';

export type {
  DocumentJSON as DocumentValue,
  Json as EditorJsonValue,
  NodeJSON as Descendant,
};
export type Path = readonly number[];
type Visitor<T> = (node: T, root: string, path: Path) => void;
export function visitDocument(doc: DocumentJSON, visit: Visitor<NodeJSON>) {
  function walk(nodes: readonly NodeJSON[], root: string, parent: Path) {
    nodes.forEach((node, i) => {
      const path = [...parent, i];
      visit(node, root, path);
      if (isElementNode(node) && Array.isArray(node.children)) {
        walk(node.children, root, path);
      }
    });
  }
  walk(doc.children, MAIN_ROOT_KEY, []);
  for (const [root, nodes] of Object.entries(doc.roots ?? {})) {
    walk(nodes, root, []);
  }
}

export function visitElements(doc: DocumentJSON, visit: Visitor<ElementNode>) {
  visitDocument(doc, (n, r, p) => {
    if (isElementNode(n)) visit(n, r, p);
  });
}

export function mapStable<T>(
  nodes: readonly T[],
  map: (node: T, index: number) => T
): readonly T[] {
  let next: T[] | undefined;
  nodes.forEach((node, i) => {
    const value = map(node, i);
    if (value !== node) (next ??= nodes.slice())[i] = value;
  });
  return next ?? nodes;
}

export type Point = Readonly<{
  offset: number;
  path: Path;
  root?: string;
}>;

export type Range = Readonly<{
  anchor: Point;
  focus: Point;
}>;

export type TextSelection = Readonly<{
  affinity?: 'backward' | 'forward';
  anchor: Point;
  focus: Point;
  kind: 'text';
  marks?: Readonly<Record<string, unknown>>;
  root?: string;
}>;

export type NodeSelection = Readonly<{
  anchorPath?: Path;
  focusPath?: Path;
  kind: 'node';
  mode?: 'block' | 'inline';
  paths: readonly Path[];
  root?: string;
}>;

export type Selection =
  | NodeSelection
  | TextSelection
  | Readonly<{ kind: string; root?: string; [k: string]: unknown }>;

export type SchemaIdentity =
  | Readonly<{
      fingerprint: string;
      id: string;
      kind: 'named';
      version: number;
    }>
  | Readonly<{
      fingerprint?: string;
      id?: string;
      kind: 'anonymous' | 'derived';
      version?: number;
    }>;

const FNV_OFFSET = 0xcb_f2_9c_e4_84_22_23_25n;
const FNV_PRIME = 0x1_00_00_00_01_b3n;
const FNV_MASK = 0xff_ff_ff_ff_ff_ff_ff_ffn;

export const fnv1a64Hex = (input: string): string => {
  let hash = FNV_OFFSET;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * FNV_PRIME) & FNV_MASK;
  }
  return hash.toString(16).padStart(16, '0');
};

const LONE_SURROGATE_RE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export const toWellFormed = (value: string): string => {
  const fn = (value as { toWellFormed?: () => string }).toWellFormed;
  return typeof fn === 'function'
    ? fn.call(value)
    : value.replace(LONE_SURROGATE_RE, '\uFFFD');
};

export const isNonNegativeSafeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export const isSafeNonEmptyKey = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && isSafeObjectKey(value);

export function hasSameLeafMarks(
  a: TextNode,
  b: TextNode,
  include: (value: unknown) => boolean = (value) => value !== undefined,
  requireOwn = true
) {
  const keys = (node: TextNode) =>
    Object.keys(node).filter((k) => k !== 'text' && include(node[k]));
  const left = keys(a);
  return (
    left.length === keys(b).length &&
    left.every(
      (k) => (!requireOwn || Object.hasOwn(b, k)) && sameValue(a[k], b[k])
    )
  );
}

export function coalesceText(
  nodes: NodeJSON[],
  mode: 'authored' | 'review' = 'authored'
) {
  const include = (v: unknown) =>
    mode === 'review' || (v !== undefined && v !== false);
  let merged: NodeJSON[] | undefined;
  for (const [i, node] of nodes.entries()) {
    const prev = merged ? merged.at(-1) : nodes[i - 1];
    if (
      prev &&
      isTextNode(prev) &&
      isTextNode(node) &&
      hasSameLeafMarks(prev, node, include)
    ) {
      merged ??= nodes.slice(0, i);
      merged[merged.length - 1] = { ...prev, text: prev.text + node.text };
    } else merged?.push(node);
  }
  return merged ?? nodes;
}

export const cloneRecordSet = <T>(recordSet: T): T => cloneValue(recordSet);

export const validateSharedStateRecords = (records: unknown): void => {
  if (records === undefined) return;
  if (!isPlainRecord(records)) {
    throw new Error('Document field "records" must be an object.');
  }

  for (const [collection, entries] of Object.entries(records)) {
    if (!collection.length || !isSafeObjectKey(collection)) {
      throw new Error(
        `Invalid shared-state record collection "${collection}".`
      );
    }

    if (!isPlainRecord(entries)) {
      throw new Error(
        `Shared-state record collection "${collection}" must be an object.`
      );
    }

    for (const [id, entry] of Object.entries(entries)) {
      if (!id.length || !isSafeObjectKey(id)) {
        throw new Error(
          `Invalid shared-state record key "${id}" in "${collection}".`
        );
      }

      if (!isPlainRecord(entry)) {
        throw new Error(
          `Shared-state record "${collection}.${id}" must be an object.`
        );
      }

      if (collection === 'shared-state') {
        for (const key of Object.keys(entry)) {
          if (key !== 'value' && key !== 'writeId') {
            throw new Error(
              `Invalid shared-state register "${id}": unsupported field "${key}".`
            );
          }
        }
        if (!Object.hasOwn(entry, 'value') || entry.value === undefined) {
          throw new Error(
            `Invalid shared-state register "${id}": missing "value".`
          );
        }

        if (
          Object.hasOwn(entry, 'writeId') &&
          (typeof entry.writeId !== 'string' || entry.writeId.length === 0)
        ) {
          throw new Error(
            `Invalid shared-state register "${id}": "writeId" must be a non-empty string.`
          );
        }
      }
    }
  }
};

const isPoint = (value: unknown): value is Point =>
  typeof value === 'object' &&
  value !== null &&
  Array.isArray((value as { path?: unknown }).path) &&
  typeof (value as { offset?: unknown }).offset === 'number';

export const isRange = (value: unknown): value is Range =>
  typeof value === 'object' &&
  value !== null &&
  isPoint((value as { anchor?: unknown }).anchor) &&
  isPoint((value as { focus?: unknown }).focus);

export const isTextSelection = (value: unknown): value is TextSelection =>
  typeof value === 'object' &&
  value !== null &&
  (value as { kind?: unknown }).kind === 'text' &&
  isRange(value);

export const isNodeSelection = (value: unknown): value is NodeSelection =>
  typeof value === 'object' &&
  value !== null &&
  (value as { kind?: unknown }).kind === 'node' &&
  Array.isArray((value as { paths?: unknown }).paths);

export const selectionRoot = (value: unknown): string | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const rec = value as {
    root?: unknown;
  };
  if (typeof rec.root === 'string') return rec.root;
  if (isRange(value)) return coreSelectionRoot(value as unknown as Span);
  return undefined;
};

export const pathCompare = (a: Path, b: Path): number => {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
};

export const pathEquals = (a: Path, b: Path): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

export const pathIsAncestor = (a: Path, b: Path): boolean =>
  a.length < b.length && a.every((v, i) => v === b[i]);

export const pathIsAfter = (a: Path, b: Path): boolean => pathCompare(a, b) > 0;

export const pathIsCommon = (a: Path, b: Path): boolean =>
  pathEquals(a, b) || pathIsAncestor(a, b);

export const pointCompare = (a: Point, b: Point): number => {
  const pc = pathCompare(a.path, b.path);
  if (pc !== 0) return pc;
  return a.offset === b.offset ? 0 : a.offset < b.offset ? -1 : 1;
};

export const pointEquals = (a: Point, b: Point): boolean =>
  (a.root ?? undefined) === (b.root ?? undefined) &&
  a.offset === b.offset &&
  pathEquals(a.path, b.path);

export const rangeEquals = (a: Range, b: Range): boolean =>
  pointEquals(a.anchor, b.anchor) && pointEquals(a.focus, b.focus);

export const rangeIsBackward = (range: Range): boolean =>
  pointCompare(range.anchor, range.focus) > 0;

export const rangeEdges = (range: Range): readonly [Point, Point] =>
  rangeIsBackward(range)
    ? [range.focus, range.anchor]
    : [range.anchor, range.focus];

export function findEdgeText(
  nodes: readonly NodeJSON[],
  parent: Path,
  back = false,
  start = back ? nodes.length - 1 : 0
): { offset: number; path: Path } | null {
  for (let i = start; i >= 0 && i < nodes.length; i += back ? -1 : 1) {
    const node = nodes[i];
    const path = [...parent, i];
    if (isTextNode(node)) return { offset: back ? node.text.length : 0, path };
    if (isElementNode(node)) {
      const found = findEdgeText(node.children, path, back);
      if (found) return found;
    }
  }
  return null;
}

export function nodeAt(children: readonly NodeJSON[], path: Path) {
  let node: NodeJSON | undefined;
  let nodes = children;
  for (const index of path) {
    node = nodes[index];
    if (!node) return undefined;
    nodes = Array.isArray(node.children) ? node.children : [];
  }
  return node;
}

export const selectionNodes = (
  paths: readonly Path[],
  options?: Readonly<{ mode?: 'block' | 'inline'; root?: string }>
): NodeSelection => {
  const sorted = [...paths].sort(pathCompare);
  const deduped: Path[] = [];
  for (const p of sorted) {
    if (
      deduped.some((prev) => pathEquals(prev, p) || pathIsAncestor(prev, p))
    ) {
      continue;
    }

    deduped.push(p);
  }
  return {
    kind: 'node',
    ...(options?.mode !== undefined ? { mode: options.mode } : {}),
    paths: deduped,
    ...(options?.root !== undefined ? { root: options.root } : {}),
  };
};

export const schemaAllowsElementType = (
  schema: EditorSchema,
  parentType: string,
  childType: string
): boolean => {
  const parent = schema.nodes.get(parentType);
  const expr =
    parentType === 'root' || parentType === MAIN_ROOT_KEY
      ? (schema.root ?? 'block+')
      : parent?.content;
  if (expr === undefined) return true;
  if (parent?.void) return false;
  const tokens: readonly string[] = expr.match(/[A-Za-z_][\w-]*/g) ?? [];
  const child = schema.nodes.get(childType);
  return (
    tokens.includes(childType) ||
    (child?.group ?? (child?.inline ? 'inline' : 'block'))
      .split(/\s+/)
      .some((g) => g && tokens.includes(g))
  );
};

export const schemaHasElementProp = (
  schema: EditorSchema,
  elementType: string,
  propKey: string
): boolean =>
  Boolean(
    schema.nodes.get(elementType)?.properties?.[propKey] ||
    schema.properties
      .get(propKey)
      ?.some((spec) => !spec.targets || spec.targets.includes(elementType))
  );

export const schemaApplyNodeDefaults = (
  schema: EditorSchema,
  node: ElementNode
): ElementNode => {
  const defaults = schema.nodes.get(node.type)?.defaults;
  if (!defaults) return node;
  let patched: Record<string, Json | undefined> | null = null;
  for (const [k, v] of Object.entries(defaults)) {
    if (!Object.hasOwn(node, k)) (patched ??= { ...node })[k] = v;
  }
  return (patched as ElementNode | null) ?? node;
};

export const isSchemaVoid = (schema: EditorSchema, type: string): boolean =>
  Boolean(schema.nodes.get(type)?.void);

export const isSchemaInline = (schema: EditorSchema, type: string): boolean =>
  Boolean(schema.nodes.get(type)?.inline);

export const schemaValidateNodes = (
  schema: EditorSchema,
  nodes: readonly NodeJSON[]
): string | null => {
  for (const node of nodes) {
    const bad = schema.invalid(schema, node);
    if (isElementNode(node)) {
      if (schema.nodes.size > 0 && !schema.nodes.has(node.type)) {
        return `Unknown element type "${node.type}".`;
      }

      if (bad.length) {
        return `Invalid properties on "${node.type}": ${bad.join(', ')}.`;
      }

      const err = schemaValidateNodes(schema, node.children);
      if (err) return err;
    } else if (bad.length) return `Invalid text marks: ${bad.join(', ')}.`;
  }
  return null;
};

export { isElementNode, isTextNode };
