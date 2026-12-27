import { compareStrings, isRecord, isPrototypeKey } from '../values';

/** Union of 2 branch rooted document shapes in the workspace branch review inbox and diff summary engine. */
export type BranchRootedDocument =
  | ReadonlyArray<Record<string, unknown>>
  | Readonly<{
      children: ReadonlyArray<Record<string, unknown>>;
      roots?: Readonly<Record<string, ReadonlyArray<Record<string, unknown>>>>;
    }>;

export const MAX_AST_DEPTH = 64;

export const MAX_AST_NODES = 10_000;

export function isTextLeaf(
  node: unknown
): node is Record<string, unknown> & { text: string } {
  return isRecord(node) && typeof node.text === 'string';
}

export function isElementNode(node: unknown): node is Record<
  string,
  unknown
> & {
  children: ReadonlyArray<Record<string, unknown>>;
} {
  return isRecord(node) && Array.isArray(node.children);
}

export function getNodeId(node: Record<string, unknown>): string | null {
  return typeof node.id === 'string' && node.id.length > 0 ? node.id : null;
}

export function extractChildRootKeys(
  node: Record<string, unknown>
): readonly string[] {
  const roots = node.childRoots;
  const keys = Array.isArray(roots)
    ? roots
    : isRecord(roots)
      ? Object.values(roots)
      : [];
  return keys
    .filter(
      (key): key is string =>
        typeof key === 'string' && key.length > 0 && !isPrototypeKey(key)
    )
    .sort(compareStrings);
}

export function normalizeRootedDocument(doc: BranchRootedDocument): {
  readonly children: ReadonlyArray<Record<string, unknown>>;
  readonly isObjectForm: boolean;
  readonly roots: ReadonlyMap<string, ReadonlyArray<Record<string, unknown>>>;
} {
  const roots = new Map<string, ReadonlyArray<Record<string, unknown>>>();
  if (Array.isArray(doc)) {
    return { children: doc, isObjectForm: false, roots };
  }
  const obj = doc as Readonly<{
    children: ReadonlyArray<Record<string, unknown>>;
    roots?: Readonly<Record<string, ReadonlyArray<Record<string, unknown>>>>;
  }>;
  const children = Array.isArray(obj.children) ? obj.children : [];
  if (isRecord(obj.roots)) {
    const keys = Object.keys(obj.roots).sort(compareStrings);
    for (const key of keys) {
      if (isPrototypeKey(key)) continue;
      const val = Object.hasOwn(obj.roots, key) ? obj.roots[key] : undefined;
      if (Array.isArray(val)) {
        roots.set(key, val as ReadonlyArray<Record<string, unknown>>);
      }
    }
  }
  return { children, isObjectForm: true, roots };
}
