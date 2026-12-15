import {
  type CapabilitySlot,
  type CommitAdmission,
  type CommitDraft,
  definePlugin,
  type Descendant,
  type DocumentValue,
  HOOK_BEFORE_COMMIT,
  HOOK_PROJECT_READ,
  isSafeObjectKey,
  type ReadView,
  SyncPolicyPort,
} from '../core';
import {
  createRegexMaskFn,
  maskInlineLeavesInNodes,
  redactUnknownValue,
  toGlobalRegex,
} from './text-mask';
import type {
  EditorLens,
  LensDefinition,
  RecordLensHandle,
  RecordLensSpec,
} from './types';
import {
  checkBlocksWriteAdmission,
  checkFilteredWriteConfinement,
  checkRecordsWriteAdmission,
  checkRootsWriteAdmission,
  checkStateFieldsWriteAdmission,
  isRootAllowed,
} from './write-check';

export * from '../core/sensitivity';
export * from '../core/sensitivity-document';
export type { EditorLensTextMask, EditorLensTextSpec } from './text-mask';
export type {
  EditorLens,
  EditorLensBlockContext,
  EditorLensBlocksSpec,
  EditorLensRecordsSpec,
  EditorLensRootsSpec,
  LensDefinition,
  RecordLensHandle,
  RecordLensSpec,
} from './types';

let nextLensUid = 1;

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

function projectNodesWithDef(
  definition: LensDefinition,
  nodes: readonly Descendant[],
  root = 'main'
): readonly Descendant[] {
  let out = nodes;
  if (typeof definition.blocks === 'function') {
    out = out.filter((b) =>
      (definition.blocks as (block: Descendant) => boolean)(b)
    );
  } else if (
    definition.blocks &&
    typeof definition.blocks.select === 'function'
  ) {
    const indices = definition.blocks.select(out, { root });
    const picked: Descendant[] = [];
    const seen = new Set<number>();
    for (const idx of indices) {
      if (
        Number.isInteger(idx) &&
        idx >= 0 &&
        idx < out.length &&
        !seen.has(idx)
      ) {
        seen.add(idx);
        picked.push(out[idx]);
      }
    }
    out = picked;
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

function projectRecordsWithDef(
  definition: LensDefinition,
  records: Readonly<Record<string, Readonly<Record<string, unknown>>>>
): Readonly<Record<string, Readonly<Record<string, unknown>>>> {
  let cur = records;
  if (typeof definition.records === 'function') {
    const pred = definition.records;
    const filtered = Object.create(null) as Record<
      string,
      Record<string, unknown>
    >;
    for (const col of Object.keys(cur)) {
      if (!isSafeObjectKey(col)) continue;
      const srcCol = cur[col];
      const dstCol = Object.create(null) as Record<string, unknown>;
      let anyKept = false;
      for (const id of Object.keys(srcCol)) {
        if (!isSafeObjectKey(id)) continue;
        if (pred(col, id, srcCol[id])) {
          dstCol[id] = srcCol[id];
          anyKept = true;
        }
      }
      if (anyKept) filtered[col] = dstCol;
    }
    cur = filtered;
  } else if (definition.records && typeof definition.records === 'object') {
    const spec = definition.records;
    const setMap = new Map<string, RecordLensHandle>();
    for (const handle of spec.sets ?? []) {
      setMap.set(handle.collection, handle);
    }
    const defaultAccess = spec.defaultAccess ?? 'deny';
    const filtered = Object.create(null) as Record<
      string,
      Record<string, unknown>
    >;
    for (const col of Object.keys(cur)) {
      if (!isSafeObjectKey(col)) continue;
      const handle = setMap.get(col);
      if (!handle && defaultAccess === 'deny') continue;
      const srcCol = cur[col];
      const dstCol = Object.create(null) as Record<string, unknown>;
      let anyKept = false;
      for (const id of Object.keys(srcCol)) {
        if (!isSafeObjectKey(id)) continue;
        let rec = srcCol[id];
        if (handle?.spec.where && !handle.spec.where(rec, id)) continue;
        if (handle?.spec.project) {
          rec = handle.spec.project(rec, id);
        } else if (
          handle?.spec.fields &&
          rec !== null &&
          typeof rec === 'object' &&
          !Array.isArray(rec)
        ) {
          const picked: Record<string, unknown> = {};
          const srcRec = rec as Record<string, unknown>;
          for (const field of handle.spec.fields) {
            if (isSafeObjectKey(field) && Object.hasOwn(srcRec, field)) {
              picked[field] = srcRec[field];
            }
          }
          rec = picked;
        }
        dstCol[id] = rec;
        anyKept = true;
      }
      if (anyKept) filtered[col] = dstCol;
    }
    cur = filtered;
  }
  if (typeof definition.projectRecords === 'function') {
    cur = definition.projectRecords(cur);
  }
  return cur;
}

function projectMetaWithDef(
  definition: LensDefinition,
  meta: Readonly<Record<string, unknown>>
): Readonly<Record<string, unknown>> {
  let cur = meta;
  if (definition.stateFields === 'deny') {
    cur = Object.create(null) as Record<string, unknown>;
  } else if (Array.isArray(definition.stateFields)) {
    const allowed = new Set(definition.stateFields);
    const filtered = Object.create(null) as Record<string, unknown>;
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
 * Defines a read-projection and write-confinement lens for @plate-business
 * redaction, sensitivity labels, and multi-tab policy enforcement.
 */
export function defineLens(definition: LensDefinition): EditorLens {
  const uid = nextLensUid;
  nextLensUid += 1;
  const lensName = definition.name ?? `lens_${uid}`;
  const blocksSpec =
    typeof definition.blocks === 'object' && definition.blocks !== null
      ? definition.blocks
      : null;
  const blocksReadOnly = blocksSpec?.readOnly === true;
  const hasExplicitBlockGuards = Boolean(
    blocksSpec &&
    (blocksSpec.writable || blocksSpec.canInsert || blocksSpec.canRemove)
  );
  const isReadOnly = definition.readOnly === true || blocksReadOnly;
  const isFiltering =
    definition.blocks !== undefined ||
    typeof definition.projectNodes === 'function' ||
    definition.text?.mask !== undefined;

  const hasStructuredPolicy =
    definition.records !== undefined ||
    definition.roots !== undefined ||
    hasExplicitBlockGuards ||
    (definition.stateFields !== undefined &&
      definition.stateFields !== 'allow');

  const projectNodes = (nodes: readonly Descendant[], root = 'main') =>
    projectNodesWithDef(definition, nodes, root);

  const effectiveAllowWrite:
    | ((draft: CommitDraft) => CommitAdmission)
    | undefined = isReadOnly
    ? () => ({ allow: false, reason: `lens-read-only:${lensName}` })
    : definition.allowWrite || isFiltering || hasStructuredPolicy
      ? (draft) => {
          const rootDenied = checkRootsWriteAdmission(
            definition,
            draft,
            lensName
          );
          if (rootDenied) return rootDenied;
          const recordDenied = checkRecordsWriteAdmission(
            definition,
            draft,
            lensName
          );
          if (recordDenied) return recordDenied;
          const stateFieldDenied = checkStateFieldsWriteAdmission(
            definition,
            draft,
            lensName
          );
          if (stateFieldDenied) return stateFieldDenied;
          const blockDenied = checkBlocksWriteAdmission(
            definition,
            draft,
            lensName
          );
          if (blockDenied) return blockDenied;
          if (definition.allowWrite) {
            return definition.allowWrite(draft);
          }
          if (isFiltering) {
            const filteredDenied = checkFilteredWriteConfinement(
              definition,
              draft,
              lensName,
              projectNodes,
              hasExplicitBlockGuards
            );
            if (filteredDenied) return filteredDenied;
          }
          return { allow: true };
        }
      : undefined;

  const checkWrite: (draft: CommitDraft) => CommitAdmission =
    effectiveAllowWrite ?? (() => ({ allow: true }));

  const projectValue = (value: DocumentValue): DocumentValue => {
    const nextChildren = isRootAllowed(definition, 'main')
      ? projectNodes(value.children, 'main')
      : [];
    let nextRoots: Record<string, readonly Descendant[]> | undefined;
    if (value.roots) {
      nextRoots = Object.create(null) as Record<string, readonly Descendant[]>;
      for (const key of Object.keys(value.roots)) {
        if (!isSafeObjectKey(key) || !Object.hasOwn(value.roots, key)) continue;
        if (!isRootAllowed(definition, key)) continue;
        nextRoots[key] = projectNodes(value.roots[key], key);
      }
    }
    const nextRecords = value.records
      ? projectRecordsWithDef(definition, value.records)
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

  const hookMask =
    HOOK_PROJECT_READ | (effectiveAllowWrite ? HOOK_BEFORE_COMMIT : 0);

  const capability: CapabilitySlot<Record<string, never>> = {
    createSessionState: (host) => ({
      beforeCommit: effectiveAllowWrite
        ? (draft) => {
            if (
              draft.meta.origin === 'sync:remote' &&
              host.getPort(SyncPolicyPort)?.isApplyingTrustedRemote?.() === true
            ) {
              return { allow: true };
            }
            return effectiveAllowWrite(draft);
          }
        : undefined,
      projectRead: (view: ReadView): ReadView => {
        const projected = projectValue({
          children: view.children,
          meta: view.meta,
          records: view.records,
          roots: view.roots,
        });
        return {
          ...view,
          children: projected.children,
          ...(projected.roots ? { roots: projected.roots } : {}),
          ...(projected.records ? { records: projected.records } : {}),
          ...(projected.meta ? { meta: projected.meta } : {}),
        };
      },
      state: {},
    }),
    hookMask,
    id: Symbol(`platejs.vnext.lens.${lensName}.${uid}`),
    // Run AFTER authored (20) so sensitivity redaction covers final projected text
    priority: 25,
  };

  const plugin = definePlugin({
    capabilities: [capability],
    key: `lens:${lensName}:${uid}`,
  });

  return {
    capability,
    checkWrite,
    definition,
    name: lensName,
    plugin,
    project: projectNodes,
    projectValue,
    readOnly: isReadOnly,
    ...(definition.scopeTags ? { scopeTags: definition.scopeTags } : {}),
  };
}

/** Composes multiple EditorLenses sequentially into one combined lens. */
export function composeLenses(
  name: string,
  lenses: readonly EditorLens[]
): EditorLens {
  const anyReadOnly = lenses.some((l) => l.readOnly);
  const scopeTags = lenses.flatMap((l) => l.scopeTags ?? []);
  return defineLens({
    allowWrite: (draft) => {
      for (const lens of lenses) {
        const admission = lens.checkWrite(draft);
        if (!admission.allow) return admission;
      }
      return { allow: true };
    },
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
      for (const lens of lenses) {
        cur = projectRecordsWithDef(lens.definition, cur);
      }
      return cur;
    },
    readOnly: anyReadOnly,
    roots: (rootName) =>
      lenses.every((lens) => isRootAllowed(lens.definition, rootName)),
    ...(scopeTags.length > 0 ? { scopeTags } : {}),
  });
}

/** Creates a redaction lens masking matched patterns and optionally blocking writes. */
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
    redactUnknownValue(value, globalRe, replacement);

  const redactNodes = (nodes: readonly Descendant[]): Descendant[] =>
    maskInlineLeavesInNodes(nodes, maskFn, replacement, redactProp);

  return defineLens({
    allowWrite: options.readOnly
      ? () => ({ allow: false, reason: 'lens-read-only' })
      : undefined,
    name: options.name ?? 'sensitivity',
    projectMeta: (meta) =>
      redactProp(meta) as Readonly<Record<string, unknown>>,
    projectNodes: redactNodes,
    projectRecords: (records) =>
      redactProp(records) as Readonly<
        Record<string, Readonly<Record<string, unknown>>>
      >,
    readOnly: options.readOnly,
  });
}
