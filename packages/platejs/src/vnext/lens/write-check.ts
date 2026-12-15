import {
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
  if (step.kind === 'moveNode') {
    const fromRoot = step.fromRoot ?? 'main';
    const toRoot = step.toRoot ?? 'main';
    return fromRoot === toRoot ? [fromRoot] : [fromRoot, toRoot];
  }
  if (step.kind === 'rootOp') {
    return [step.root];
  }
  if ('root' in step) {
    return [step.root ?? 'main'];
  }
  return [];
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
      if (
        handle.spec.fields &&
        step.next !== undefined &&
        step.next !== null &&
        typeof step.next === 'object' &&
        !Array.isArray(step.next)
      ) {
        const allowed = new Set(handle.spec.fields);
        for (const key of Object.keys(step.next)) {
          if (!allowed.has(key)) {
            return {
              allow: false,
              reason: `lens-record-field-denied:${lensName}:${step.collection}:${key}`,
            };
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
    for (const key of Object.keys(step.next)) {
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
  for (const step of draft.steps) {
    if (
      step.kind === 'setSelection' ||
      step.kind === 'recordOp' ||
      step.kind === 'setMeta' ||
      step.kind === 'rootOp'
    ) {
      continue;
    }
    if (step.kind === 'moveNode') {
      const fromRoot = step.fromRoot ?? 'main';
      const toRoot = step.toRoot ?? 'main';
      const fromBlocks = getRootBlocks(draft.before, fromRoot);
      const movedBlock =
        step.from.length > 0 ? fromBlocks[step.from[0]] : undefined;
      if (step.from.length === 1) {
        if (!safeBlockGuard(spec.canRemove, movedBlock, fromRoot)) {
          return {
            allow: false,
            reason: `lens-block-remove-denied:${lensName}`,
          };
        }
      } else if (!safeBlockGuard(spec.writable, movedBlock, fromRoot)) {
        return {
          allow: false,
          reason: `lens-block-not-writable:${lensName}`,
        };
      }
      if (step.to.length === 1) {
        if (!safeBlockGuard(spec.canInsert, movedBlock, toRoot)) {
          return {
            allow: false,
            reason: `lens-block-insert-denied:${lensName}`,
          };
        }
      } else {
        const toBlocks = getRootBlocks(draft.before, toRoot);
        const destBlock = step.to.length > 0 ? toBlocks[step.to[0]] : undefined;
        if (!safeBlockGuard(spec.writable, destBlock, toRoot)) {
          return {
            allow: false,
            reason: `lens-block-not-writable:${lensName}`,
          };
        }
      }
      continue;
    }

    const root = step.root ?? 'main';
    const blocks = getRootBlocks(draft.before, root);
    if (step.kind === 'spliceChildren' && step.path.length === 0) {
      for (const inserted of step.insert) {
        if (!safeBlockGuard(spec.canInsert, inserted, root)) {
          return {
            allow: false,
            reason: `lens-block-insert-denied:${lensName}`,
          };
        }
      }
      for (const removed of step.removed) {
        if (!safeBlockGuard(spec.canRemove, removed, root)) {
          return {
            allow: false,
            reason: `lens-block-remove-denied:${lensName}`,
          };
        }
      }
      continue;
    }

    const blockIdx = step.path[0];
    const targetBlock =
      typeof blockIdx === 'number' ? blocks[blockIdx] : undefined;
    if (!safeBlockGuard(spec.writable, targetBlock, root)) {
      return {
        allow: false,
        reason: `lens-block-not-writable:${lensName}`,
      };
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
  ) => readonly Descendant[]
): CommitAdmission | null {
  const hasContentStep = draft.steps.some(
    (s) =>
      s.kind !== 'setSelection' && s.kind !== 'recordOp' && s.kind !== 'setMeta'
  );
  if (!hasContentStep) return null;

  if (definition.text?.mask !== undefined || definition.blocks !== undefined) {
    return {
      allow: false,
      reason: `lens-filtered-write:${lensName}`,
    };
  }

  const touchedRoots = new Set<string>();
  for (const step of draft.steps) {
    for (const root of getStepTargetRoots(step)) {
      touchedRoots.add(root);
    }
  }
  if (touchedRoots.size === 0) touchedRoots.add('main');

  for (const root of touchedRoots) {
    const raw = getRootBlocks(draft.before, root);
    if (projectNodes(raw, root).length !== raw.length) {
      return {
        allow: false,
        reason: `lens-filtered-write:${lensName}`,
      };
    }
  }
  return null;
}
