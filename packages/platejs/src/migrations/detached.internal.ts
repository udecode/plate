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
export type NodeEntry<T extends NodeJSON = NodeJSON> = readonly [T, Path];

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

export const toWellFormed = (value: string): string => {
  const native = (value as { toWellFormed?: () => string }).toWellFormed;
  if (typeof native === 'function') return native.call(value);
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd8_00 && code <= 0xdb_ff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc_00 && next <= 0xdf_ff) {
        out += value[i] + value[i + 1];
        i += 1;
      } else {
        out += '\uFFFD';
      }
    } else if (code >= 0xdc_00 && code <= 0xdf_ff) {
      out += '\uFFFD';
    } else {
      out += value[i];
    }
  }
  return out;
};

export const isNonNegativeSafeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export const isSafeNonEmptyKey = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && isSafeObjectKey(value);

export const hasAsciiControl = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
};

export const hasSameLeafMarks = (a: TextNode, b: TextNode): boolean => {
  const ak = Object.keys(a).filter((k) => k !== 'text' && a[k] !== undefined);
  const bk = Object.keys(b).filter((k) => k !== 'text' && b[k] !== undefined);
  return (
    ak.length === bk.length &&
    ak.every((k) => Object.hasOwn(b, k) && sameValue(a[k], b[k]))
  );
};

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

export const pathHasPrevious = (path: Path): boolean =>
  path.length > 0 && (path.at(-1) ?? 0) > 0;

export const pathPrevious = (path: Path): Path => [
  ...path.slice(0, -1),
  (path.at(-1) ?? 1) - 1,
];

const pointCompare = (a: Point, b: Point): number => {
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

export const nodeAt = (
  root: Readonly<{ children: readonly NodeJSON[]; type: string }>,
  path: Path
): NodeJSON | undefined => {
  let current: NodeJSON | Readonly<{ children: readonly NodeJSON[] }> = root;
  for (const idx of path) {
    if (!('children' in current) || !Array.isArray(current.children)) {
      return undefined;
    }
    const next: NodeJSON | undefined = current.children[idx];
    if (!next) return undefined;
    current = next;
  }
  return current === root ? undefined : (current as NodeJSON);
};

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
  const expr =
    parentType === 'root' || parentType === MAIN_ROOT_KEY
      ? (schema.root ?? 'block+')
      : schema.nodes.get(parentType)?.content;
  if (expr === undefined) return true;
  const parentSpec = schema.nodes.get(parentType);
  if (parentSpec?.void) return false;
  const tokens: readonly string[] =
    expr.match(/[A-Za-z_][A-Za-z0-9_-]*/g) ?? [];
  if (tokens.includes(childType)) return true;
  const childSpec = schema.nodes.get(childType);
  const groups = (childSpec?.group ?? (childSpec?.inline ? 'inline' : 'block'))
    .split(/\s+/)
    .filter(Boolean);
  return groups.some((g) => tokens.includes(g));
};

export const schemaHasElementProp = (
  schema: EditorSchema,
  elementType: string,
  propKey: string
): boolean => {
  if (schema.nodes.get(elementType)?.properties?.[propKey]) return true;
  const shared = schema.properties.get(propKey);
  if (!shared?.length) return false;
  return shared.some(
    (spec) => !spec.targets || spec.targets.includes(elementType)
  );
};

export const schemaApplyNodeDefaults = (
  schema: EditorSchema,
  node: ElementNode
): ElementNode => {
  const defaults = schema.nodes.get(node.type)?.defaults;
  if (!defaults) return node;
  let patched: Record<string, Json | undefined> | null = null;
  for (const [k, v] of Object.entries(defaults)) {
    if (!Object.hasOwn(node, k)) {
      patched ??= { ...node };
      patched[k] = v;
    }
  }
  return (patched as ElementNode | null) ?? node;
};

export const isSchemaVoid = (schema: EditorSchema, type: string): boolean =>
  Boolean(schema.nodes.get(type)?.void);

export const isSchemaInline = (schema: EditorSchema, type: string): boolean =>
  Boolean(schema.nodes.get(type)?.inline);

export const schemaAssertDocument = (
  schema: EditorSchema,
  doc: DocumentJSON
): void => {
  const visit = (nodes: readonly NodeJSON[]) => {
    for (const node of nodes) {
      if (isElementNode(node)) {
        if (schema.nodes.size > 0 && !schema.nodes.has(node.type)) {
          throw new Error(`Unknown element type "${node.type}".`);
        }
        const bad = schema.invalid(schema, node);
        if (bad.length > 0) {
          throw new Error(
            `Invalid properties on "${node.type}": ${bad.join(', ')}.`
          );
        }
        visit(node.children);
      } else {
        const bad = schema.invalid(schema, node);
        if (bad.length > 0) {
          throw new Error(`Invalid text marks: ${bad.join(', ')}.`);
        }
      }
    }
  };
  visit(doc.children);
  for (const rc of Object.values(doc.roots ?? {})) visit(rc);
};

export { isElementNode, isTextNode };
