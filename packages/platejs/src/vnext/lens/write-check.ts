import {
  applyStep,
  type CommitAdmission,
  type CommitDraft,
  type Descendant,
  type DocumentValue,
  getPlainText,
  isSafeObjectKey,
  type Step,
} from '../core';
import type {
  EditorLensBlockContext,
  LensDefinition,
  RecordLensHandle,
} from './types';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

export function isRootAllowed(
  definition: LensDefinition,
  rootName: string
): boolean {
  try {
    if (typeof definition.roots === 'function') {
      return Boolean(definition.roots(rootName));
    }
    if (definition.roots && typeof definition.roots.allow === 'function') {
      return Boolean(definition.roots.allow(rootName));
    }
    return true;
  } catch {
    return false;
  }
}

export function computeSelectedIndices(
  definition: LensDefinition,
  blocks: readonly Descendant[],
  root: string
): Set<number> | null {
  if (!definition.blocks) return null;
  try {
    if (typeof definition.blocks === 'function') {
      const pred = definition.blocks;
      const set = new Set<number>();
      for (let i = 0; i < blocks.length; i += 1) {
        if (pred(blocks[i])) set.add(i);
      }
      return set;
    }
    if (typeof definition.blocks.select === 'function') {
      const indices = definition.blocks.select(blocks, { root });
      const set = new Set<number>();
      for (const idx of indices) {
        if (Number.isInteger(idx) && idx >= 0 && idx < blocks.length) {
          set.add(idx);
        }
      }
      return set;
    }
    return null;
  } catch {
    return new Set<number>();
  }
}

function getRootBlocksByOptRoot(
  value: DocumentValue,
  root: string | undefined
): readonly Descendant[] {
  if (root === undefined) return value.children;
  if (
    value.roots &&
    isSafeObjectKey(root) &&
    Object.hasOwn(value.roots, root)
  ) {
    return value.roots[root];
  }
  return [];
}

function safeBlockGuard(
  fn: ((node: any, ctx: EditorLensBlockContext) => boolean) | undefined,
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

export function blockHasMaskedText(
  definition: LensDefinition,
  block: Descendant | undefined
): boolean {
  if (!definition.text?.mask || !block) return false;
  try {
    const spans = definition.text.mask(getPlainText([block]));
    return spans.some(
      (s) =>
        Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start
    );
  } catch {
    return true;
  }
}

function checkStepRootAccess(
  definition: LensDefinition,
  step: Step,
  lensName: string
): CommitAdmission | null {
  if (step.kind === 'rootOp') {
    if (step.root === 'main') {
      return {
        allow: false,
        reason: `lens-root-reserved-main:${lensName}`,
      };
    }
    if (definition.roots) {
      if (typeof definition.roots === 'function') {
        return {
          allow: false,
          reason: `lens-root-op-denied:${lensName}:${step.root}`,
        };
      }
      if (step.op === 'create' && definition.roots.allowCreate !== true) {
        return {
          allow: false,
          reason: `lens-root-create-denied:${lensName}:${step.root}`,
        };
      }
      if (step.op === 'delete' && definition.roots.allowDelete !== true) {
        return {
          allow: false,
          reason: `lens-root-delete-denied:${lensName}:${step.root}`,
        };
      }
      if (!isRootAllowed(definition, step.root)) {
        return {
          allow: false,
          reason: `lens-root-denied:${lensName}:${step.root}`,
        };
      }
    }
    return null;
  }

  if (step.kind === 'moveNode') {
    if (step.fromRoot === 'main' || step.toRoot === 'main') {
      return {
        allow: false,
        reason: `lens-root-reserved-main:${lensName}`,
      };
    }
    const fromName = step.fromRoot ?? 'main';
    const toName = step.toRoot ?? 'main';
    if (!isRootAllowed(definition, fromName)) {
      return {
        allow: false,
        reason: `lens-root-denied:${lensName}:${fromName}`,
      };
    }
    if (!isRootAllowed(definition, toName)) {
      return { allow: false, reason: `lens-root-denied:${lensName}:${toName}` };
    }
    return null;
  }

  if (
    step.kind === 'spliceText' ||
    step.kind === 'setLeafMarks' ||
    step.kind === 'spliceChildren' ||
    step.kind === 'splitNode' ||
    step.kind === 'joinNodes' ||
    step.kind === 'setProps'
  ) {
    if (step.root === 'main') {
      return {
        allow: false,
        reason: `lens-root-reserved-main:${lensName}`,
      };
    }
    const rName = step.root ?? 'main';
    if (!isRootAllowed(definition, rName)) {
      return { allow: false, reason: `lens-root-denied:${lensName}:${rName}` };
    }
  }
  return null;
}

function checkRecordStep(
  definition: LensDefinition,
  setMap: ReadonlyMap<string, RecordLensHandle>,
  curDoc: DocumentValue,
  step: Extract<Step, { readonly kind: 'recordOp' }>,
  lensName: string
): CommitAdmission | null {
  // Block suggesting-mode exfiltration/tampering of hidden/denied/masked content via records.suggestions.
  if (step.collection === 'suggestions') {
    const sugTargets = [step.next, curDoc.records?.suggestions?.[step.id]];
    for (const sug of sugTargets) {
      if (!sug || !isPlainRecord(sug) || !Array.isArray(sug.path)) continue;
      const sugRoot = typeof sug.root === 'string' ? sug.root : undefined;
      const sugRootName = sugRoot ?? 'main';
      if (!isRootAllowed(definition, sugRootName)) {
        return {
          allow: false,
          reason: `lens-suggestion-root-denied:${lensName}:${sugRootName}`,
        };
      }
      const blocks = getRootBlocksByOptRoot(curDoc, sugRoot);
      const blockIdx = sug.path[0];
      if (typeof blockIdx === 'number') {
        const selected = computeSelectedIndices(
          definition,
          blocks,
          sugRootName
        );
        if (selected && !selected.has(blockIdx)) {
          return {
            allow: false,
            reason: `lens-suggestion-block-hidden:${lensName}`,
          };
        }
        if (blockHasMaskedText(definition, blocks[blockIdx])) {
          return {
            allow: false,
            reason: `lens-suggestion-masked-block:${lensName}`,
          };
        }
      }
    }
  }

  if (!definition.records) return null;

  const existing = curDoc.records?.[step.collection]?.[step.id];

  if (typeof definition.records === 'function') {
    const pred = definition.records;
    try {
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
    } catch {
      return {
        allow: false,
        reason: `lens-record-where-denied:${lensName}:${step.collection}`,
      };
    }
    return null;
  }

  const defaultAccess = definition.records.defaultAccess ?? 'deny';
  const handle = setMap.get(step.collection);
  if (handle) {
    if (handle.readOnly) {
      return {
        allow: false,
        reason: `lens-record-read-only:${lensName}:${step.collection}`,
      };
    }
    if (handle.spec.where) {
      try {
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
      } catch {
        return {
          allow: false,
          reason: `lens-record-where-denied:${lensName}:${step.collection}`,
        };
      }
    }
    if (handle.spec.fields) {
      const allowed = new Set(handle.spec.fields);
      if (step.next !== undefined) {
        if (!isPlainRecord(step.next)) {
          return {
            allow: false,
            reason: `lens-record-field-denied:${lensName}:${step.collection}`,
          };
        }
        for (const key of Object.keys(step.next)) {
          if (!allowed.has(key)) {
            return {
              allow: false,
              reason: `lens-record-field-denied:${lensName}:${step.collection}:${key}`,
            };
          }
        }
      }
      if (isPlainRecord(existing)) {
        for (const key of Object.keys(existing)) {
          if (!allowed.has(key)) {
            return {
              allow: false,
              reason: `lens-record-hidden-field-wipe:${lensName}:${step.collection}:${key}`,
            };
          }
        }
      }
    }
    return null;
  }

  if (defaultAccess === 'deny' || defaultAccess === 'read-only') {
    return {
      allow: false,
      reason: `lens-record-denied:${lensName}:${step.collection}`,
    };
  }
  return null;
}

function checkStateFieldsStep(
  definition: LensDefinition,
  step: Extract<Step, { readonly kind: 'setMeta' }>,
  lensName: string
): CommitAdmission | null {
  if (!definition.stateFields || definition.stateFields === 'allow') {
    return null;
  }
  if (!Array.isArray(definition.stateFields)) {
    return { allow: false, reason: `lens-state-fields-denied:${lensName}` };
  }
  const allowed = new Set(definition.stateFields);
  for (const key of Object.keys(step.prev)) {
    if (!allowed.has(key)) {
      return {
        allow: false,
        reason: `lens-state-field-denied:${lensName}:${key}`,
      };
    }
  }
  for (const key of Object.keys(step.next)) {
    if (!allowed.has(key)) {
      return {
        allow: false,
        reason: `lens-state-field-denied:${lensName}:${key}`,
      };
    }
  }
  return null;
}

/**
 * Evaluates all declarative lens write rules step-by-step against the evolving
 * document state so multi-step index shifts, hidden blocks, masked text,
 * joinNodes/splitNode/moveNode/rootOp, record filters, and stateFields cannot bypass confinement.
 */
export function evaluateLensWriteAdmission(params: {
  readonly definition: LensDefinition;
  readonly draft: CommitDraft;
  readonly hasExplicitBlockGuards: boolean;
  readonly lensName: string;
  readonly projectNodes: (
    nodes: readonly Descendant[],
    root?: string
  ) => readonly Descendant[];
  readonly setMap: ReadonlyMap<string, RecordLensHandle>;
}): CommitAdmission {
  const {
    definition,
    draft,
    hasExplicitBlockGuards,
    lensName,
    projectNodes,
    setMap,
  } = params;
  const blocksSpec =
    typeof definition.blocks === 'object' && definition.blocks !== null
      ? definition.blocks
      : null;
  const blocksReadOnly = blocksSpec?.readOnly === true;
  const effectiveCanRemove =
    blocksSpec?.canRemove ?? blocksSpec?.writable ?? undefined;
  const effectiveCanInsert = blocksSpec?.canInsert;
  const effectiveWritable = blocksSpec?.writable;
  const isFilteredWithoutGuards = (
    blocks: readonly Descendant[],
    rName: string
  ): boolean =>
    !hasExplicitBlockGuards &&
    !definition.allowWrite &&
    (definition.text?.mask !== undefined ||
      definition.blocks !== undefined ||
      (typeof definition.projectNodes === 'function' &&
        projectNodes(blocks, rName).length !== blocks.length));

  let curDoc: DocumentValue = draft.before;

  for (const step of draft.steps) {
    if (step.kind === 'setSelection') continue;

    if (step.kind === 'setMeta') {
      const metaDenied = checkStateFieldsStep(definition, step, lensName);
      if (metaDenied) return metaDenied;
      try {
        curDoc = applyStep(curDoc, step);
      } catch {
        return { allow: false, reason: `lens-step-apply-failed:${lensName}` };
      }
      continue;
    }

    if (step.kind === 'recordOp') {
      const recDenied = checkRecordStep(
        definition,
        setMap,
        curDoc,
        step,
        lensName
      );
      if (recDenied) return recDenied;
      try {
        curDoc = applyStep(curDoc, step);
      } catch {
        return { allow: false, reason: `lens-step-apply-failed:${lensName}` };
      }
      continue;
    }

    // Content step (blocks/roots)
    if (blocksReadOnly) {
      return { allow: false, reason: `lens-blocks-read-only:${lensName}` };
    }

    const rootDenied = checkStepRootAccess(definition, step, lensName);
    if (rootDenied) return rootDenied;

    if (step.kind === 'rootOp') {
      const prevBlocks = getRootBlocksByOptRoot(curDoc, step.root);
      const nextBlocks = step.next ?? [];
      if (
        isFilteredWithoutGuards(prevBlocks, step.root) ||
        (step.op === 'create' && isFilteredWithoutGuards(nextBlocks, step.root))
      ) {
        return { allow: false, reason: `lens-filtered-write:${lensName}` };
      }
      if (step.op === 'delete' || prevBlocks.length > 0) {
        const prevSelected = computeSelectedIndices(
          definition,
          prevBlocks,
          step.root
        );
        for (let i = 0; i < prevBlocks.length; i += 1) {
          const removed = prevBlocks[i];
          if (prevSelected && !prevSelected.has(i)) {
            return {
              allow: false,
              reason: `lens-hidden-block-write:${lensName}`,
            };
          }
          if (blockHasMaskedText(definition, removed)) {
            return {
              allow: false,
              reason: `lens-masked-block-write:${lensName}`,
            };
          }
          if (!safeBlockGuard(effectiveCanRemove, removed, step.root)) {
            return {
              allow: false,
              reason: `lens-block-remove-denied:${lensName}`,
            };
          }
        }
      }
      if (step.op === 'create') {
        for (const inserted of nextBlocks) {
          if (!safeBlockGuard(effectiveCanInsert, inserted, step.root)) {
            return {
              allow: false,
              reason: `lens-block-insert-denied:${lensName}`,
            };
          }
          if (blockHasMaskedText(definition, inserted)) {
            return {
              allow: false,
              reason: `lens-masked-block-write:${lensName}`,
            };
          }
        }
      }
      try {
        curDoc = applyStep(curDoc, step);
      } catch {
        return { allow: false, reason: `lens-step-apply-failed:${lensName}` };
      }
      continue;
    }

    if (step.kind === 'moveNode') {
      const fromOpt = step.fromRoot;
      const toOpt = step.toRoot;
      const fromName = fromOpt ?? 'main';
      const toName = toOpt ?? 'main';
      const fromBlocks = getRootBlocksByOptRoot(curDoc, fromOpt);
      const toBlocks = getRootBlocksByOptRoot(curDoc, toOpt);
      const fromIdx = step.from[0];
      const movedRootBlock =
        typeof fromIdx === 'number' ? fromBlocks[fromIdx] : undefined;

      const fromSel = computeSelectedIndices(definition, fromBlocks, fromName);
      if (
        isFilteredWithoutGuards(fromBlocks, fromName) ||
        (fromName !== toName && isFilteredWithoutGuards(toBlocks, toName))
      ) {
        return { allow: false, reason: `lens-filtered-write:${lensName}` };
      }
      if (fromSel && typeof fromIdx === 'number' && !fromSel.has(fromIdx)) {
        return { allow: false, reason: `lens-hidden-block-write:${lensName}` };
      }
      if (blockHasMaskedText(definition, movedRootBlock)) {
        return { allow: false, reason: `lens-masked-block-write:${lensName}` };
      }

      if (step.from.length === 1) {
        if (!safeBlockGuard(effectiveCanRemove, movedRootBlock, fromName)) {
          return {
            allow: false,
            reason: `lens-block-remove-denied:${lensName}`,
          };
        }
      } else if (!safeBlockGuard(effectiveWritable, movedRootBlock, fromName)) {
        return { allow: false, reason: `lens-block-not-writable:${lensName}` };
      }

      if (step.to.length > 1) {
        const rawDestIdx = step.to[0];
        const origDestIdx =
          typeof rawDestIdx === 'number' &&
          fromName === toName &&
          step.from.length === 1 &&
          typeof fromIdx === 'number' &&
          fromIdx <= rawDestIdx
            ? rawDestIdx + 1
            : rawDestIdx;
        const destBlock =
          typeof origDestIdx === 'number' ? toBlocks[origDestIdx] : undefined;
        const toSel = computeSelectedIndices(definition, toBlocks, toName);
        if (
          toSel &&
          typeof origDestIdx === 'number' &&
          !toSel.has(origDestIdx)
        ) {
          return {
            allow: false,
            reason: `lens-hidden-block-write:${lensName}`,
          };
        }
        if (blockHasMaskedText(definition, destBlock)) {
          return {
            allow: false,
            reason: `lens-masked-block-write:${lensName}`,
          };
        }
        if (!safeBlockGuard(effectiveWritable, destBlock, toName)) {
          return {
            allow: false,
            reason: `lens-block-not-writable:${lensName}`,
          };
        }
      }

      let nextDoc: DocumentValue;
      try {
        nextDoc = applyStep(curDoc, step);
      } catch {
        return { allow: false, reason: `lens-step-apply-failed:${lensName}` };
      }

      if (step.from.length > 1 && typeof fromIdx === 'number') {
        const srcAfterBlocks = getRootBlocksByOptRoot(nextDoc, fromOpt);
        const srcAfterIdx =
          fromOpt === toOpt &&
          step.to.length === 1 &&
          typeof step.to[0] === 'number' &&
          step.to[0] <= fromIdx
            ? fromIdx + 1
            : fromIdx;
        if (blockHasMaskedText(definition, srcAfterBlocks[srcAfterIdx])) {
          return {
            allow: false,
            reason: `lens-masked-block-write:${lensName}`,
          };
        }
      }
      const destBlocks = getRootBlocksByOptRoot(nextDoc, toOpt);
      const destAfter = destBlocks[step.to[0]];
      if (
        step.to.length === 1 &&
        !safeBlockGuard(effectiveCanInsert, destAfter, toName)
      ) {
        return {
          allow: false,
          reason: `lens-block-insert-denied:${lensName}`,
        };
      }
      if (blockHasMaskedText(definition, destAfter)) {
        return { allow: false, reason: `lens-masked-block-write:${lensName}` };
      }
      curDoc = nextDoc;
      continue;
    }

    const optRoot = step.root;
    const rootName = optRoot ?? 'main';
    const beforeBlocks = getRootBlocksByOptRoot(curDoc, optRoot);
    const selectedBefore = computeSelectedIndices(
      definition,
      beforeBlocks,
      rootName
    );

    if (isFilteredWithoutGuards(beforeBlocks, rootName)) {
      return { allow: false, reason: `lens-filtered-write:${lensName}` };
    }

    if (step.kind === 'spliceChildren' && step.path.length === 0) {
      for (let k = 0; k < step.removed.length; k += 1) {
        const idx = step.index + k;
        if (selectedBefore && !selectedBefore.has(idx)) {
          return {
            allow: false,
            reason: `lens-hidden-block-write:${lensName}`,
          };
        }
        if (blockHasMaskedText(definition, beforeBlocks[idx])) {
          return {
            allow: false,
            reason: `lens-masked-block-write:${lensName}`,
          };
        }
        if (
          !safeBlockGuard(
            effectiveCanRemove,
            beforeBlocks[idx] ?? step.removed[k],
            rootName
          )
        ) {
          return {
            allow: false,
            reason: `lens-block-remove-denied:${lensName}`,
          };
        }
      }
      for (const inserted of step.insert) {
        if (!safeBlockGuard(effectiveCanInsert, inserted, rootName)) {
          return {
            allow: false,
            reason: `lens-block-insert-denied:${lensName}`,
          };
        }
        if (blockHasMaskedText(definition, inserted)) {
          return {
            allow: false,
            reason: `lens-masked-block-write:${lensName}`,
          };
        }
      }
      try {
        curDoc = applyStep(curDoc, step);
      } catch {
        return { allow: false, reason: `lens-step-apply-failed:${lensName}` };
      }
      continue;
    }

    const blockIdx = step.path[0];
    const targetBefore =
      typeof blockIdx === 'number' ? beforeBlocks[blockIdx] : undefined;

    if (
      selectedBefore &&
      typeof blockIdx === 'number' &&
      !selectedBefore.has(blockIdx)
    ) {
      return { allow: false, reason: `lens-hidden-block-write:${lensName}` };
    }
    if (blockHasMaskedText(definition, targetBefore)) {
      return { allow: false, reason: `lens-masked-block-write:${lensName}` };
    }

    if (step.kind === 'joinNodes' && step.path.length === 1) {
      const prevIdx = blockIdx - 1;
      const prevBlock = prevIdx >= 0 ? beforeBlocks[prevIdx] : undefined;
      if (selectedBefore && !selectedBefore.has(prevIdx)) {
        return { allow: false, reason: `lens-hidden-block-write:${lensName}` };
      }
      if (blockHasMaskedText(definition, prevBlock)) {
        return { allow: false, reason: `lens-masked-block-write:${lensName}` };
      }
      if (!safeBlockGuard(effectiveWritable, prevBlock, rootName)) {
        return { allow: false, reason: `lens-block-not-writable:${lensName}` };
      }
      if (!safeBlockGuard(effectiveCanRemove, targetBefore, rootName)) {
        return { allow: false, reason: `lens-block-remove-denied:${lensName}` };
      }
      let nextDoc: DocumentValue;
      try {
        nextDoc = applyStep(curDoc, step);
      } catch {
        return { allow: false, reason: `lens-step-apply-failed:${lensName}` };
      }
      const afterBlocks = getRootBlocksByOptRoot(nextDoc, optRoot);
      if (blockHasMaskedText(definition, afterBlocks[prevIdx])) {
        return { allow: false, reason: `lens-masked-block-write:${lensName}` };
      }
      curDoc = nextDoc;
      continue;
    }

    if (!safeBlockGuard(effectiveWritable, targetBefore, rootName)) {
      return { allow: false, reason: `lens-block-not-writable:${lensName}` };
    }

    let nextDoc: DocumentValue;
    try {
      nextDoc = applyStep(curDoc, step);
    } catch {
      return { allow: false, reason: `lens-step-apply-failed:${lensName}` };
    }

    const afterBlocks = getRootBlocksByOptRoot(nextDoc, optRoot);
    const targetAfter =
      typeof blockIdx === 'number' ? afterBlocks[blockIdx] : undefined;

    if (blockHasMaskedText(definition, targetAfter)) {
      return { allow: false, reason: `lens-masked-block-write:${lensName}` };
    }

    if (step.kind === 'setProps' && step.path.length === 1) {
      if (!safeBlockGuard(effectiveWritable, targetAfter, rootName)) {
        return { allow: false, reason: `lens-block-not-writable:${lensName}` };
      }
      const selectedAfter = computeSelectedIndices(
        definition,
        afterBlocks,
        rootName
      );
      if (selectedAfter && !selectedAfter.has(blockIdx)) {
        return { allow: false, reason: `lens-hidden-block-write:${lensName}` };
      }
    }

    if (step.kind === 'splitNode' && step.path.length === 1) {
      const rightCreated = afterBlocks[blockIdx + 1];
      if (!safeBlockGuard(effectiveCanInsert, rightCreated, rootName)) {
        return { allow: false, reason: `lens-block-insert-denied:${lensName}` };
      }
      if (blockHasMaskedText(definition, rightCreated)) {
        return { allow: false, reason: `lens-masked-block-write:${lensName}` };
      }
    }

    curDoc = nextDoc;
  }

  if (definition.allowWrite) {
    return definition.allowWrite(draft);
  }
  return { allow: true };
}
