import { readAuthoredView } from '../core/authored-runtime';
import { isProposeOnlyView } from '../editor-runtime-view';
import type {
  Descendant,
  Editor,
  EditorJsonValue,
  Path,
  RootKey,
} from '../index';
import { MAIN_ROOT_KEY } from '../internal/root-location';
import {
  buildVariableRecordPayload,
  hasTemplateRecordSet,
  readEditorRepeatInstances,
  TEMPLATE_REPEAT_INSTANCE_RECORD_SET,
  TEMPLATE_VARIABLE_RECORD_SET,
} from './records';
import {
  cloneTemplateJson,
  computeTemplateSubtreeDigest,
  createSafeScope,
  deriveTemplateNodeId,
  isPlainTemplateObject,
  isSafeTemplatePath,
  readScopePath,
} from './scope';
import type { TemplateSlotIndexSnapshot } from './slots';
import type {
  ResolvedTemplateLimits,
  TemplateProblem,
  TemplateRemergeOptions,
  TemplateRemergeResult,
} from './types';

const readTemplateRootChildren = (
  editor: Editor,
  root: RootKey
): ReadonlyArray<Record<string, unknown>> =>
  root === MAIN_ROOT_KEY
    ? editor.read.children()
    : (editor.read.root(root) ?? []);

const getNodeAtPath = (
  rootChildren: ReadonlyArray<Record<string, unknown>>,
  path: Path
): Record<string, unknown> | undefined => {
  if (path.length === 0) return undefined;
  let current: unknown = rootChildren[path[0]];

  for (let i = 1; i < path.length; i += 1) {
    if (!isPlainTemplateObject(current) || !Array.isArray(current.children)) {
      return undefined;
    }
    current = current.children[path[i]];
  }

  return isPlainTemplateObject(current) ? current : undefined;
};

const remapIdsForRepeatRow = (
  node: Record<string, unknown>,
  idSeed: string,
  slotId: string,
  itemKey: string,
  fieldIdRemap: Map<string, string>,
  maxDepth: number,
  depth = 0
): Record<string, unknown> => {
  if (depth > maxDepth) return node;
  const out: Record<string, unknown> = {};

  for (const key of Object.keys(node)) {
    if (key === 'children' || key === 'templateRule') continue;
    if (key === 'id' && typeof node.id === 'string' && node.id.length > 0) {
      out.id = deriveTemplateNodeId(idSeed, slotId, itemKey, 'id', node.id);
      continue;
    }
    if (
      key === 'fieldId' &&
      typeof node.fieldId === 'string' &&
      node.fieldId.length > 0
    ) {
      const fresh = deriveTemplateNodeId(
        idSeed,
        slotId,
        itemKey,
        'field',
        node.fieldId
      );

      fieldIdRemap.set(node.fieldId, fresh);
      out.fieldId = fresh;
      continue;
    }
    out[key] = cloneTemplateJson(node[key], maxDepth, depth + 1);
  }

  if (out.id === undefined && depth === 0) {
    out.id = deriveTemplateNodeId(idSeed, slotId, itemKey, 'row');
  }

  if (Array.isArray(node.children)) {
    out.children = node.children.map((child) =>
      isPlainTemplateObject(child) && !('text' in child)
        ? remapIdsForRepeatRow(
            child,
            idSeed,
            slotId,
            itemKey,
            fieldIdRemap,
            maxDepth,
            depth + 1
          )
        : cloneTemplateJson(child, maxDepth, depth + 1)
    );
  }

  return out;
};

const applyConditionRemap = (
  node: Record<string, unknown>,
  remap: ReadonlyMap<string, string>,
  maxDepth: number,
  depth = 0
): void => {
  if (depth > maxDepth || remap.size === 0) return;

  const patchCond = (cond: unknown, d: number): unknown => {
    if (d > 16 || !isPlainTemplateObject(cond)) return cond;
    if (typeof cond.ref === 'string' && remap.has(cond.ref)) {
      return { ...cond, ref: remap.get(cond.ref) };
    }
    if (Array.isArray(cond.all)) {
      return { ...cond, all: cond.all.map((c) => patchCond(c, d + 1)) };
    }
    if (Array.isArray(cond.any)) {
      return { ...cond, any: cond.any.map((c) => patchCond(c, d + 1)) };
    }

    return cond;
  };

  if (node.condition !== undefined) {
    node.condition = patchCond(node.condition, 0);
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      if (isPlainTemplateObject(child) && !('text' in child)) {
        applyConditionRemap(child, remap, maxDepth, depth + 1);
      }
    }
  }
};

export type ExecuteTemplateRemergeContext = Readonly<{
  currentVariables: Readonly<Record<string, unknown>>;
  editor: Editor;
  limits: ResolvedTemplateLimits;
  mergeExternalData: (safeNext: Readonly<Record<string, unknown>>) => void;
  root: RootKey;
  slotSnap: TemplateSlotIndexSnapshot;
  syncAfterRemerge: () => void;
}>;

export const executeTemplateRemerge = (
  ctx: ExecuteTemplateRemergeContext,
  nextData: Readonly<Record<string, unknown>>,
  remergeOptions: TemplateRemergeOptions = {}
): TemplateRemergeResult => {
  const { editor, limits, root, slotSnap } = ctx;

  if (!isPlainTemplateObject(nextData)) {
    return Object.freeze({
      diagnostics: Object.freeze([
        Object.freeze({
          code: 'invalid-rule' as const,
          detail: 'Remerge data must be a plain object.',
        }),
      ]),
      ok: false,
      reason: 'invalid-data',
    });
  }

  if (editor.read.view.isReadOnly()) {
    return Object.freeze({
      diagnostics: Object.freeze([]),
      ok: false,
      reason: 'read-only',
    });
  }

  if (
    isProposeOnlyView(editor) ||
    readAuthoredView(editor)?.intent === 'propose'
  ) {
    return Object.freeze({
      diagnostics: Object.freeze([]),
      ok: false,
      reason: 'propose-only',
    });
  }

  const safeNext = createSafeScope(nextData);
  const duplicateKeyPolicy = remergeOptions.duplicateKeyPolicy ?? 'error';
  const editedRowPolicy = remergeOptions.editedRowPolicy ?? 'preserve';
  const reconcileRepeats = remergeOptions.reconcileRepeats ?? true;
  const idSeed = remergeOptions.idSeed ?? 'remerge';
  const historyTag =
    remergeOptions.history === 'skip' ? 'history-skip' : 'history-isolate';
  const { hasProtectedAnnotations } = remergeOptions;

  const diagnostics: TemplateProblem[] = [];

  type PlannedItem = Readonly<{
    index: number;
    itemKey: string;
    value: unknown;
  }>;

  type PlannedRepeat = Readonly<{
    items: readonly PlannedItem[];
    parentPath: Path;
    prototypeNode: Record<string, unknown>;
    prototypePath: Path;
    slotId: string;
    as?: string;
  }>;

  const plannedRepeats: PlannedRepeat[] = [];
  const rootChildren = readTemplateRootChildren(editor, root);

  if (reconcileRepeats && slotSnap.repeats.length > 0) {
    const mergedScope = Object.create(null) as Record<string, unknown>;

    Object.assign(mergedScope, ctx.currentVariables, safeNext);

    for (const rep of slotSnap.repeats) {
      const res = readScopePath(mergedScope, rep.slot.collection);

      if (!res.found) continue;
      if (!Array.isArray(res.value)) {
        diagnostics.push(
          Object.freeze({
            code: 'invalid-repeat-data',
            detail: `Repeat collection "${rep.slot.collection}" must be an array.`,
            path: rep.path,
          })
        );
        continue;
      }

      const prototypeNode = getNodeAtPath(rootChildren, rep.path);

      if (!prototypeNode) continue;

      const seenCounts = new Map<string, number>();
      const duplicates: string[] = [];
      const items: PlannedItem[] = [];
      const bounded = res.value.slice(0, limits.maxRepeatItems);

      for (let i = 0; i < bounded.length; i += 1) {
        const val = bounded[i];
        let rawKey = String(i);

        if (rep.slot.keyBy && isPlainTemplateObject(val)) {
          const k = readScopePath(val, rep.slot.keyBy);

          if (
            k.found &&
            (typeof k.value === 'string' || typeof k.value === 'number')
          ) {
            rawKey = String(k.value);
          }
        }

        const count = seenCounts.get(rawKey) ?? 0;

        seenCounts.set(rawKey, count + 1);
        if (count > 0) {
          if (duplicateKeyPolicy === 'error') {
            duplicates.push(rawKey);
            continue;
          }
          const disambiguated = `${rawKey}#${count}`;

          diagnostics.push(
            Object.freeze({
              code: 'duplicate-key',
              detail: `Duplicate repeat key "${rawKey}" disambiguated as "${disambiguated}".`,
              path: rep.path,
            })
          );
          items.push({ index: i, itemKey: disambiguated, value: val });
        } else {
          items.push({ index: i, itemKey: rawKey, value: val });
        }
      }

      if (duplicates.length > 0) {
        return Object.freeze({
          diagnostics: Object.freeze([
            Object.freeze({
              code: 'duplicate-key' as const,
              detail: `Duplicate repeat keys detected in "${rep.slot.collection}": ${duplicates.join(', ')}.`,
              path: rep.path,
            }),
          ]),
          duplicates: Object.freeze([...new Set(duplicates)]),
          ok: false,
          reason: 'duplicate-key',
        });
      }

      plannedRepeats.push(
        Object.freeze({
          ...(rep.slot.as ? { as: rep.slot.as } : {}),
          items: Object.freeze(items),
          parentPath: rep.path.slice(0, -1),
          prototypeNode,
          prototypePath: rep.path,
          slotId: rep.slot.slotId,
        })
      );
    }
  }

  const updatedVariables: string[] = [];
  const insertedRowIds: string[] = [];
  const movedRowIds: string[] = [];
  const removedRowIds: string[] = [];
  const preservedEditedRowIds: string[] = [];
  const retainedProtectedRowIds: string[] = [];

  const hasVarRecordSet = hasTemplateRecordSet(
    editor,
    TEMPLATE_VARIABLE_RECORD_SET.name
  );
  const hasRepeatRecordSet = hasTemplateRecordSet(
    editor,
    TEMPLATE_REPEAT_INSTANCE_RECORD_SET.name
  );

  const existingInstances = readEditorRepeatInstances(editor);
  const topKeys = Object.keys(safeNext).filter(isSafeTemplatePath);

  editor.update({ origin: 'template-remerge', tags: [historyTag] }, (tx) => {
    if (hasVarRecordSet) {
      for (const key of topKeys) {
        const val = safeNext[key] as EditorJsonValue;

        if (val === undefined) continue;
        tx.records.put(
          TEMPLATE_VARIABLE_RECORD_SET,
          key,
          buildVariableRecordPayload(key, val)
        );
        updatedVariables.push(key);
      }
    } else {
      ctx.mergeExternalData(safeNext);
      for (const key of topKeys) updatedVariables.push(key);
    }

    if (plannedRepeats.length > 0 && hasRepeatRecordSet) {
      for (const plan of plannedRepeats) {
        const existingByKey = new Map<
          string,
          { blockId: string; initialDigest: string }
        >();

        for (const [blockId, rec] of existingInstances) {
          if (rec.slotId === plan.slotId) {
            existingByKey.set(rec.itemKey, {
              blockId,
              initialDigest: rec.initialDigest,
            });
          }
        }

        const readParentChildren = (): ReadonlyArray<
          Record<string, unknown>
        > => {
          const liveRoot =
            root === MAIN_ROOT_KEY ? tx.children() : (tx.root(root) ?? []);

          if (plan.parentPath.length === 0) {
            return liveRoot;
          }
          const parent = getNodeAtPath(liveRoot, plan.parentPath);

          return (
            Array.isArray(parent?.children) ? parent.children : []
          ) as ReadonlyArray<Record<string, unknown>>;
        };

        const findChildIndexById = (blockId: string): number => {
          const siblings = readParentChildren();

          return siblings.findIndex(
            (child) => isPlainTemplateObject(child) && child.id === blockId
          );
        };

        const findPrototypeIndex = (): number => {
          const protoId =
            typeof plan.prototypeNode.id === 'string'
              ? plan.prototypeNode.id
              : undefined;

          if (protoId) {
            const idx = findChildIndexById(protoId);

            if (idx !== -1) return idx;
          }

          return plan.prototypePath.at(-1) ?? 0;
        };

        const nextItemKeys = new Set(plan.items.map((it) => it.itemKey));

        // 1. Handle removed items first (protecting edited or annotated rows).
        for (const [itemKey, info] of existingByKey) {
          if (nextItemKeys.has(itemKey)) continue;
          const idx = findChildIndexById(info.blockId);

          if (idx === -1) {
            tx.records.drop(TEMPLATE_REPEAT_INSTANCE_RECORD_SET, info.blockId);
            continue;
          }
          const currentNode = readParentChildren()[idx];
          const currentDigest = computeTemplateSubtreeDigest(currentNode);
          const isEdited = currentDigest !== info.initialDigest;
          const isProtected = hasProtectedAnnotations?.(info.blockId) === true;

          if ((isEdited && editedRowPolicy === 'preserve') || isProtected) {
            retainedProtectedRowIds.push(info.blockId);
            continue;
          }

          const targetPath = [...plan.parentPath, idx];

          tx.nodes.remove({ at: targetPath });
          tx.records.drop(TEMPLATE_REPEAT_INSTANCE_RECORD_SET, info.blockId);
          removedRowIds.push(info.blockId);
        }

        // 2. Reconcile surviving, reordered, and new items in exact order right after prototype.
        for (let i = 0; i < plan.items.length; i += 1) {
          const item = plan.items[i];
          const desiredIndex = findPrototypeIndex() + 1 + i;
          const existing = existingByKey.get(item.itemKey);

          if (existing) {
            const curIdx = findChildIndexById(existing.blockId);

            if (curIdx !== -1) {
              const curNode = readParentChildren()[curIdx];
              const curDigest = computeTemplateSubtreeDigest(curNode);

              if (curDigest !== existing.initialDigest) {
                preservedEditedRowIds.push(existing.blockId);
              }

              if (curIdx !== desiredIndex) {
                const fromPath = [...plan.parentPath, curIdx];
                const toPath = [
                  ...plan.parentPath,
                  curIdx < desiredIndex ? desiredIndex - 1 : desiredIndex,
                ];

                tx.nodes.move({ at: fromPath, to: toPath });
                movedRowIds.push(existing.blockId);
              }
              continue;
            }
          }

          const fieldIdRemap = new Map<string, string>();
          const built = remapIdsForRepeatRow(
            plan.prototypeNode,
            idSeed,
            plan.slotId,
            item.itemKey,
            fieldIdRemap,
            limits.maxDepth
          );

          applyConditionRemap(built, fieldIdRemap, limits.maxDepth);
          const blockId = built.id as string;
          const insertPath = [...plan.parentPath, desiredIndex];

          tx.nodes.insert(built as unknown as Descendant, { at: insertPath });
          const insertedDigest = computeTemplateSubtreeDigest(built);

          tx.records.put(TEMPLATE_REPEAT_INSTANCE_RECORD_SET, blockId, {
            initialDigest: insertedDigest,
            itemKey: item.itemKey,
            slotId: plan.slotId,
          });
          insertedRowIds.push(blockId);
        }
      }
    }
  });

  ctx.syncAfterRemerge();

  return Object.freeze({
    diagnostics: Object.freeze(diagnostics),
    insertedRowIds: Object.freeze(insertedRowIds),
    movedRowIds: Object.freeze(movedRowIds),
    ok: true,
    preservedEditedRowIds: Object.freeze(preservedEditedRowIds),
    removedRowIds: Object.freeze(removedRowIds),
    retainedProtectedRowIds: Object.freeze(retainedProtectedRowIds),
    updatedVariables: Object.freeze(updatedVariables),
  });
};
