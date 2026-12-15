import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  isElementNode,
  isSafeObjectKey,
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

export type LegacyMigrationInput<T = DocumentValue> =
  | ReadonlyArray<MigrationStep<T>>
  | Readonly<{
      readonly migrations?: ReadonlyArray<MigrationStep<T>>;
      readonly steps?: ReadonlyArray<MigrationStep<T>>;
    }>;

export function defineDocumentMigrations<T = DocumentValue>(
  input: LegacyMigrationInput<T>
): DocumentMigrationPlan<T> {
  const rawSteps = Array.isArray(input)
    ? input
    : ((
        input as {
          steps?: ReadonlyArray<MigrationStep<T>>;
          migrations?: ReadonlyArray<MigrationStep<T>>;
        }
      ).steps ??
      (input as { migrations?: ReadonlyArray<MigrationStep<T>> }).migrations ??
      []);

  const sorted = rawSteps.slice().sort((a, b) => a.fromVersion - b.fromVersion);
  const byFrom = new Map<number, MigrationStep<T>>();
  let latestVersion = 0;

  for (const step of sorted) {
    if (
      !Number.isSafeInteger(step.fromVersion) ||
      !Number.isSafeInteger(step.toVersion) ||
      step.toVersion <= step.fromVersion
    ) {
      throw new Error(
        `Invalid migration step ${step.fromVersion} -> ${step.toVersion}: toVersion must strictly exceed fromVersion`
      );
    }
    if (byFrom.has(step.fromVersion)) {
      throw new Error(
        `Duplicate migration step for version ${step.fromVersion}`
      );
    }
    byFrom.set(step.fromVersion, step);
    if (step.toVersion > latestVersion) latestVersion = step.toVersion;
  }

  // Validate contiguous chain with no gaps between adjacent defined steps
  for (let i = 0; i < sorted.length - 1; i += 1) {
    if (sorted[i].toVersion !== sorted[i + 1].fromVersion) {
      throw new Error(
        `Migration version gap between ${sorted[i].toVersion} and ${sorted[i + 1].fromVersion}`
      );
    }
  }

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
  const visited = new Set<number>([version]);

  while (true) {
    const step = plan.steps.find((s) => s.fromVersion === version);
    if (!step) break;
    if (visited.has(step.toVersion)) {
      throw new Error(`Migration cycle detected at version ${step.toVersion}`);
    }
    cur = step.migrate(cur);
    version = step.toVersion;
    visited.add(version);
    migrated = true;
  }
  return { doc: cur, migrated, version };
}

const V54_TYPE_MAP: Readonly<Record<string, string>> = {
  a: 'link',
  code_block: 'code-block',
  ol: 'numbered-list',
  p: 'paragraph',
  ul: 'bulleted-list',
};

function migrateV54Nodes(nodes: readonly Descendant[]): Descendant[] {
  if (!Array.isArray(nodes)) {
    return [{ children: [{ text: '' }], type: 'paragraph' }];
  }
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

function unwrapPersistedDoc(legacyDoc: unknown): DocumentValue {
  if (Array.isArray(legacyDoc)) {
    return { children: legacyDoc as Descendant[] };
  }
  if (legacyDoc && typeof legacyDoc === 'object') {
    const rec = legacyDoc as Record<string, unknown>;
    if (rec.document && typeof rec.document === 'object') {
      return unwrapPersistedDoc(rec.document);
    }
    const children = Array.isArray(rec.children)
      ? (rec.children as Descendant[])
      : Array.isArray(rec.content)
        ? (rec.content as Descendant[])
        : [{ children: [{ text: '' }], type: 'paragraph' }];
    return {
      children,
      ...(rec.meta && typeof rec.meta === 'object'
        ? { meta: rec.meta as Readonly<Record<string, unknown>> }
        : {}),
      ...(rec.records && typeof rec.records === 'object'
        ? {
            records: rec.records as Readonly<
              Record<string, Readonly<Record<string, unknown>>>
            >,
          }
        : {}),
      ...(rec.roots && typeof rec.roots === 'object'
        ? {
            roots: rec.roots as Readonly<Record<string, readonly Descendant[]>>,
          }
        : {}),
    };
  }
  return { children: [{ children: [{ text: '' }], type: 'paragraph' }] };
}

/**
 * Migrates a legacy v54 stored document (raw nodes, DocumentValue, or PersistedDocument)
 * cleanly into Zero-Bridge platejs vNext canonical DocumentValue format.
 */
export function migrateV54ToVNext(
  legacyDoc:
    | DocumentValue
    | readonly Descendant[]
    | Readonly<{ readonly document: DocumentValue; readonly schema?: unknown }>
): DocumentValue {
  const doc = unwrapPersistedDoc(legacyDoc);

  const nextRoots: Record<string, readonly Descendant[]> = Object.create(
    null
  ) as Record<string, readonly Descendant[]>;
  let rootCount = 0;
  if (doc.roots) {
    for (const rootName of Object.keys(doc.roots)) {
      if (!isSafeObjectKey(rootName) || !Object.hasOwn(doc.roots, rootName)) {
        continue;
      }
      nextRoots[rootName] = migrateV54Nodes(doc.roots[rootName]);
      rootCount += 1;
    }
  }

  return {
    children: migrateV54Nodes(doc.children),
    meta: {
      ...(doc.meta ? cloneValue(doc.meta) : {}),
      schemaFormat: 'platejs-vnext',
    },
    ...(doc.records ? { records: cloneValue(doc.records) } : {}),
    ...(rootCount > 0 ? { roots: nextRoots } : {}),
  };
}

export interface LegacySyncLogOp {
  readonly index?: number;
  readonly insert?: string | readonly Descendant[];
  readonly inserted?: string | readonly Descendant[];
  readonly kind?: string;
  readonly newProperties?: Record<string, unknown>;
  readonly next?: unknown;
  readonly node?: Descendant;
  readonly offset?: number;
  readonly op?: string;
  readonly path?: readonly number[];
  readonly prev?: unknown;
  readonly properties?: Record<string, unknown>;
  readonly removed?: string | readonly Descendant[];
  readonly root?: string;
  readonly text?: string;
}

/**
 * Migrates legacy v54 sync-log step records (both kernel steps and v4 ops) into canonical vNext Steps.
 */
export function migrateSyncLogV54ToVNext(
  legacyOps: readonly LegacySyncLogOp[]
): Step[] {
  const out: Step[] = [];
  for (const op of legacyOps) {
    const tag = op.kind ?? op.op ?? '';
    const insPayload = op.inserted ?? op.insert;

    if (tag === 'text-splice' || tag === 'spliceText') {
      out.push({
        insert: typeof insPayload === 'string' ? insPayload : '',
        kind: 'spliceText',
        offset: op.offset ?? 0,
        path: op.path ? op.path.slice() : [0, 0],
        removed: typeof op.removed === 'string' ? op.removed : '',
        ...(op.root !== undefined ? { root: op.root } : {}),
      });
    } else if (tag === 'insert_text') {
      out.push({
        insert: typeof op.text === 'string' ? op.text : '',
        kind: 'spliceText',
        offset: op.offset ?? 0,
        path: op.path ? op.path.slice() : [0, 0],
        removed: '',
        ...(op.root !== undefined ? { root: op.root } : {}),
      });
    } else if (tag === 'remove_text') {
      out.push({
        insert: '',
        kind: 'spliceText',
        offset: op.offset ?? 0,
        path: op.path ? op.path.slice() : [0, 0],
        removed: typeof op.text === 'string' ? op.text : '',
        ...(op.root !== undefined ? { root: op.root } : {}),
      });
    } else if (tag === 'child-splice' || tag === 'spliceChildren') {
      out.push({
        index: op.index ?? 0,
        insert: Array.isArray(insPayload) ? migrateV54Nodes(insPayload) : [],
        kind: 'spliceChildren',
        path: op.path ? op.path.slice() : [],
        removed: Array.isArray(op.removed) ? migrateV54Nodes(op.removed) : [],
        ...(op.root !== undefined ? { root: op.root } : {}),
      });
    } else if (tag === 'insert_node' && op.node) {
      const fullPath = op.path ?? [0];
      const idx = fullPath.at(-1) ?? 0;
      out.push({
        index: idx,
        insert: migrateV54Nodes([op.node]),
        kind: 'spliceChildren',
        path: fullPath.slice(0, -1),
        removed: [],
        ...(op.root !== undefined ? { root: op.root } : {}),
      });
    } else if (tag === 'remove_node' && op.node) {
      const fullPath = op.path ?? [0];
      const idx = fullPath.at(-1) ?? 0;
      out.push({
        index: idx,
        insert: [],
        kind: 'spliceChildren',
        path: fullPath.slice(0, -1),
        removed: migrateV54Nodes([op.node]),
        ...(op.root !== undefined ? { root: op.root } : {}),
      });
    } else if (
      tag === 'node-props' ||
      tag === 'setProps' ||
      tag === 'set_node'
    ) {
      out.push({
        kind: 'setProps',
        next: cloneValue(
          (op.next as Record<string, unknown>) ?? op.newProperties ?? {}
        ),
        path: op.path ? op.path.slice() : [0],
        prev: cloneValue(
          (op.prev as Record<string, unknown>) ?? op.properties ?? {}
        ),
        ...(op.root !== undefined ? { root: op.root } : {}),
      });
    }
  }
  return out;
}
