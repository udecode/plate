import {
  compareStrings,
  isRecord,
  isReserved,
} from '../../internal/engine-kit';

/** Union of 2 branch rooted document shapes in the workspace branch review inbox and diff summary engine. */
export type BranchRootedDocument =
  | ReadonlyArray<Record<string, unknown>>
  | Readonly<{
      children: ReadonlyArray<Record<string, unknown>>;
      roots?: Readonly<Record<string, ReadonlyArray<Record<string, unknown>>>>;
    }>;

export type DocumentNode = Record<string, unknown>;
export type TextLeaf = DocumentNode & { text: string };

export const MAX_AST_DEPTH = 64;
export const MAX_AST_NODES = 10_000;

export const isTextLeaf = (node: unknown): node is TextLeaf =>
  isRecord(node) && typeof node.text === 'string';
export const isElementNode = (
  node: unknown
): node is DocumentNode & { children: readonly DocumentNode[] } =>
  isRecord(node) && Array.isArray(node.children);
export const getNodeId = ({ id }: DocumentNode): string | null =>
  typeof id === 'string' && id ? id : null;
/** Whether a block is locked by its own flag or by a list of IDs. */
export const isLockedNode = (
  node: DocumentNode,
  lockedIds: ReadonlySet<unknown>
): boolean => node.locked === true || lockedIds.has(node.id);

/** The names of the roots that a block owns, such as the text of a clause. */
export function extractChildRootKeys({
  childRoots,
}: DocumentNode): readonly string[] {
  const keys = isRecord(childRoots) ? Object.values(childRoots) : childRoots;
  if (!Array.isArray(keys)) return [];
  return keys
    .filter((key) => typeof key === 'string' && key && !isReserved(key))
    .sort(compareStrings);
}

export function normalizeRootedDocument(document: BranchRootedDocument): {
  readonly children: readonly DocumentNode[];
  /** All the fields of a document that is an object and not a list of blocks. */
  readonly fields: Readonly<Record<string, unknown>> | null;
  readonly roots: ReadonlyMap<string, readonly DocumentNode[]>;
} {
  const roots = new Map<string, readonly DocumentNode[]>();
  if (!isRecord(document)) {
    const children = Array.isArray(document) ? document : [];
    return { children, fields: null, roots };
  }
  const entries = isRecord(document.roots)
    ? Object.entries(document.roots)
    : [];
  for (const [key, nodes] of entries.sort(([a], [b]) => compareStrings(a, b))) {
    if (!isReserved(key) && Array.isArray(nodes)) roots.set(key, nodes);
  }
  const children = Array.isArray(document.children) ? document.children : [];
  return { children, fields: document, roots };
}
