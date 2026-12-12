import { DiffMatchPatch, type DiffOp } from 'diff-match-patch-ts';

import type {
  Editor,
  EditorDocumentValue,
  EditorSchemaAssertDocumentOptions,
  EditorStateSchemaApi,
  Value,
} from '../..';
import {
  createInternalDocumentChange,
  DocumentChange,
  getAuthoritativeV4Steps,
  getInternalDocumentChangeEntries,
  getInternalDocumentChangeRecords,
  hasV4StepsSource,
  isLoweredV4DocumentChange,
  isUnboundV4DocumentChange,
  withDocumentChangeV4,
} from '../../core/change/document-change';
import { jsonEqual } from '../../core/change/json';
import { RootChange } from '../../core/change/root-change';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
} from '../../core/change/tokens';
import {
  isEmptyPropDelta,
  type V4Place,
  type V4PropDelta,
  type V4Step,
} from '../../core/change/v4/types';
import { fingerprintEditorJson } from '../../core/json-fingerprint';
import { getCompiledEditorSchema } from '../../core/plugin-registry';
import { recordOpsToJson } from '../../core/record-store';
import { schemaSetValuedResolver } from '../../core/schema-compiler';
import type { SharedRoomHead } from '../../core/shared-room';
import { storedElementIdOf } from '../../core/stored-element-id';
import { snapshotEditorJsonValue } from '../../core/value-codec';
import type { AnyEditor } from '../../interfaces/editor';
import { readNamedRootChildren } from '../../internal/root-location';
import type { ComparisonDocumentIndex } from './comparison-index';
import type {
  ComparedChange,
  Comparison,
  ComparisonSnapshot,
  ComparisonSpan,
  PreparedDiff,
} from './comparison-types';

export type ComparisonDocument<V extends Value = Value> = Pick<
  EditorDocumentValue<V>,
  'children' | 'roots'
>;

export const COMPARISON_POLICY = Object.freeze({
  id: 'structural-diff' as const,
  version: 1 as const,
});

export const COMPARISON_WORD =
  /[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*/gu;

const MAX_TOKEN_CODE = 0xff_ff;
const TEXT_TOKEN = new RegExp(
  String.raw`${COMPARISON_WORD.source}|\s+|.`,
  'gsu'
);

const sharedDmp = new DiffMatchPatch();

sharedDmp.Diff_Timeout = 0.2;

const semanticDiff = (beforeText: string, afterText: string) => {
  const chunks = sharedDmp.diff_main(beforeText, afterText);

  sharedDmp.diff_cleanupSemantic(chunks);

  return chunks;
};

// Each distinct word, whitespace run or other character becomes one UTF-16
// code unit, so the diff never splits a word and its semantic cleanup folds a
// one-token gap, such as a space, between two rewritten words.
export const wordDiff = (
  beforeSegments: readonly string[],
  afterSegments: readonly string[]
): ReadonlyArray<readonly [DiffOp, string]> => {
  const tokens: string[] = [];
  const codes = new Map<string, string>();
  const encode = (texts: readonly string[]) => {
    let encoded = '';

    for (const text of texts) {
      for (const [token] of text.matchAll(TEXT_TOKEN)) {
        let code = codes.get(token);

        if (code === undefined) {
          if (tokens.length > MAX_TOKEN_CODE) return null;
          code = String.fromCharCode(tokens.length);
          tokens.push(token);
          codes.set(token, code);
        }
        encoded += code;
      }
    }

    return encoded;
  };
  const beforeCodes = encode(beforeSegments);
  const afterCodes = encode(afterSegments);

  if (beforeCodes === null || afterCodes === null) {
    return semanticDiff(beforeSegments.join(''), afterSegments.join(''));
  }

  return semanticDiff(beforeCodes, afterCodes).map(([operation, codesText]) => {
    let text = '';

    for (let at = 0; at < codesText.length; at += 1) {
      text += tokens[codesText.charCodeAt(at)];
    }

    return [operation, text] as const;
  });
};

export const stableStringify = (value: unknown): string => {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'undefined';
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }

  return `{${Object.keys(value)
    .sort()
    .map(
      (key) =>
        `${JSON.stringify(key)}:${stableStringify(
          (value as Readonly<Record<string, unknown>>)[key]
        )}`
    )
    .join(',')}}`;
};

export const comparisonHash = (value: unknown) => fingerprintEditorJson(value);

export const comparisonChangeHashPayload = (change: DocumentChange) => {
  try {
    return change.toJSON();
  } catch {
    const records = getInternalDocumentChangeRecords(change);

    return {
      createRoots: [...change.createRoots].sort(),
      deleteRoots: [...change.deleteRoots].sort(),
      ...(records.size > 0 ? { records: recordOpsToJson(records) } : {}),
      roots: [...getInternalDocumentChangeEntries(change)]
        .map(([root, rootChange]) => [root, rootChange.toJSON()] as const)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    };
  }
};

export const detachComparisonEnvelope = (input: unknown): string | null => {
  if (Array.isArray(input) || typeof input !== 'object' || input === null) {
    return null;
  }
  const { meta, records } = input as Readonly<{
    meta?: unknown;
    records?: unknown;
  }>;

  if (meta === undefined && records === undefined) return null;

  return fingerprintEditorJson({
    ...(meta === undefined
      ? {}
      : {
          meta: snapshotEditorJsonValue(meta, 'Comparison document metadata'),
        }),
    ...(records === undefined
      ? {}
      : {
          records: snapshotEditorJsonValue(
            records,
            'Comparison document records'
          ),
        }),
  });
};

export const detachComparisonDocument = <V extends Value>(
  input: unknown,
  schema: EditorStateSchemaApi<V>,
  options?: EditorSchemaAssertDocumentOptions
): ComparisonDocument<V> => {
  const candidate = Array.isArray(input) ? { children: input } : input;

  schema.assertDocument(candidate, options);

  const document = snapshotEditorJsonValue(
    {
      children: candidate.children,
      ...(candidate.roots ? { roots: candidate.roots } : {}),
    },
    'Comparison document'
  ) as ComparisonDocument<V>;

  return document;
};

const scanIds = (
  nodes: readonly JsonNode[],
  onElement: (id: string | undefined) => void
) => {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    onElement(storedElementIdOf(node));
    scanIds(node.children, onElement);
  }
};

const scanDocumentIds = (
  document: JsonEditorValue,
  onElement: (id: string | undefined) => void
) => {
  scanIds(document.children, onElement);
  const { roots } = document;

  if (!roots) return;
  for (const root of Object.keys(roots).sort()) {
    scanIds(readNamedRootChildren(roots, root) ?? [], onElement);
  }
};

const pathKey = (root: string | null, path: readonly number[]) =>
  `${root ?? ''}:${path.join(',')}`;

const stripElementIdsFromNodes = (
  nodes: readonly JsonNode[]
): readonly JsonNode[] =>
  nodes.map((node) => {
    if (!isElementNode(node)) return node;
    const children = stripElementIdsFromNodes(node.children);

    if (storedElementIdOf(node) === undefined && children === node.children) {
      return node;
    }
    const { id: _id, ...rest } = node as Record<string, unknown>;

    return Object.freeze({ ...rest, children });
  });

export type ComparisonElementIdCoverage = 'all' | 'none' | 'partial';

export const comparisonElementIdCoverage = (
  document: JsonEditorValue
): ComparisonElementIdCoverage => {
  let withId = 0;
  let withoutId = 0;

  scanDocumentIds(document, (id) => {
    if (id !== undefined) withId += 1;
    else withoutId += 1;
  });

  if (withId === 0) return 'none';

  return withoutId === 0 ? 'all' : 'partial';
};

export const stripComparisonElementIds = <V extends Value>(
  document: ComparisonDocument<V>
): ComparisonDocument<V> => {
  const { roots } = document;

  return Object.freeze({
    children: stripElementIdsFromNodes(document.children) as V,
    ...(roots
      ? {
          roots: Object.freeze(
            Object.fromEntries(
              Object.keys(roots)
                .sort()
                .map((root) => [
                  root,
                  stripElementIdsFromNodes(
                    readNamedRootChildren(roots, root) ?? []
                  ) as V,
                ])
            )
          ),
        }
      : {}),
  });
};

const nodeAtPath = (
  document: ComparisonDocument,
  root: string | null,
  path: readonly number[]
): JsonNode | undefined => {
  let list: readonly JsonNode[] | undefined =
    root === null
      ? document.children
      : readNamedRootChildren(document.roots, root);
  let current: JsonNode | undefined;

  for (const index of path) {
    current = list?.[index];
    if (!current || !isElementNode(current)) return undefined;
    list = current.children;
  }

  return current;
};

export const reconcileComparisonElementIds = <V extends Value>(
  before: ComparisonDocument<V>,
  after: ComparisonDocument<V>,
  beforeIndex: ComparisonDocumentIndex,
  afterIndex: ComparisonDocumentIndex,
  matchedPairs: ReadonlyArray<readonly [number, number]>,
  mintMissing = true,
  fillPrefix = 'fill.',
  extraUsedIds?: ReadonlySet<string>
): ComparisonDocument<V> => {
  const used = new Set<string>(extraUsedIds);

  scanDocumentIds(before, (id) => {
    if (id !== undefined) used.add(id);
  });

  const matchedIds = new Map<string, string | null>();
  const claimedMatched = new Set<string>();

  for (const [bIndex, aIndex] of matchedPairs) {
    const bMeta = beforeIndex.nodes[bIndex];
    const aMeta = afterIndex.nodes[aIndex];
    const bNode = nodeAtPath(before, bMeta.root, bMeta.path);
    const id = bNode ? storedElementIdOf(bNode) : undefined;
    const key = pathKey(aMeta.root, aMeta.path);

    if (id === undefined) {
      matchedIds.set(key, null);
    } else if (!claimedMatched.has(id)) {
      claimedMatched.add(id);
      used.add(id);
      matchedIds.set(key, id);
    }
  }

  let next = 0;
  const draw = () => {
    while (used.has(`${fillPrefix}${next}`)) next += 1;
    const id = `${fillPrefix}${next}`;

    used.add(id);
    next += 1;

    return id;
  };
  const withoutId = (node: JsonNode, children: readonly JsonNode[]) => {
    if (storedElementIdOf(node) === undefined && children === node.children) {
      return node;
    }
    const { id: _id, ...rest } = node as Record<string, unknown>;

    return Object.freeze({ ...rest, children });
  };
  const fillNodes = (
    nodes: readonly JsonNode[],
    root: string | null,
    prefix: readonly number[]
  ): readonly JsonNode[] =>
    nodes.map((node, index) => {
      if (!isElementNode(node)) return node;
      const path = [...prefix, index];
      const children = fillNodes(node.children, root, path);
      const existing = storedElementIdOf(node);
      const key = pathKey(root, path);

      if (matchedIds.has(key)) {
        const matchedId = matchedIds.get(key);

        if (matchedId === null) return withoutId(node, children);
        if (existing === matchedId && children === node.children) return node;

        return Object.freeze({
          ...node,
          children,
          id: matchedId,
        });
      }

      if (existing !== undefined && !used.has(existing)) {
        used.add(existing);

        return children === node.children
          ? node
          : Object.freeze({ ...node, children });
      }
      if (!mintMissing && existing === undefined) {
        return withoutId(node, children);
      }

      return Object.freeze({
        ...node,
        children,
        id: draw(),
      });
    });

  const afterRoots = after.roots;
  const afterRootKeys = Object.keys(afterRoots ?? {}).sort();
  const children = fillNodes(after.children, null, []) as V;
  const roots =
    afterRoots && afterRootKeys.length > 0
      ? Object.freeze(
          Object.fromEntries(
            afterRootKeys.map((root) => [
              root,
              fillNodes(
                readNamedRootChildren(afterRoots, root) ?? [],
                root,
                []
              ) as V,
            ])
          )
        )
      : undefined;

  return Object.freeze({
    children,
    ...(roots ? { roots } : {}),
  });
};

export const comparisonSnapshotHash = <V extends Value>(
  snapshot: ComparisonSnapshot<V>
): string =>
  fingerprintEditorJson({
    document: snapshot.document,
    envelopeFingerprint: snapshot.envelopeFingerprint,
    schema: snapshot.schema,
  });

export const createComparisonSnapshot = <V extends Value>(
  document: ComparisonDocument<V>,
  schema: EditorStateSchemaApi<V>,
  envelopeFingerprint: string | null
): ComparisonSnapshot<V> =>
  Object.freeze({
    document,
    envelopeFingerprint,
    schema: schema.identity(),
  });

export const comparisonDocumentsEqual = (
  left: ComparisonDocument,
  right: ComparisonDocument
) => jsonEqual(left, right);

export const disjointSets = (count: number) => {
  const parent = Array.from({ length: count }, (_value, index) => index);
  const find = (index: number) => {
    let root = index;

    while (parent[root] !== root) {
      parent[root] = parent[parent[root]];
      root = parent[root];
    }

    return root;
  };

  return {
    find,
    join: (left: number, right: number) => {
      const from = find(left);
      const to = find(right);

      if (from === to) return false;
      parent[from] = to;

      return true;
    },
  };
};

export const spanKey = ({ from, root, to }: ComparisonSpan) =>
  `${root === null ? 'primary' : `named:${root}`}:${from}:${to}`;

export const uniqueSpans = (spans: readonly ComparisonSpan[]) =>
  Object.freeze([
    ...new Map(spans.map((value) => [spanKey(value), value])).values(),
  ]);

export type GroupMerge = Readonly<{
  members: readonly number[];
  owner: number;
}>;

export const mergeGroups = (
  changes: readonly ComparedChange[],
  merges: readonly GroupMerge[]
) => {
  const placed = new Map<number, GroupMerge>();
  const absorbed = new Set<number>();

  for (const merge of merges) {
    placed.set(Math.min(...merge.members), merge);
    for (const member of merge.members) absorbed.add(member);
  }

  return changes.flatMap((change, index) => {
    const merge = placed.get(index);

    if (!merge) return absorbed.has(index) ? [] : [change];
    const merged = merge.members.map((member) => changes[member]);
    const { id } = changes[merge.owner];

    return [
      Object.freeze({
        after: uniqueSpans(merged.flatMap(({ after: spans }) => spans)),
        before: uniqueSpans(merged.flatMap(({ before: spans }) => spans)),
        correspondence: Object.freeze(
          merged.flatMap(({ correspondence }) => correspondence)
        ),
        effects: Object.freeze(merged.flatMap(({ effects }) => effects)),
        id,
        requiredChangeIds: Object.freeze([
          ...new Set(
            merged.flatMap(({ requiredChangeIds }) => requiredChangeIds)
          ),
        ]),
      }),
    ];
  });
};

const createAbortError = () => {
  const error = new Error('The comparison was aborted.');

  error.name = 'AbortError';

  return error;
};

export const assertComparisonActive = (signal?: AbortSignal) => {
  if (signal?.aborted) throw createAbortError();
};

export const yieldComparisonWork = async (signal?: AbortSignal) => {
  assertComparisonActive(signal);
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
  assertComparisonActive(signal);
};

export const validComparison = (comparison: Comparison): boolean => {
  try {
    if (
      !comparison?.before ||
      !comparison.after ||
      !DocumentChange.isDocumentChange(comparison.change) ||
      !Array.isArray(comparison.changes) ||
      !Array.isArray(comparison.diagnostics) ||
      comparison.diagnostics.some(
        (diagnostic) =>
          typeof diagnostic !== 'object' ||
          diagnostic === null ||
          typeof diagnostic.code !== 'string'
      )
    ) {
      return false;
    }

    const prefix = `comparison:${fingerprintEditorJson({
      after: comparisonSnapshotHash(comparison.after),
      before: comparisonSnapshotHash(comparison.before),
      policy: COMPARISON_POLICY,
    })}`;

    if (
      comparison.id !==
      `${prefix}:${fingerprintEditorJson({
        change: comparisonChangeHashPayload(comparison.change),
        changes: comparison.changes,
        diagnostics: comparison.diagnostics,
      })}`
    ) {
      return false;
    }

    return (
      jsonEqual(
        comparison.change.apply(comparison.before.document),
        comparison.after.document
      ) &&
      jsonEqual(
        comparison.change
          .invert(comparison.before.document)
          .apply(comparison.after.document),
        comparison.before.document
      )
    );
  } catch {
    return false;
  }
};

export type InsertedIdPool = Readonly<{
  beforeIds: ReadonlySet<string>;
  usedIds: Set<string>;
}>;

export const collectDocumentElementIds = (
  value: JsonEditorValue
): Set<string> => {
  const ids = new Set<string>();
  const collect = (nodes: readonly JsonNode[]) => {
    for (const node of nodes) {
      if (isElementNode(node)) {
        if (typeof node.id === 'string') ids.add(node.id);
        collect(node.children);
      }
    }
  };

  collect(value.children);
  for (const nodes of Object.values(value.roots ?? {})) collect(nodes);

  return ids;
};

export const renewInsertedIds = (
  editor: AnyEditor,
  before: JsonEditorValue,
  change: DocumentChange,
  mintId?: () => string,
  pool?: InsertedIdPool
): DocumentChange => {
  const compiled = getCompiledEditorSchema(editor);

  if (!compiled.reservedElementId) return change;

  const mintNext = mintId ?? (() => compiled.elementIdMint.next());
  const v4Options = { isSetValued: schemaSetValuedResolver(compiled) };
  const beforeIds = pool?.beforeIds ?? collectDocumentElementIds(before);
  const usedIds = pool?.usedIds ?? new Set(beforeIds);
  const renamed = new Map<string, string>();
  let changed = false;
  const mapId = (id: string): string => {
    if (beforeIds.has(id)) return id;

    let next = renamed.get(id);

    if (!next) {
      next = mintNext();
      while (usedIds.has(next)) next = mintNext();
      usedIds.add(next);
      renamed.set(id, next);
    }
    changed = true;

    return next;
  };
  const mapNode = (node: JsonNode): JsonNode => {
    if (!isElementNode(node)) return node;

    const nextId = typeof node.id === 'string' ? mapId(node.id) : node.id;
    const nextChildren = node.children.map(mapNode);

    if (
      nextId === node.id &&
      nextChildren.every((child, index) => child === node.children[index])
    ) {
      return node;
    }

    return {
      ...node,
      ...(nextId === undefined ? {} : { id: nextId }),
      children: nextChildren,
    };
  };
  const mapPlace = (place: V4Place): V4Place =>
    'id' in place ? { ...place, id: mapId(place.id) } : place;
  const stripIdDelta = (delta: V4PropDelta): V4PropDelta => {
    const hasSet = delta.set !== undefined && Object.hasOwn(delta.set, 'id');
    const hasUnset = delta.unset?.includes('id') ?? false;
    const hasAdd = delta.add !== undefined && Object.hasOwn(delta.add, 'id');
    const hasRemove =
      delta.remove !== undefined && Object.hasOwn(delta.remove, 'id');

    if (!hasSet && !hasUnset && !hasAdd && !hasRemove) return delta;
    changed = true;

    const omitKey = <T extends Readonly<Record<string, unknown>>>(
      record: T | undefined
    ): T | undefined => {
      if (!record) return undefined;
      const entries = Object.entries(record).filter(([key]) => key !== 'id');

      return entries.length > 0
        ? (Object.fromEntries(entries) as T)
        : undefined;
    };
    const nextSet = omitKey(delta.set);
    const nextUnset = delta.unset?.filter((key) => key !== 'id');
    const nextAdd = omitKey(delta.add);
    const nextRemove = omitKey(delta.remove);

    return {
      ...(nextAdd ? { add: nextAdd } : {}),
      ...(nextRemove ? { remove: nextRemove } : {}),
      ...(nextSet ? { set: nextSet } : {}),
      ...(nextUnset && nextUnset.length > 0 ? { unset: nextUnset } : {}),
    };
  };

  const rewriteSteps = (steps: readonly V4Step[]): V4Step[] => {
    const nextSteps: V4Step[] = [];

    for (const step of steps) {
      switch (step.op) {
        case 'insert_text':
        case 'delete_text':
        case 'format_text': {
          nextSteps.push({ ...step, target: mapId(step.target) });
          break;
        }
        case 'insert_node': {
          nextSteps.push({
            ...step,
            node: mapNode(step.node) as JsonElementNode,
            to: mapPlace(step.to),
          });
          break;
        }
        case 'remove_node': {
          nextSteps.push({ ...step, id: mapId(step.id) });
          break;
        }
        case 'move_node': {
          nextSteps.push({
            ...step,
            id: mapId(step.id),
            to: mapPlace(step.to),
          });
          break;
        }
        case 'split_node': {
          nextSteps.push({
            ...step,
            id: mapId(step.id),
            newId: mapId(step.newId),
          });
          break;
        }
        case 'join_nodes': {
          nextSteps.push({
            ...step,
            source: mapId(step.source),
            target: mapId(step.target),
          });
          break;
        }
        case 'set_props': {
          const delta = stripIdDelta(step);

          if (!isEmptyPropDelta(delta)) {
            nextSteps.push({ ...delta, id: mapId(step.id), op: 'set_props' });
          }
          break;
        }
        case 'wrap_inline': {
          nextSteps.push({
            ...step,
            node: mapNode(step.node) as JsonElementNode,
            target: mapId(step.target),
          });
          break;
        }
        case 'unwrap_inline': {
          nextSteps.push({
            ...step,
            id: mapId(step.id),
            parent: mapId(step.parent),
          });
          break;
        }
        case 'create_root':
        case 'delete_root':
        case 'patch_record': {
          nextSteps.push(step);
          break;
        }
      }
    }

    return nextSteps;
  };

  if (!isUnboundV4DocumentChange(change)) {
    let strippedIdProp = false;
    const rewriteRoot = <T>(value: T): T => {
      if (Array.isArray(value)) return value.map(rewriteRoot) as T;
      if (!value || typeof value !== 'object') return value;

      const record = value as Record<string, unknown>;

      if (
        typeof record.length === 'number' &&
        record.properties &&
        typeof record.properties === 'object' &&
        Array.isArray((record.properties as Record<string, unknown>).operations)
      ) {
        const properties = record.properties as Record<string, unknown>;
        const operations = properties.operations as ReadonlyArray<
          Record<string, unknown>
        >;
        const filtered = operations.filter((op) => op.key !== 'id');

        if (filtered.length !== operations.length) {
          changed = true;
          strippedIdProp = true;

          return (
            filtered.length === 0
              ? { length: record.length }
              : {
                  ...record,
                  properties: { ...properties, operations: filtered },
                }
          ) as T;
        }
      }

      if (
        record.kind === 'open' &&
        record.nodeKind === 'element' &&
        record.props &&
        typeof record.props === 'object'
      ) {
        const props = record.props as Record<string, unknown>;

        if (typeof props.id === 'string' && !beforeIds.has(props.id)) {
          const next = mapId(props.id);

          return { ...record, props: { ...props, id: next } } as T;
        }
      }

      const out: Record<string, unknown> = {};

      for (const [k, v] of Object.entries(record)) out[k] = rewriteRoot(v);

      return out as T;
    };

    const nextRoots = new Map<string, RootChange>();

    for (const [root, rootChange] of getInternalDocumentChangeEntries(change)) {
      nextRoots.set(
        root,
        RootChange.fromJSON(rewriteRoot(rootChange.toJSON()))
      );
    }

    const authoritativeSteps = getAuthoritativeV4Steps(change);
    const nextSteps =
      authoritativeSteps && !strippedIdProp
        ? rewriteSteps(authoritativeSteps)
        : null;

    if (!changed) {
      if (!hasV4StepsSource(change)) {
        return withDocumentChangeV4(change, {
          after: change.apply(before),
          before,
          isSetValued: v4Options?.isSetValued,
          kind: 'snapshot',
        });
      }

      return change;
    }

    const next = createInternalDocumentChange(nextRoots, {
      createRoots: change.createRoots,
      deleteRoots: change.deleteRoots,
      records: getInternalDocumentChangeRecords(change),
      ...(nextSteps
        ? {
            v4: {
              ...(isLoweredV4DocumentChange(change)
                ? { fromLoweredV4: true }
                : {}),
              kind: 'authoritative' as const,
              steps: Object.freeze([...nextSteps]),
            },
          }
        : {}),
    });

    return nextSteps
      ? next
      : withDocumentChangeV4(next, {
          after: next.apply(before),
          before,
          isSetValued: v4Options?.isSetValued,
          kind: 'snapshot',
        });
  }

  const json = change.toJSON();
  const nextSteps = rewriteSteps(json.steps ?? []);

  return changed
    ? DocumentChange.fromJSON({
        ...(json.records ? { records: json.records } : {}),
        ...(nextSteps.length > 0 ? { steps: nextSteps } : {}),
        version: 4,
      })
    : change;
};

export type PreparedDiffPayload<V extends Value = Value> = Readonly<{
  after: ComparisonDocument<V>;
  before: ComparisonSnapshot<V>;
  change: DocumentChange;
  roomHead?: SharedRoomHead;
}>;

export type DiffTarget<V extends Value> = Readonly<{
  id: string;
  read: Pick<Editor<V>['read'], 'schema' | 'value'>;
}>;

const PREPARED_DIFFS = new WeakMap<object, PreparedDiffPayload>();

export const createPreparedDiff = <V extends Value>(
  payload: PreparedDiffPayload<V>
): PreparedDiff<V> => {
  const diff = Object.freeze({
    after: payload.after,
    before: payload.before,
  }) as PreparedDiff<V>;

  PREPARED_DIFFS.set(diff, payload);

  return diff;
};

export const getPreparedDiffPayload = (
  diff: object
): PreparedDiffPayload | undefined => PREPARED_DIFFS.get(diff);
