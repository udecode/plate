import {
  type Change,
  contributionFacet,
  definePlugin,
  type DocumentJSON,
  facet,
  invariantFacet,
  isElementNode,
  isTextNode,
  type Json,
  type NodeJSON,
  proposalScopeFacet,
  provide,
  type Reader,
  type TextNode,
} from '../core';
import { SUGGESTED } from '../core/ai-ports';
import {
  createRegexMaskFn,
  isSafeObjectKey,
  maskInlineLeavesInNodes,
  redactUnknownValue,
  toGlobalRegex,
} from './text-mask';
import type {
  EditorLens,
  LensDefinition,
  LensWriteAdmission,
  RecordLensHandle,
  RecordLensSpec,
} from './types';
import {
  blockHasMaskedText,
  computeSelectedIndices,
  evaluateLensWriteAdmission,
  findBlockParent,
  isRootAllowed,
} from './write-check';

export * from './sensitivity';
export * from './sensitivity-document';
export type { EditorLensTextMask, EditorLensTextSpec } from './text-mask';
export type {
  EditorLens,
  EditorLensBlockContext,
  EditorLensBlocksSpec,
  EditorLensElementsSpec,
  EditorLensRecordsSpec,
  EditorLensRootsSpec,
  LensDefinition,
  LensWriteAdmission,
  LensWriteContext,
  RecordLensHandle,
  RecordLensSpec,
} from './types';

/** Contribution id used to publish active `EditorLens` instances on an editor. */
export const LENS_CONTRIBUTION_ID = 'lens';

/** Reads all `EditorLens` instances installed on an editor or state. */
export function lensesOf(reader: Reader): readonly EditorLens[] {
  const out: EditorLens[] = [];
  for (const entry of facet(reader, contributionFacet)) {
    if (
      entry.id === LENS_CONTRIBUTION_ID &&
      entry.value &&
      typeof entry.value === 'object' &&
      '~lens.handle' in entry.value
    ) {
      out.push(entry.value as EditorLens);
    }
  }
  return out;
}

/** Error thrown when an editor lens blocks an unauthorized write or operation. */
export class EditorLensError extends Error {
  readonly code: string;

  constructor(message: string, code = 'LENS_WRITE_DENIED') {
    super(message);
    this.name = 'EditorLensError';
    this.code = code;
  }
}

let nextLensUid = 1;

const isSelectionOnly = ({ steps }: Change): boolean =>
  steps.length > 0 && steps.every(({ kind }) => kind === 'selection');

/** Defines a collection-scoped record lens for use with `defineLens({ records: { sets } })`. */
export function defineRecordLens(
  collection: string | Readonly<{ name: string }>,
  spec: RecordLensSpec = {}
): RecordLensHandle {
  const name = typeof collection === 'string' ? collection : collection.name;
  if (typeof name !== 'string' || name.length === 0 || !isSafeObjectKey(name)) {
    throw new TypeError(`Invalid record lens collection "${String(name)}"`);
  }
  return Object.freeze({
    collection: name,
    name,
    readOnly: spec.readOnly === true,
    spec: Object.freeze({ ...spec }),
  });
}

function buildRecordSetMap(
  definition: LensDefinition<unknown>
): Map<string, RecordLensHandle> {
  const setMap = new Map<string, RecordLensHandle>();
  if (
    definition.records &&
    typeof definition.records === 'object' &&
    definition.records.sets
  ) {
    for (const handle of definition.records.sets) {
      if (setMap.has(handle.collection)) {
        throw new TypeError(
          `Duplicate record lens set for collection "${handle.collection}"`
        );
      }
      setMap.set(handle.collection, handle);
    }
  }
  return setMap;
}

function hasSameTextMarks(left: TextNode, right: TextNode): boolean {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (key === 'text') continue;
    if (!Object.hasOwn(right, key)) return false;
    if (
      (left as Readonly<Record<string, unknown>>)[key] !==
      (right as Readonly<Record<string, unknown>>)[key]
    ) {
      return false;
    }
  }
  return true;
}

function pruneElementChildrenRecursive(
  node: NodeJSON,
  path: readonly number[],
  where: NonNullable<NonNullable<LensDefinition<unknown>['elements']>['where']>,
  root: string,
  prepared: unknown
): NodeJSON | null {
  if (!isElementNode(node)) return node;
  if (path.length > 1) {
    try {
      if (!where(node, { path, prepared, root })) return null;
    } catch {
      return null;
    }
  }
  let pruned = false;
  const kept: NodeJSON[] = [];
  for (let i = 0; i < node.children.length; i += 1) {
    const child = node.children[i];
    if (isTextNode(child)) {
      kept.push(child);
      continue;
    }
    const nextChild = pruneElementChildrenRecursive(
      child,
      [...path, i],
      where,
      root,
      prepared
    );
    if (nextChild === null) {
      pruned = true;
      continue;
    }
    if (nextChild !== child) pruned = true;
    kept.push(nextChild);
  }
  if (kept.length === 0 && node.children.length > 0) return null;
  if (!pruned) return node;

  const mergedChildren: NodeJSON[] = [];
  for (const child of kept) {
    const prev = mergedChildren.at(-1);
    if (
      prev &&
      isTextNode(prev) &&
      isTextNode(child) &&
      hasSameTextMarks(prev, child)
    ) {
      mergedChildren[mergedChildren.length - 1] = {
        ...prev,
        text: prev.text + child.text,
      };
    } else {
      mergedChildren.push(child);
    }
  }
  return { ...node, children: mergedChildren };
}

function applyNodeTransform(
  definition: LensDefinition<unknown>,
  nodes: readonly NodeJSON[],
  root: string,
  prepared?: unknown
): readonly NodeJSON[] {
  let out = nodes;
  const hoist =
    typeof definition.blocks === 'object'
      ? definition.blocks?.hoist
      : undefined;
  if (hoist !== undefined) {
    if (root !== 'main') return [];
    const index = findBlockParent(nodes, hoist);
    const parent = nodes[index];
    if (
      !parent ||
      !isElementNode(parent) ||
      definition.elements?.where?.(parent, {
        path: [index],
        prepared,
        root,
      }) === false
    ) {
      return [];
    }
    out = parent.children;
  }
  const selected = computeSelectedIndices(definition, out, root, prepared);
  let origIndices: number[] | null = null;
  if (selected !== null) {
    const picked: NodeJSON[] = [];
    origIndices = [];
    for (const idx of selected) {
      picked.push(out[idx]);
      origIndices.push(idx);
    }
    out = picked;
  }
  if (definition.elements && typeof definition.elements.where === 'function') {
    const { where } = definition.elements;
    let changed = false;
    const prunedList: NodeJSON[] = [];
    for (let i = 0; i < out.length; i += 1) {
      const node = out[i];
      const origIdx = origIndices ? origIndices[i] : i;
      const nextNode = pruneElementChildrenRecursive(
        node,
        [origIdx],
        where,
        root,
        prepared
      );
      if (nextNode === null) {
        changed = true;
        continue;
      }
      if (nextNode !== node) changed = true;
      prunedList.push(nextNode);
    }
    if (changed) out = prunedList;
  }
  if (definition.text?.mask) {
    out = maskInlineLeavesInNodes(
      out,
      definition.text.mask,
      definition.text.replacement ?? '[REDACTED]'
    );
  }
  if (typeof definition.projectNodes === 'function') {
    out = definition.projectNodes(out, root);
  }
  return out;
}

type DocumentRecords = NonNullable<DocumentJSON['records']>;

function projectRecordsWithDef(
  definition: LensDefinition<unknown>,
  setMap: ReadonlyMap<string, RecordLensHandle>,
  records: DocumentRecords
): DocumentRecords {
  let cur = records;
  const filterRecords = (
    perCol: (
      col: string
    ) =>
      | ((
          id: string,
          val: Readonly<Record<string, Json>>
        ) => [boolean, Readonly<Record<string, Json>>])
      | null
  ): DocumentRecords => {
    const filtered = Object.create(null) as Record<
      string,
      Record<string, Readonly<Record<string, Json>>>
    >;
    for (const col of Object.keys(cur)) {
      if (!isSafeObjectKey(col)) continue;
      const fn = perCol(col);
      if (!fn) continue;
      const srcCol = cur[col];
      const dstCol = Object.create(null) as Record<
        string,
        Readonly<Record<string, Json>>
      >;
      let anyKept = false;
      for (const id of Object.keys(srcCol)) {
        if (!isSafeObjectKey(id)) continue;
        const [keep, nextVal] = fn(id, srcCol[id]);
        if (keep) {
          dstCol[id] = nextVal;
          anyKept = true;
        }
      }
      if (anyKept) filtered[col] = dstCol;
    }
    return filtered;
  };
  if (typeof definition.records === 'function') {
    const pred = definition.records;
    cur = filterRecords((col) => (id, val) => {
      try {
        return [Boolean(pred(col, id, val)), val];
      } catch {
        return [false, val];
      }
    });
  } else if (definition.records && typeof definition.records === 'object') {
    const defaultAccess = definition.records.defaultAccess ?? 'deny';
    cur = filterRecords((col) => {
      const handle = setMap.get(col);
      if (!handle && (col === 'shared-state' || col === 'v4.registers')) {
        return (_id, val) => [true, val];
      }
      if (!handle && defaultAccess === 'deny') return null;
      return (id, val) => {
        if (handle?.spec.where) {
          try {
            if (!handle.spec.where(val, id)) return [false, val];
          } catch {
            return [false, val];
          }
        }
        if (handle?.spec.project) {
          return [
            true,
            handle.spec.project(val, id) as Readonly<Record<string, Json>>,
          ];
        }
        if (
          handle?.spec.fields &&
          val !== null &&
          typeof val === 'object' &&
          !Array.isArray(val)
        ) {
          const picked: Record<string, Json> = {};
          const srcRec = val as Record<string, Json>;
          for (const field of handle.spec.fields) {
            if (isSafeObjectKey(field) && Object.hasOwn(srcRec, field)) {
              picked[field] = srcRec[field];
            }
          }
          return [true, picked];
        }
        return [true, val];
      };
    });
  }
  if (
    definition.stateFields === 'deny' ||
    Array.isArray(definition.stateFields)
  ) {
    const allowed = Array.isArray(definition.stateFields)
      ? new Set(definition.stateFields)
      : null;
    cur = filterRecords((col) =>
      col === 'shared-state' || col === 'v4.registers'
        ? allowed
          ? (id, val) => [allowed.has(id), val]
          : null
        : (_id, val) => [true, val]
    );
  }
  return typeof definition.projectRecords === 'function'
    ? definition.projectRecords(cur)
    : cur;
}

function projectMetaWithDef(
  definition: LensDefinition<unknown>,
  meta: Readonly<Record<string, Json>>
): Readonly<Record<string, Json>> {
  let cur = meta;
  if (definition.stateFields === 'deny') {
    cur = Object.create(null) as Record<string, Json>;
  } else if (Array.isArray(definition.stateFields)) {
    const allowed = new Set(definition.stateFields);
    const filtered = Object.create(null) as Record<string, Json>;
    for (const key of Object.keys(cur)) {
      if (isSafeObjectKey(key) && allowed.has(key) && Object.hasOwn(cur, key)) {
        filtered[key] = cur[key];
      }
    }
    cur = filtered;
  }
  if (typeof definition.projectMeta === 'function') {
    cur = definition.projectMeta(cur);
  }
  return cur;
}

/**
 * Defines a read-projection and write-confinement lens for redaction,
 * sensitivity labels, and multi-tab policy enforcement.
 */
export function defineLens<TPrepared = undefined>(
  definition: LensDefinition<TPrepared>
): EditorLens {
  return createLens(definition as LensDefinition<unknown>);
}

function createLens(
  definition: LensDefinition<unknown>,
  members?: readonly EditorLens[]
): EditorLens {
  const uid = nextLensUid;
  nextLensUid += 1;
  const lensName = definition.name ?? `lens_${uid}`;
  const setMap = buildRecordSetMap(definition);
  const blocksSpec =
    typeof definition.blocks === 'object' && definition.blocks !== null
      ? definition.blocks
      : null;
  const hoistedId = blocksSpec?.hoist;
  const blockParent =
    hoistedId !== undefined
      ? (blocks: readonly NodeJSON[]) => findBlockParent(blocks, hoistedId)
      : members?.find((member) => member.blockParent)?.blockParent;
  const prepareInsert = members?.some((member) => member.prepareInsert)
    ? (node: NodeJSON) =>
        members.reduce(
          (next, member) =>
            member.prepareInsert ? member.prepareInsert(next) : next,
          node
        )
    : blocksSpec?.prepareInsert;
  const blocksReadOnly = blocksSpec?.readOnly === true;
  const hasExplicitBlockGuards = Boolean(
    blocksSpec &&
    (blocksSpec.writable || blocksSpec.canInsert || blocksSpec.canRemove)
  );
  const isReadOnly = definition.readOnly === true;
  const isFiltering =
    definition.blocks !== undefined ||
    definition.elements !== undefined ||
    typeof definition.projectNodes === 'function' ||
    definition.text?.mask !== undefined;

  const hasStructuredPolicy =
    blocksReadOnly ||
    definition.records !== undefined ||
    definition.roots !== undefined ||
    hasExplicitBlockGuards ||
    (definition.stateFields !== undefined &&
      definition.stateFields !== 'allow');

  const projectNodes = (
    nodes: readonly NodeJSON[],
    root = 'main',
    prepared?: unknown
  ) => {
    const effectivePrepared =
      prepared === undefined && typeof definition.prepare === 'function'
        ? definition.prepare(
            root === 'main'
              ? { children: nodes }
              : { children: [], roots: { [root]: nodes } }
          )
        : prepared;
    return applyNodeTransform(definition, nodes, root, effectivePrepared);
  };

  const isGuarded =
    isReadOnly ||
    isFiltering ||
    hasStructuredPolicy ||
    definition.allowWrite !== undefined ||
    definition.projectMeta !== undefined ||
    definition.projectRecords !== undefined;

  const checkWrite: EditorLens['checkWrite'] = (
    start,
    next,
    change,
    refused
  ) => {
    if (!isGuarded || (change && isSelectionOnly(change))) {
      return { allow: true };
    }
    if (isReadOnly) {
      return { allow: false, reason: `lens-read-only:${lensName}` };
    }
    return evaluateLensWriteAdmission({
      change,
      lens: lensRef,
      members,
      next,
      refused,
      setMap,
      start,
    });
  };

  const projectValue = (value: DocumentJSON): DocumentJSON => {
    if (members) {
      return members.reduce((doc, lens) => lens.projectValue(doc), value);
    }
    const prepared =
      typeof definition.prepare === 'function'
        ? definition.prepare(value)
        : undefined;
    const nextChildren = isRootAllowed(definition, 'main', prepared)
      ? projectNodes(value.children, 'main', prepared)
      : [];
    let nextRoots: Record<string, readonly NodeJSON[]> | undefined;
    if (value.roots) {
      nextRoots = Object.create(null) as Record<string, readonly NodeJSON[]>;
      for (const key of Object.keys(value.roots)) {
        if (!isSafeObjectKey(key) || !Object.hasOwn(value.roots, key)) continue;
        if (!isRootAllowed(definition, key, prepared)) continue;
        nextRoots[key] = projectNodes(value.roots[key], key, prepared);
      }
    }
    const nextRecords = value.records
      ? projectRecordsWithDef(definition, setMap, value.records)
      : undefined;
    const nextMeta = value.meta
      ? projectMetaWithDef(definition, value.meta)
      : undefined;

    return {
      children: nextChildren,
      ...(nextRoots ? { roots: nextRoots } : {}),
      ...(nextRecords ? { records: nextRecords } : {}),
      ...(nextMeta ? { meta: nextMeta } : {}),
    };
  };

  const isIdentity =
    !isReadOnly &&
    definition.blocks === undefined &&
    definition.elements === undefined &&
    definition.prepare === undefined &&
    definition.roots === undefined &&
    definition.records === undefined &&
    definition.text === undefined &&
    (definition.stateFields === undefined ||
      definition.stateFields === 'allow') &&
    definition.allowWrite === undefined &&
    definition.projectNodes === undefined &&
    definition.projectMeta === undefined &&
    definition.projectRecords === undefined &&
    (definition.scopeTags === undefined || definition.scopeTags.length === 0);

  const pluginKey = `lens:${lensName}:${uid}`;
  let lensRef!: EditorLens;
  const plugin = definePlugin({
    build: () => [
      provide(contributionFacet, {
        id: LENS_CONTRIBUTION_ID,
        pluginKey,
        value: lensRef,
      }),
      ...(isGuarded
        ? [
            provide(invariantFacet, {
              check: (start, next, change) => {
                if (
                  change.origin === 'remote' ||
                  change.origin === 'import' ||
                  isSelectionOnly(change)
                ) {
                  return null;
                }
                let admission: LensWriteAdmission;
                if (change.origin === 'review' && change.steps.length > 0) {
                  const [scope] = facet(start, proposalScopeFacet);
                  // A suggestion leaves the document as it is, so what it proposes is in its transaction.
                  const tx = scope?.proposal(start);
                  const isDecision = change.effects.some(
                    ({ key }) => key === 'decide'
                  );
                  if (Boolean(tx) === isDecision) {
                    return `lens-write-denied:${lensName}`;
                  }
                  admission = checkWrite(
                    tx?.start ?? start,
                    tx?.state ?? next,
                    change
                  );
                } else admission = checkWrite(start, next, change);
                return admission.allow
                  ? null
                  : (admission.reason ?? `lens-write-denied:${lensName}`);
              },
              pluginKey,
            }),
          ]
        : []),
    ],
    key: pluginKey,
  });

  const lens: EditorLens = {
    '~lens.handle': true as const,
    ...(blockParent ? { blockParent } : {}),
    checkWrite,
    createLensError: (message: string, code?: string) =>
      new EditorLensError(message, code),
    definition,
    isIdentity,
    ...(members ? { members } : {}),
    name: lensName,
    plugin,
    ...(prepareInsert ? { prepareInsert } : {}),
    project: projectNodes,
    projectValue,
    readOnly: isReadOnly,
    ...(definition.scopeTags ? { scopeTags: definition.scopeTags } : {}),
  };
  lensRef = lens;
  return lens;
}

/** Composes multiple EditorLenses sequentially into one combined lens. */
export function composeLenses(
  name: string,
  lenses: readonly EditorLens[]
): EditorLens {
  const anyReadOnly = lenses.some((l) => l.definition.readOnly === true);
  const scopeTags = lenses.flatMap((l) => l.scopeTags ?? []);
  const setMaps = lenses.map((l) => buildRecordSetMap(l.definition));
  return createLens(
    {
      name,
      projectMeta: (meta) => {
        let cur = meta;
        for (const lens of lenses) {
          cur = projectMetaWithDef(lens.definition, cur);
        }
        return cur;
      },
      projectNodes: (nodes, root = 'main') => {
        let cur = nodes;
        for (const lens of lenses) {
          cur = lens.project(cur, root);
        }
        return cur;
      },
      projectRecords: (records) => {
        let cur = records;
        for (let i = 0; i < lenses.length; i += 1) {
          cur = projectRecordsWithDef(lenses[i].definition, setMaps[i], cur);
        }
        return cur;
      },
      readOnly: anyReadOnly,
      ...(lenses.some((lens) => lens.definition.prepare)
        ? {
            prepare: (doc: DocumentJSON) => doc,
            roots: {
              allow: (
                rootName: string,
                { prepared }: { prepared: unknown }
              ) => {
                let current = prepared as DocumentJSON;
                for (const [index, lens] of lenses.entries()) {
                  const def = lens.definition;
                  if (!isRootAllowed(def, rootName, def.prepare?.(current))) {
                    return false;
                  }
                  if (index + 1 < lenses.length) {
                    current = lens.projectValue(current);
                  }
                }
                return true;
              },
            },
          }
        : {
            roots: (rootName: string) =>
              lenses.every((lens) => isRootAllowed(lens.definition, rootName)),
          }),
      ...(scopeTags.length > 0 ? { scopeTags } : {}),
    },
    lenses
  );
}

/** Creates a redaction lens masking matched patterns (defaults to readOnly: true fail-closed). */
export function createSensitivityLens(options: {
  readonly name?: string;
  readonly pattern: RegExp;
  readonly readOnly?: boolean;
  readonly replacement?: string;
}): EditorLens {
  const replacement = options.replacement ?? '[REDACTED]';
  const globalRe = toGlobalRegex(options.pattern);
  const maskFn = createRegexMaskFn(options.pattern, replacement);
  const redactProp = (value: unknown): unknown =>
    redactUnknownValue(value, globalRe, () => replacement);

  const redactNodes = (nodes: readonly NodeJSON[]): NodeJSON[] =>
    maskInlineLeavesInNodes(nodes, maskFn, replacement, redactProp);

  const readOnly = options.readOnly ?? true;

  const hasRedactedProp = (value: unknown) => {
    let matched = false;
    redactUnknownValue(value, globalRe, () => {
      matched = true;
      return replacement;
    });
    return matched;
  };
  const hasRedactedProps = (node: NodeJSON): boolean => {
    for (const key of Object.keys(node)) {
      if (
        isTextNode(node) ? key === 'text' : key === 'type' || key === 'children'
      ) {
        continue;
      }
      if (hasRedactedProp(node[key])) return true;
    }
    return isElementNode(node) && node.children.some(hasRedactedProps);
  };
  /** The names of collections come from code and the ids of suggestions are random, so neither holds what somebody wrote. */
  const redactRecords = (records: DocumentRecords): DocumentRecords =>
    Object.fromEntries(
      Object.entries(records).map(([name, entries]) => [
        name,
        name === SUGGESTED
          ? Object.fromEntries(
              Object.entries(entries).map(([id, value]) => [
                id,
                redactProp(value) as DocumentRecords[string][string],
              ])
            )
          : (redactProp(entries) as DocumentRecords[string]),
      ])
    );
  const isUnmaskedBlock = (block: NodeJSON) =>
    !blockHasMaskedText({ text: { mask: maskFn } }, block) &&
    !hasRedactedProps(block);
  const name = options.name ?? 'sensitivity';
  return defineLens({
    name,
    projectMeta: (meta) => redactProp(meta) as Readonly<Record<string, Json>>,
    projectNodes: redactNodes,
    projectRecords: redactRecords,
    readOnly,
    ...(readOnly
      ? {}
      : {
          allowWrite: ({ change, start }) => {
            const beforeMeta = start.doc.toJSON().meta;
            for (const step of change.steps) {
              if (
                step.kind === 'meta' &&
                (hasRedactedProp(step.value) ||
                  (step.value &&
                    Object.keys(step.value).some((key) =>
                      hasRedactedProp(beforeMeta?.[key])
                    )))
              ) {
                return {
                  allow: false,
                  reason: `lens-masked-meta-write:${name}`,
                };
              }
              if (
                step.kind === 'record' &&
                ((step.collection !== SUGGESTED && hasRedactedProp(step.id)) ||
                  hasRedactedProp(start.doc.record(step.collection, step.id)) ||
                  hasRedactedProp(step.value))
              ) {
                return {
                  allow: false,
                  reason: `lens-masked-record-write:${name}`,
                };
              }
              if (
                (step.kind === 'props' && hasRedactedProp(step.set)) ||
                (step.kind === 'mark' &&
                  (hasRedactedProp(step.add) || hasRedactedProp(step.rem))) ||
                (step.kind === 'split' && hasRedactedProp(step.props)) ||
                (step.kind === 'replace' &&
                  step.insert.value.children.some(hasRedactedProps))
              ) {
                return {
                  allow: false,
                  reason: `lens-masked-block-write:${name}`,
                };
              }
            }
            return { allow: true };
          },
          blocks: {
            canInsert: isUnmaskedBlock,
            canRemove: isUnmaskedBlock,
            writable: isUnmaskedBlock,
          },
          text: { mask: maskFn, replacement },
        }),
  });
}
