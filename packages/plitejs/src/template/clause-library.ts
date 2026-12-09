import type {
  Descendant,
  Editor,
  EditorJsonValue,
  Path,
  Value,
} from '../index';
import {
  hasTemplateRecordSet,
  readEditorClauseBinding,
  TEMPLATE_CLAUSE_BINDING_RECORD_SET,
} from './records';
import {
  cloneTemplateJson,
  computeTemplateSubtreeDigest,
  deriveTemplateNodeId,
  isPlainTemplateObject,
} from './scope';
import type {
  ClauseBindingBase,
  ClauseBindingRecord,
  ClauseLibraryController,
  ClauseLibraryControllerOptions,
  ClauseLibraryEntry,
  ClauseRebaseResult,
} from './types';

const CLAUSE_SYNC_ORIGIN = 'workspace-transclusion' as const;
const DEFAULT_INLINE_BASE_MAX_BYTES = 65_536;
const MAX_CLAUSE_DEPTH = 48;

const computeEntryDigest = (entry: ClauseLibraryEntry): string =>
  entry.digest ?? computeTemplateSubtreeDigest(entry.blocks);

/**
 * Bijectively map every element `id` (and `fieldId`) in a clause library block
 * tree into the occurrence's deterministic deal-owned ID frame so `base`,
 * `current`, and `incoming` share authoritative element IDs during 3-way merge.
 */
const projectClauseBlocksToDealIds = (
  blocks: ReadonlyArray<Record<string, unknown>>,
  idSeed: string,
  slotId: string
): Readonly<{
  blockIds: readonly string[];
  blocks: ReadonlyArray<Record<string, unknown>>;
}> => {
  const fieldIdRemap = new Map<string, string>();
  const blockIds: string[] = [];

  const mapNode = (
    node: Record<string, unknown>,
    pathKey: string,
    depth: number
  ): Record<string, unknown> => {
    if (depth > MAX_CLAUSE_DEPTH) return node;
    const out: Record<string, unknown> = {};

    for (const key of Object.keys(node)) {
      if (key === 'children') continue;
      if (key === 'id') continue;
      if (key === 'fieldId') continue;
      out[key] = cloneTemplateJson(node[key], MAX_CLAUSE_DEPTH, depth + 1);
    }

    const rawId =
      typeof node.id === 'string' && node.id.length > 0 ? node.id : pathKey;
    const dealId = deriveTemplateNodeId(idSeed, slotId, 'node', rawId);

    out.id = dealId;
    if (depth === 0) blockIds.push(dealId);

    if (typeof node.fieldId === 'string' && node.fieldId.length > 0) {
      const freshFieldId = deriveTemplateNodeId(
        idSeed,
        slotId,
        'field',
        node.fieldId
      );

      fieldIdRemap.set(node.fieldId, freshFieldId);
      out.fieldId = freshFieldId;
    }

    if (Array.isArray(node.children)) {
      out.children = node.children.map((child, idx) =>
        isPlainTemplateObject(child) && !('text' in child)
          ? mapNode(child, `${pathKey}.${idx}`, depth + 1)
          : cloneTemplateJson(child, MAX_CLAUSE_DEPTH, depth + 1)
      );
    }

    return out;
  };

  const patchCond = (cond: unknown, depth: number): unknown => {
    if (depth > 16 || !isPlainTemplateObject(cond)) return cond;
    if (typeof cond.ref === 'string' && fieldIdRemap.has(cond.ref)) {
      return { ...cond, ref: fieldIdRemap.get(cond.ref) };
    }
    if (Array.isArray(cond.all)) {
      return { ...cond, all: cond.all.map((c) => patchCond(c, depth + 1)) };
    }
    if (Array.isArray(cond.any)) {
      return { ...cond, any: cond.any.map((c) => patchCond(c, depth + 1)) };
    }

    return cond;
  };

  const remapRefs = (node: Record<string, unknown>, depth: number): void => {
    if (depth > MAX_CLAUSE_DEPTH || fieldIdRemap.size === 0) return;
    if (node.condition !== undefined) {
      node.condition = patchCond(node.condition, 0);
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        if (isPlainTemplateObject(child) && !('text' in child)) {
          remapRefs(child, depth + 1);
        }
      }
    }
  };

  const mapped = blocks.map((block, idx) => mapNode(block, `b${idx}`, 0));

  for (const block of mapped) remapRefs(block, 0);

  return Object.freeze({
    blockIds: Object.freeze(blockIds),
    blocks: Object.freeze(mapped),
  });
};

const hasNamedRoot = (
  tx: Readonly<{ roots: () => ReadonlyArray<Readonly<{ root: string }>> }>,
  rootKey: string
): boolean => tx.roots().some((entry) => entry.root === rootKey);

const writeNamedRoot = (
  tx: Readonly<{
    roots: (() => ReadonlyArray<Readonly<{ root: string }>>) & {
      create: (root: string, children: Value) => void;
      replace: (root: string, children: Value) => void;
    };
  }>,
  rootKey: string,
  children: Value
): void => {
  if (hasNamedRoot(tx, rootKey)) {
    tx.roots.replace(rootKey, children);
  } else {
    tx.roots.create(rootKey, children);
  }
};

const toClauseBaseJson = (base: ClauseBindingBase): EditorJsonValue =>
  base as unknown as EditorJsonValue;

const findPortalIndexBySlotId = (
  children: readonly Descendant[],
  slotId: string
): number =>
  children.findIndex(
    (child) =>
      isPlainTemplateObject(child) &&
      (child.slotId === slotId || child.id === slotId)
  );

const findOverriddenSpan = (
  children: readonly Descendant[],
  blockIds: readonly string[]
): Readonly<{
  blocks: ReadonlyArray<Record<string, unknown>>;
  indexes: readonly number[];
}> | null => {
  if (blockIds.length === 0) return null;
  const indexes: number[] = [];
  const blocks: Array<Record<string, unknown>> = [];
  const idSet = new Set(blockIds);

  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];

    if (
      isPlainTemplateObject(child) &&
      typeof child.id === 'string' &&
      idSet.has(child.id)
    ) {
      indexes.push(i);
      blocks.push(child);
    }
  }

  return indexes.length > 0
    ? Object.freeze({
        blocks: Object.freeze(blocks),
        indexes: Object.freeze(indexes),
      })
    : null;
};

/**
 * Create a copy-on-override clause library controller backed by `#16`-style
 * `synced:<id>` named roots, compact `#1` `template.clauseBinding` provenance
 * records, and structural 3-way semantic rebasing.
 */
export const createClauseLibraryController = <
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editorInput: Editor<V, TPlugins>,
  options: ClauseLibraryControllerOptions
): ClauseLibraryController => {
  const editor = editorInput as unknown as Editor;
  const { source } = options;
  const diffAdapter = options.diff;
  const clauseElementType = options.clauseElementType ?? 'clauseRef';
  const rootPrefix = options.rootPrefix ?? 'synced:';
  const rootSlot = options.rootSlot ?? 'body';
  const inlineBaseMaxBytes =
    options.inlineBaseMaxBytes ?? DEFAULT_INLINE_BASE_MAX_BYTES;

  const ensureRecordSet = (): boolean =>
    hasTemplateRecordSet(editor, TEMPLATE_CLAUSE_BINDING_RECORD_SET.name);

  const listBindings = (): readonly ClauseBindingRecord[] => {
    if (!ensureRecordSet()) return [];
    const out: ClauseBindingRecord[] = [];

    for (const [slotId] of editor.read.records.entries(
      TEMPLATE_CLAUSE_BINDING_RECORD_SET
    )) {
      const binding = readEditorClauseBinding(editor, slotId);

      if (binding) out.push(binding);
    }

    return Object.freeze(out);
  };

  const resolveBaseBlocks = (
    binding: ClauseBindingRecord
  ): ReadonlyArray<Record<string, unknown>> | null => {
    const versionEntry = source.getVersion?.(
      binding.clauseId,
      binding.base.version
    );

    if (versionEntry) return versionEntry.blocks;
    if (binding.base.inlineBlocks) return binding.base.inlineBlocks;

    return null;
  };

  const insertLinkedClause: ClauseLibraryController['insertLinkedClause'] = (
    input
  ) => {
    if (!ensureRecordSet()) {
      return Object.freeze({ ok: false, reason: 'missing-record-set' });
    }
    const entry = source.getLatest(input.clauseId);

    if (!entry) {
      return Object.freeze({ ok: false, reason: 'clause-not-found' });
    }

    const idSeed = input.idSeed ?? 'clause';
    const slotId =
      input.slotId ?? deriveTemplateNodeId(idSeed, 'slot', input.clauseId);
    const rootKey = `${rootPrefix}${input.clauseId}`;
    const digest = computeEntryDigest(entry);
    const insertPath: Path = input.at ?? [editor.read.children().length];

    const portalNode: Record<string, unknown> = {
      childRoots: { [rootSlot]: rootKey },
      children: [{ text: '' }],
      clauseId: input.clauseId,
      id: slotId,
      slotId,
      ...(entry.sourceDocId ? { sourceDocId: entry.sourceDocId } : {}),
      type: clauseElementType,
      version: entry.version,
    };

    const rootBlocks = entry.blocks.map((b) =>
      cloneTemplateJson(b, MAX_CLAUSE_DEPTH)
    ) as Value;

    editor.update(
      { origin: 'template-clause-insert', tags: ['history-isolate'] },
      (tx) => {
        writeNamedRoot(tx, rootKey, rootBlocks);
        tx.nodes.insert(portalNode as unknown as Descendant, {
          at: insertPath,
        });
        tx.records.put(TEMPLATE_CLAUSE_BINDING_RECORD_SET, slotId, {
          base: { digest, version: entry.version },
          blockIds: [slotId],
          clauseId: input.clauseId,
          idSeed,
          rootKey,
          slotId,
          ...(entry.sourceDocId ? { sourceDocId: entry.sourceDocId } : {}),
          status: 'linked',
        });
      }
    );

    return Object.freeze({ ok: true, rootKey, slotId });
  };

  const syncLinkedClauses: ClauseLibraryController['syncLinkedClauses'] =
    () => {
      const synced: string[] = [];
      const skippedOverridden: string[] = [];
      const bindings = listBindings();

      const updates: Array<{
        binding: ClauseBindingRecord;
        digest: string;
        entry: ClauseLibraryEntry;
      }> = [];

      for (const binding of bindings) {
        if (binding.status === 'overridden') {
          skippedOverridden.push(binding.slotId);
          continue;
        }
        const latest = source.getLatest(binding.clauseId);

        if (!latest) continue;
        const digest = computeEntryDigest(latest);

        if (
          digest === binding.base.digest &&
          latest.version === binding.base.version
        ) {
          continue;
        }
        updates.push({ binding, digest, entry: latest });
      }

      if (updates.length > 0) {
        const updatedRoots = new Set<string>();

        editor.update(
          { origin: CLAUSE_SYNC_ORIGIN, tags: ['history-skip'] },
          (tx) => {
            for (const { binding, digest, entry } of updates) {
              if (!updatedRoots.has(binding.rootKey)) {
                const rootBlocks = entry.blocks.map((b) =>
                  cloneTemplateJson(b, MAX_CLAUSE_DEPTH)
                ) as Value;
                writeNamedRoot(tx, binding.rootKey, rootBlocks);
                updatedRoots.add(binding.rootKey);
              }
              tx.records.patch(
                TEMPLATE_CLAUSE_BINDING_RECORD_SET,
                binding.slotId,
                {
                  set: {
                    base: { digest, version: entry.version },
                  },
                }
              );
              synced.push(binding.slotId);
            }
          }
        );
      }

      return Object.freeze({
        skippedOverridden: Object.freeze(skippedOverridden),
        synced: Object.freeze(synced),
      });
    };

  const overrideClause: ClauseLibraryController['overrideClause'] = (
    slotId,
    overrideOptions = {}
  ) => {
    const binding = readEditorClauseBinding(editor, slotId);

    if (!binding) {
      return Object.freeze({ ok: false, reason: 'slot-not-found' });
    }
    if (binding.status === 'overridden') {
      return Object.freeze({
        blockIds: binding.blockIds,
        ok: true,
        slotId,
      });
    }

    const children = editor.read.children();
    const portalIdx = findPortalIndexBySlotId(children, slotId);

    if (portalIdx === -1) {
      return Object.freeze({ ok: false, reason: 'portal-not-found' });
    }

    const rootContent = editor.read((state) => state.root(binding.rootKey));
    const sourceEntry =
      source.getVersion?.(binding.clauseId, binding.base.version) ??
      source.getLatest(binding.clauseId);
    const rawBlocks =
      rootContent && rootContent.length > 0
        ? rootContent
        : (sourceEntry?.blocks ?? []);

    if (rawBlocks.length === 0) {
      return Object.freeze({ ok: false, reason: 'empty-clause-body' });
    }

    const effectiveSeed = overrideOptions.idSeed ?? binding.idSeed;
    const projected = projectClauseBlocksToDealIds(
      rawBlocks,
      effectiveSeed,
      slotId
    );
    const baseDigest = computeTemplateSubtreeDigest(rawBlocks);

    let inlineBlocks: ReadonlyArray<Record<string, unknown>> | undefined;

    if (overrideOptions.storeInlineBase === true || !source.getVersion) {
      const serializedSize = JSON.stringify(rawBlocks).length;

      if (serializedSize <= inlineBaseMaxBytes) {
        inlineBlocks = rawBlocks.map((b) =>
          cloneTemplateJson(b, MAX_CLAUSE_DEPTH)
        ) as ReadonlyArray<Record<string, unknown>>;
      }
    }

    const atomicBase: ClauseBindingBase = Object.freeze({
      digest: baseDigest,
      ...(inlineBlocks ? { inlineBlocks } : {}),
      version: binding.base.version,
    });

    editor.update(
      { origin: 'template-clause-override', tags: ['history-isolate'] },
      (tx) => {
        tx.nodes.remove({ at: [portalIdx] });
        for (let i = 0; i < projected.blocks.length; i += 1) {
          tx.nodes.insert(projected.blocks[i] as unknown as Descendant, {
            at: [portalIdx + i],
          });
        }
        tx.records.put(TEMPLATE_CLAUSE_BINDING_RECORD_SET, slotId, {
          base: toClauseBaseJson(atomicBase),
          blockIds: [...projected.blockIds],
          clauseId: binding.clauseId,
          idSeed: effectiveSeed,
          ...(overrideOptions.at ? { overriddenAt: overrideOptions.at } : {}),
          ...(overrideOptions.actor
            ? { overriddenBy: overrideOptions.actor }
            : {}),
          rootKey: binding.rootKey,
          slotId,
          ...(binding.sourceDocId ? { sourceDocId: binding.sourceDocId } : {}),
          status: 'overridden',
        });
      }
    );

    return Object.freeze({
      blockIds: projected.blockIds,
      ok: true,
      slotId,
    });
  };

  const diffClauseOverride: ClauseLibraryController['diffClauseOverride'] =
    async (slotId, diffOptions = {}) => {
      if (!diffAdapter) {
        return Object.freeze({ ok: false, reason: 'missing-diff-adapter' });
      }
      const binding = readEditorClauseBinding(editor, slotId);

      if (!binding) {
        return Object.freeze({ ok: false, reason: 'slot-not-found' });
      }
      if (binding.status !== 'overridden') {
        return Object.freeze({ ok: false, reason: 'not-overridden' });
      }

      const span = findOverriddenSpan(editor.read.children(), binding.blockIds);

      if (!span) {
        return Object.freeze({
          ok: false,
          reason: 'override-blocks-not-found',
        });
      }

      const against = diffOptions.against ?? 'base';
      const targetRaw =
        against === 'latest'
          ? (source.getLatest(binding.clauseId)?.blocks ?? null)
          : resolveBaseBlocks(binding);

      if (!targetRaw) {
        return Object.freeze({ ok: false, reason: 'missing-base' });
      }

      const alignedTarget = projectClauseBlocksToDealIds(
        targetRaw,
        binding.idSeed,
        slotId
      );

      const comparison = await diffAdapter.compare({
        after: { children: span.blocks },
        before: { children: alignedTarget.blocks },
        identity: 'authoritative',
        schema: editor.read.schema,
      });

      return Object.freeze({ comparison, ok: true });
    };

  const rebaseClauseOverride: ClauseLibraryController['rebaseClauseOverride'] =
    async (slotId, rebaseOptions = {}): Promise<ClauseRebaseResult> => {
      if (!diffAdapter) {
        return Object.freeze({
          kind: 'blocked',
          reason: 'missing-diff-adapter',
        });
      }
      const binding = readEditorClauseBinding(editor, slotId);

      if (!binding) {
        return Object.freeze({ kind: 'blocked', reason: 'slot-not-found' });
      }
      if (binding.status !== 'overridden') {
        return Object.freeze({ kind: 'blocked', reason: 'not-overridden' });
      }

      const baseRaw = resolveBaseBlocks(binding);

      if (!baseRaw) {
        return Object.freeze({ kind: 'blocked', reason: 'missing-base' });
      }

      const latest = rebaseOptions.latest ?? source.getLatest(binding.clauseId);

      if (!latest) {
        return Object.freeze({ kind: 'blocked', reason: 'clause-not-found' });
      }

      const preSpan = findOverriddenSpan(
        editor.read.children(),
        binding.blockIds
      );

      if (!preSpan) {
        return Object.freeze({ kind: 'blocked', reason: 'slot-not-found' });
      }

      // Snapshot pre-merge digest for CAS check before committing async merge output.
      const preDigest = computeTemplateSubtreeDigest(preSpan.blocks);
      const alignedBase = projectClauseBlocksToDealIds(
        baseRaw,
        binding.idSeed,
        slotId
      );
      const alignedIncoming = projectClauseBlocksToDealIds(
        latest.blocks,
        binding.idSeed,
        slotId
      );

      const mergeResult = await diffAdapter.merge({
        base: { children: alignedBase.blocks },
        current: { children: preSpan.blocks },
        incoming: { children: alignedIncoming.blocks },
        ...(rebaseOptions.resolutions
          ? { resolutions: rebaseOptions.resolutions }
          : {}),
        schema: editor.read.schema,
      });

      if (mergeResult.kind === 'conflicts') {
        const hunks = diffAdapter.conflictHunksOf
          ? diffAdapter.conflictHunksOf(mergeResult)
          : [];

        return Object.freeze({
          conflicts: mergeResult.conflicts,
          hunks,
          kind: 'conflicts',
        });
      }

      if (mergeResult.kind === 'blocked') {
        return Object.freeze({
          kind: 'blocked',
          reason: mergeResult.reason,
        });
      }

      // CAS check: confirm clause blocks did not change while async merge ran.
      const postSpan = findOverriddenSpan(
        editor.read.children(),
        binding.blockIds
      );

      if (
        !postSpan ||
        computeTemplateSubtreeDigest(postSpan.blocks) !== preDigest
      ) {
        return Object.freeze({
          kind: 'stale',
          reason: 'document-changed',
        });
      }

      const mergedBlocks = mergeResult.diff.after.children as ReadonlyArray<
        Record<string, unknown>
      >;
      const nextBlockIds = mergedBlocks.map((b, idx) =>
        typeof b.id === 'string' && b.id.length > 0
          ? b.id
          : deriveTemplateNodeId(binding.idSeed, slotId, 'merged', idx)
      );
      const newBaseDigest = computeEntryDigest(latest);
      let nextInlineBase: ReadonlyArray<Record<string, unknown>> | undefined;

      if (!source.getVersion || binding.base.inlineBlocks) {
        const serializedSize = JSON.stringify(latest.blocks).length;

        if (serializedSize <= inlineBaseMaxBytes) {
          nextInlineBase = latest.blocks.map((b) =>
            cloneTemplateJson(b, MAX_CLAUSE_DEPTH)
          ) as ReadonlyArray<Record<string, unknown>>;
        }
      }

      const startIdx = postSpan.indexes[0];

      editor.update(
        { origin: 'template-clause-rebase', tags: ['history-isolate'] },
        (tx) => {
          for (let i = postSpan.indexes.length - 1; i >= 0; i -= 1) {
            tx.nodes.remove({ at: [postSpan.indexes[i]] });
          }
          for (let i = 0; i < mergedBlocks.length; i += 1) {
            const block = {
              ...mergedBlocks[i],
              id: nextBlockIds[i],
            };

            tx.nodes.insert(block as unknown as Descendant, {
              at: [startIdx + i],
            });
          }
          tx.records.put(TEMPLATE_CLAUSE_BINDING_RECORD_SET, slotId, {
            base: toClauseBaseJson({
              digest: newBaseDigest,
              ...(nextInlineBase ? { inlineBlocks: nextInlineBase } : {}),
              version: latest.version,
            }),
            blockIds: nextBlockIds,
            clauseId: binding.clauseId,
            idSeed: binding.idSeed,
            ...(binding.overriddenAt
              ? { overriddenAt: binding.overriddenAt }
              : {}),
            ...(binding.overriddenBy
              ? { overriddenBy: binding.overriddenBy }
              : {}),
            rootKey: binding.rootKey,
            slotId,
            ...(binding.sourceDocId
              ? { sourceDocId: binding.sourceDocId }
              : {}),
            status: 'overridden',
          });
        }
      );

      return Object.freeze({
        appliedVersion: latest.version,
        blockIds: Object.freeze(nextBlockIds),
        kind: 'ready',
      });
    };

  const revertClauseToLibrary: ClauseLibraryController['revertClauseToLibrary'] =
    (slotId) => {
      const binding = readEditorClauseBinding(editor, slotId);

      if (!binding) {
        return Object.freeze({ ok: false, reason: 'slot-not-found' });
      }
      if (binding.status === 'linked') {
        return Object.freeze({ ok: true, rootKey: binding.rootKey, slotId });
      }

      const latest = source.getLatest(binding.clauseId);

      if (!latest) {
        return Object.freeze({ ok: false, reason: 'clause-not-found' });
      }

      const span = findOverriddenSpan(editor.read.children(), binding.blockIds);

      if (!span) {
        return Object.freeze({
          ok: false,
          reason: 'override-blocks-not-found',
        });
      }

      const startIdx = span.indexes[0];
      const digest = computeEntryDigest(latest);
      const portalNode: Record<string, unknown> = {
        childRoots: { [rootSlot]: binding.rootKey },
        children: [{ text: '' }],
        clauseId: binding.clauseId,
        id: slotId,
        slotId,
        ...(binding.sourceDocId ? { sourceDocId: binding.sourceDocId } : {}),
        type: clauseElementType,
        version: latest.version,
      };
      const rootBlocks = latest.blocks.map((b) =>
        cloneTemplateJson(b, MAX_CLAUSE_DEPTH)
      ) as Value;

      editor.update(
        { origin: 'template-clause-revert', tags: ['history-isolate'] },
        (tx) => {
          writeNamedRoot(tx, binding.rootKey, rootBlocks);
          for (let i = span.indexes.length - 1; i >= 0; i -= 1) {
            tx.nodes.remove({ at: [span.indexes[i]] });
          }
          tx.nodes.insert(portalNode as unknown as Descendant, {
            at: [startIdx],
          });
          tx.records.put(TEMPLATE_CLAUSE_BINDING_RECORD_SET, slotId, {
            base: { digest, version: latest.version },
            blockIds: [slotId],
            clauseId: binding.clauseId,
            idSeed: binding.idSeed,
            rootKey: binding.rootKey,
            slotId,
            ...(binding.sourceDocId
              ? { sourceDocId: binding.sourceDocId }
              : {}),
            status: 'linked',
          });
        }
      );

      return Object.freeze({ ok: true, rootKey: binding.rootKey, slotId });
    };

  return Object.freeze({
    diffClauseOverride,
    getBinding: (slotId) => readEditorClauseBinding(editor, slotId),
    insertLinkedClause,
    listBindings,
    overrideClause,
    rebaseClauseOverride,
    revertClauseToLibrary,
    syncLinkedClauses,
  });
};
