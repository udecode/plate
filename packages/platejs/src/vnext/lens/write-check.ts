import {
  applyStepsToValue,
  type CommitAdmission,
  type CommitDraft,
  type Descendant,
  type DocumentValue,
  isSafeObjectKey,
  type Step,
} from '../core';
import type {
  EditorLensBlockContext,
  LensDefinition,
  RecordLensHandle,
} from './types';

export function isRootAllowed(
  definition: LensDefinition,
  rootName: string
): boolean {
  if (typeof definition.roots === 'function') {
    return definition.roots(rootName);
  }
  if (definition.roots && typeof definition.roots.allow === 'function') {
    return definition.roots.allow(rootName);
  }
  return true;
}

function getRootBlocks(
  value: DocumentValue,
  root: string
): readonly Descendant[] {
  if (root === 'main') return value.children;
  if (
    value.roots &&
    isSafeObjectKey(root) &&
    Object.hasOwn(value.roots, root)
  ) {
    return value.roots[root];
  }
  return [];
}

function getStepTargetRoots(step: Step): readonly string[] {
  if (
    step.kind === 'setSelection' ||
    step.kind === 'recordOp' ||
    step.kind === 'setMeta'
  ) {
    return [];
  }
  if (step.kind === 'moveNode') {
    const fromRoot = step.fromRoot ?? 'main';
    const toRoot = step.toRoot ?? 'main';
    return fromRoot === toRoot ? [fromRoot] : [fromRoot, toRoot];
  }
  if (step.kind === 'rootOp') {
    return [step.root];
  }
  return [step.root ?? 'main'];
}

function safeBlockGuard(
  fn: ((node: Descendant, ctx: EditorLensBlockContext) => boolean) | undefined,
  node: Descendant | undefined,
  root: string
): boolean {
  if (!fn) return true;
  if (!node) return false;
  try {
    return Boolean(fn(node, { root }));
  } catch {
    return false;
  }
}

export function checkRootsWriteAdmission(
  definition: LensDefinition,
  draft: CommitDraft,
  lensName: string
): CommitAdmission | null {
  if (!definition.roots) return null;
  const spec =
    typeof definition.roots === 'object' ? definition.roots : undefined;

  for (const step of draft.steps) {
    if (
      step.kind === 'setSelection' ||
      step.kind === 'recordOp' ||
      step.kind === 'setMeta'
    ) {
      continue;
    }
    if (step.kind === 'rootOp') {
      if (spec) {
        if (step.op === 'create' && spec.allowCreate !== true) {
          return {
            allow: false,
            reason: `lens-root-create-denied:${lensName}:${step.root}`,
          };
        }
        if (step.op === 'delete' && spec.allowDelete !== true) {
          return {
            allow: false,
            reason: `lens-root-delete-denied:${lensName}:${step.root}`,
          };
        }
      }
      if (!isRootAllowed(definition, step.root)) {
        return {
          allow: false,
          reason: `lens-root-denied:${lensName}:${step.root}`,
        };
      }
      continue;
    }

    for (const root of getStepTargetRoots(step)) {
      if (!isRootAllowed(definition, root)) {
        return {
          allow: false,
          reason: `lens-root-denied:${lensName}:${root}`,
        };
      }
    }
  }
  return null;
}

export function checkRecordsWriteAdmission(
  definition: LensDefinition,
  draft: CommitDraft,
  lensName: string
): CommitAdmission | null {
  if (!definition.records) return null;

  if (typeof definition.records === 'function') {
    const pred = definition.records;
    for (const step of draft.steps) {
      if (step.kind !== 'recordOp') continue;
      const existing = draft.before.records?.[step.collection]?.[step.id];
      if (existing !== undefined && !pred(step.collection, step.id, existing)) {
        return {
          allow: false,
          reason: `lens-record-where-denied:${lensName}:${step.collection}`,
        };
      }
      if (
        step.next !== undefined &&
        !pred(step.collection, step.id, step.next)
      ) {
        return {
          allow: false,
          reason: `lens-record-where-denied:${lensName}:${step.collection}`,
        };
      }
    }
    return null;
  }

  const spec = definition.records;
  const setMap = new Map<string, RecordLensHandle>();
  for (const handle of spec.sets ?? []) {
    setMap.set(handle.collection, handle);
  }
  const defaultAccess = spec.defaultAccess ?? 'deny';

  for (const step of draft.steps) {
    if (step.kind !== 'recordOp') continue;
    const handle = setMap.get(step.collection);
    if (handle) {
      if (handle.readOnly) {
        return {
          allow: false,
          reason: `lens-record-read-only:${lensName}:${step.collection}`,
        };
      }
      const existing = draft.before.records?.[step.collection]?.[step.id];
      if (handle.spec.where) {
        if (existing !== undefined && !handle.spec.where(existing, step.id)) {
          return {
            allow: false,
            reason: `lens-record-where-denied:${lensName}:${step.collection}`,
          };
        }
        if (step.next !== undefined && !handle.spec.where(step.next, step.id)) {
          return {
            allow: false,
            reason: `lens-record-where-denied:${lensName}:${step.collection}`,
          };
        }
      }
      if (handle.spec.fields && step.next !== undefined) {
        const allowed = new Set(handle.spec.fields);
        if (
          step.next !== null &&
          typeof step.next === 'object' &&
          !Array.isArray(step.next)
        ) {
          for (const key of Object.keys(step.next)) {
            if (!allowed.has(key)) {
              return {
                allow: false,
                reason: `lens-record-field-denied:${lensName}:${step.collection}:${key}`,
              };
            }
          }
        }
        // Whole-record replacement under a field allowlist would wipe hidden existing fields.
        if (
          existing !== undefined &&
          existing !== null &&
          typeof existing === 'object' &&
          !Array.isArray(existing)
        ) {
          for (const key of Object.keys(existing)) {
            if (!allowed.has(key)) {
              return {
                allow: false,
                reason: `lens-record-field-denied:${lensName}:${step.collection}:${key}`,
              };
            }
          }
        }
      }
      continue;
    }
    if (defaultAccess === 'deny' || defaultAccess === 'read-only') {
      return {
        allow: false,
        reason: `lens-record-denied:${lensName}:${step.collection}`,
      };
    }
  }
  return null;
}

export function checkStateFieldsWriteAdmission(
  definition: LensDefinition,
  draft: CommitDraft,
  lensName: string
): CommitAdmission | null {
  if (!definition.stateFields || definition.stateFields === 'allow') {
    return null;
  }
  const allowed = Array.isArray(definition.stateFields)
    ? new Set(definition.stateFields)
    : null;
  for (const step of draft.steps) {
    if (step.kind !== 'setMeta') continue;
    if (!allowed) {
      return {
        allow: false,
        reason: `lens-state-fields-denied:${lensName}`,
      };
    }
    const touchedKeys = new Set([
      ...Object.keys(step.prev),
      ...Object.keys(step.next),
    ]);
    for (const key of touchedKeys) {
      if (!allowed.has(key)) {
        return {
          allow: false,
          reason: `lens-state-field-denied:${lensName}:${key}`,
        };
      }
    }
  }
  return null;
}

export function checkBlocksWriteAdmission(
  definition: LensDefinition,
  draft: CommitDraft,
  lensName: string
): CommitAdmission | null {
  if (!definition.blocks || typeof definition.blocks === 'function') {
    return null;
  }
  const spec = definition.blocks;
  if (!spec.writable && !spec.canInsert && !spec.canRemove) {
    return null;
  }

  const denyFallback = () => false;
  const writableGuard =
    spec.writable ?? (spec.select ? denyFallback : undefined);
  const removeGuard =
    spec.canRemove ?? spec.writable ?? (spec.select ? denyFallback : undefined);
  const insertGuard =
    spec.canInsert ?? spec.writable ?? (spec.select ? denyFallback : undefined);

  const isSelected = (
    blocks: readonly Descendant[],
    idx: number,
    root: string
  ): boolean => {
    if (!spec.select) return true;
    if (idx < 0 || idx >= blocks.length) return false;
    try {
      return spec.select(blocks, { root }).includes(idx);
    } catch {
      return false;
    }
  };

  let curValue = draft.before;

  for (const step of draft.steps) {
    if (
      step.kind === 'setSelection' ||
      step.kind === 'recordOp' ||
      step.kind === 'setMeta' ||
      step.kind === 'rootOp'
    ) {
      try {
        curValue = applyStepsToValue(curValue, [step]);
      } catch {
        return { allow: false, reason: `lens-block-step-invalid:${lensName}` };
      }
      continue;
    }

    if (step.kind === 'moveNode') {
      const fromRoot = step.fromRoot ?? 'main';
      const toRoot = step.toRoot ?? 'main';
      const fromBlocks = getRootBlocks(curValue, fromRoot);
      const fromIdx = step.from[0];
      const movedBlock =
        typeof fromIdx === 'number' ? fromBlocks[fromIdx] : undefined;
      if (step.from.length === 1) {
        if (
          typeof fromIdx !== 'number' ||
          !isSelected(fromBlocks, fromIdx, fromRoot) ||
          !safeBlockGuard(removeGuard, movedBlock, fromRoot)
        ) {
          return {
            allow: false,
            reason: `lens-block-remove-denied:${lensName}`,
          };
        }
      } else if (
        typeof fromIdx !== 'number' ||
        !isSelected(fromBlocks, fromIdx, fromRoot) ||
        !safeBlockGuard(writableGuard, movedBlock, fromRoot)
      ) {
        return {
          allow: false,
          reason: `lens-block-not-writable:${lensName}`,
        };
      }
      if (step.to.length === 1) {
        if (!safeBlockGuard(insertGuard, movedBlock, toRoot)) {
          return {
            allow: false,
            reason: `lens-block-insert-denied:${lensName}`,
          };
        }
      } else {
        const toBlocks = getRootBlocks(curValue, toRoot);
        const toIdx = step.to[0];
        const destBlock =
          typeof toIdx === 'number' ? toBlocks[toIdx] : undefined;
        if (
          typeof toIdx !== 'number' ||
          !isSelected(toBlocks, toIdx, toRoot) ||
          !safeBlockGuard(writableGuard, destBlock, toRoot)
        ) {
          return {
            allow: false,
            reason: `lens-block-not-writable:${lensName}`,
          };
        }
      }
    } else {
      const root = step.root ?? 'main';
      const blocks = getRootBlocks(curValue, root);
      if (step.kind === 'spliceChildren' && step.path.length === 0) {
        for (const inserted of step.insert) {
          if (!safeBlockGuard(insertGuard, inserted, root)) {
            return {
              allow: false,
              reason: `lens-block-insert-denied:${lensName}`,
            };
          }
        }
        const removeCount = step.removed.length;
        for (let i = 0; i < removeCount; i += 1) {
          const idx = step.index + i;
          const liveBlock = blocks[idx] ?? step.removed[i];
          if (
            !isSelected(blocks, idx, root) ||
            !safeBlockGuard(removeGuard, liveBlock, root)
          ) {
            return {
              allow: false,
              reason: `lens-block-remove-denied:${lensName}`,
            };
          }
        }
      } else if (step.kind === 'joinNodes' && step.path.length === 1) {
        const idx = step.path[0];
        if (typeof idx !== 'number' || idx < 1 || idx >= blocks.length) {
          return {
            allow: false,
            reason: `lens-block-not-writable:${lensName}`,
          };
        }
        if (
          !isSelected(blocks, idx - 1, root) ||
          !safeBlockGuard(writableGuard, blocks[idx - 1], root)
        ) {
          return {
            allow: false,
            reason: `lens-block-not-writable:${lensName}`,
          };
        }
        if (
          !isSelected(blocks, idx, root) ||
          !safeBlockGuard(removeGuard, blocks[idx], root)
        ) {
          return {
            allow: false,
            reason: `lens-block-remove-denied:${lensName}`,
          };
        }
      } else if (step.kind === 'splitNode' && step.path.length === 1) {
        const blockIdx = step.path[0];
        const targetBlock =
          typeof blockIdx === 'number' ? blocks[blockIdx] : undefined;
        if (
          typeof blockIdx !== 'number' ||
          !isSelected(blocks, blockIdx, root) ||
          !safeBlockGuard(writableGuard, targetBlock, root)
        ) {
          return {
            allow: false,
            reason: `lens-block-not-writable:${lensName}`,
          };
        }
        let nextVal: DocumentValue;
        try {
          nextVal = applyStepsToValue(curValue, [step]);
        } catch {
          return {
            allow: false,
            reason: `lens-block-step-invalid:${lensName}`,
          };
        }
        const splitRight = getRootBlocks(nextVal, root)[blockIdx + 1];
        if (!safeBlockGuard(insertGuard, splitRight, root)) {
          return {
            allow: false,
            reason: `lens-block-insert-denied:${lensName}`,
          };
        }
        curValue = nextVal;
        continue;
      } else {
        const blockIdx = step.path[0];
        const targetBlock =
          typeof blockIdx === 'number' ? blocks[blockIdx] : undefined;
        if (
          typeof blockIdx !== 'number' ||
          !isSelected(blocks, blockIdx, root) ||
          !safeBlockGuard(writableGuard, targetBlock, root)
        ) {
          return {
            allow: false,
            reason: `lens-block-not-writable:${lensName}`,
          };
        }
      }
    }

    try {
      curValue = applyStepsToValue(curValue, [step]);
    } catch {
      return { allow: false, reason: `lens-block-step-invalid:${lensName}` };
    }
  }
  return null;
}

export function checkFilteredWriteConfinement(
  definition: LensDefinition,
  draft: CommitDraft,
  lensName: string,
  projectNodes: (
    nodes: readonly Descendant[],
    root?: string
  ) => readonly Descendant[],
  hasExplicitBlockGuards = false
): CommitAdmission | null {
  const hasContentStep = draft.steps.some(
    (s) =>
      s.kind !== 'setSelection' && s.kind !== 'recordOp' && s.kind !== 'setMeta'
  );
  if (!hasContentStep) return null;

  if (definition.text?.mask !== undefined) {
    return {
      allow: false,
      reason: `lens-filtered-write:${lensName}`,
    };
  }

  if (!hasExplicitBlockGuards && definition.blocks !== undefined) {
    return {
      allow: false,
      reason: `lens-filtered-write:${lensName}`,
    };
  }

  if (typeof definition.projectNodes === 'function') {
    const touchedRoots = new Set<string>();
    for (const step of draft.steps) {
      for (const root of getStepTargetRoots(step)) {
        touchedRoots.add(root);
      }
    }
    if (touchedRoots.size === 0) touchedRoots.add('main');

    for (const root of touchedRoots) {
      const rawBefore = getRootBlocks(draft.before, root);
      const projBefore = projectNodes(rawBefore, root);
      if (
        projBefore.length !== rawBefore.length ||
        JSON.stringify(projBefore) !== JSON.stringify(rawBefore)
      ) {
        return {
          allow: false,
          reason: `lens-filtered-write:${lensName}`,
        };
      }
      const rawAfter = getRootBlocks(draft.after, root);
      const projAfter = projectNodes(rawAfter, root);
      if (
        projAfter.length !== rawAfter.length ||
        JSON.stringify(projAfter) !== JSON.stringify(rawAfter)
      ) {
        return {
          allow: false,
          reason: `lens-filtered-write:${lensName}`,
        };
      }
    }
  }
  return null;
}
