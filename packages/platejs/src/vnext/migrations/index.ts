import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  isElementNode,
  isTextNode,
  type Step,
} from '../core';

export interface MigrationStep<T = DocumentValue> {
  readonly fromVersion: number;
  readonly migrate: (doc: T) => T;
  readonly name?: string;
  readonly toVersion: number;
}

export interface DocumentMigrationPlan<T = DocumentValue> {
  readonly latestVersion: number;
  readonly steps: ReadonlyArray<MigrationStep<T>>;
}

export function defineDocumentMigrations<T = DocumentValue>(
  steps: ReadonlyArray<MigrationStep<T>>
): DocumentMigrationPlan<T> {
  const sorted = steps.slice().sort((a, b) => a.fromVersion - b.fromVersion);
  const latestVersion = sorted.at(-1)?.toVersion ?? 0;
  return { latestVersion, steps: sorted };
}

export function migrateDocument<T = DocumentValue>(
  doc: T,
  currentVersion: number,
  plan: DocumentMigrationPlan<T>
): { readonly doc: T; readonly migrated: boolean; readonly version: number } {
  let cur = cloneValue(doc);
  let version = currentVersion;
  let migrated = false;

  for (const step of plan.steps) {
    if (step.fromVersion === version) {
      cur = step.migrate(cur);
      version = step.toVersion;
      migrated = true;
    }
  }
  return { doc: cur, migrated, version };
}

const V54_TYPE_MAP: Readonly<Record<string, string>> = {
  a: 'link',
  ol: 'numbered-list',
  p: 'paragraph',
  ul: 'bulleted-list',
};

function migrateV54Nodes(nodes: readonly Descendant[]): Descendant[] {
  return nodes.map((node) => {
    if (isTextNode(node)) return cloneValue(node);
    const rawType = node.type;
    const mappedType = Object.hasOwn(V54_TYPE_MAP, rawType)
      ? V54_TYPE_MAP[rawType]
      : rawType;
    const nextChildren = isElementNode(node)
      ? migrateV54Nodes(node.children)
      : [{ text: '' }];
    return {
      ...cloneValue(node),
      children: nextChildren.length > 0 ? nextChildren : [{ text: '' }],
      type: mappedType,
    };
  });
}

/**
 * Migrates a legacy v54 stored document (Space v54-65 / Paper) cleanly into
 * Zero-Bridge platejs vNext canonical DocumentValue format.
 */
export function migrateV54ToVNext(
  legacyDoc: DocumentValue | readonly Descendant[]
): DocumentValue {
  const doc: DocumentValue = Array.isArray(legacyDoc)
    ? { children: legacyDoc }
    : (legacyDoc as DocumentValue);

  const nextRoots: Record<string, readonly Descendant[]> = {};
  if (doc.roots) {
    for (const [rootName, rootNodes] of Object.entries(doc.roots)) {
      nextRoots[rootName] = migrateV54Nodes(rootNodes);
    }
  }

  return {
    children: migrateV54Nodes(doc.children),
    meta: {
      ...doc.meta,
      schemaFormat: 'platejs-vnext',
    },
    ...(doc.records ? { records: cloneValue(doc.records) } : {}),
    ...(Object.keys(nextRoots).length > 0 ? { roots: nextRoots } : {}),
  };
}

export interface LegacySyncLogOp {
  readonly index?: number;
  readonly insert?: string | readonly Descendant[];
  readonly kind: string;
  readonly next?: unknown;
  readonly offset?: number;
  readonly path?: readonly number[];
  readonly prev?: unknown;
  readonly removed?: string | readonly Descendant[];
  readonly root?: string;
}

/**
 * Migrates legacy v54 sync-log step records into canonical invertible vNext Steps.
 */
export function migrateSyncLogV54ToVNext(
  legacyOps: readonly LegacySyncLogOp[]
): Step[] {
  const out: Step[] = [];
  for (const op of legacyOps) {
    if (op.kind === 'text-splice' || op.kind === 'spliceText') {
      out.push({
        insert: typeof op.insert === 'string' ? op.insert : '',
        kind: 'spliceText',
        offset: op.offset ?? 0,
        path: op.path ?? [0, 0],
        removed: typeof op.removed === 'string' ? op.removed : '',
        ...(op.root !== undefined ? { root: op.root } : {}),
      });
    } else if (op.kind === 'child-splice' || op.kind === 'spliceChildren') {
      out.push({
        index: op.index ?? 0,
        insert: Array.isArray(op.insert) ? migrateV54Nodes(op.insert) : [],
        kind: 'spliceChildren',
        path: op.path ?? [],
        removed: Array.isArray(op.removed) ? migrateV54Nodes(op.removed) : [],
        ...(op.root !== undefined ? { root: op.root } : {}),
      });
    } else if (op.kind === 'node-props' || op.kind === 'setProps') {
      out.push({
        kind: 'setProps',
        next: (op.next as Record<string, unknown>) ?? {},
        path: op.path ?? [0],
        prev: (op.prev as Record<string, unknown>) ?? {},
        ...(op.root !== undefined ? { root: op.root } : {}),
      });
    }
  }
  return out;
}
