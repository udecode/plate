import {
  CLAUSE_ELEMENT_TYPE,
  type ClauseMatch,
  type ClausePosition,
  DEFAULT_PLAYBOOK_LIMITS,
  type FallbackSwapPlan,
  type FieldTransferRecord,
  type PlanFallbackSwapOptions,
  type PlaybookClauseRule,
  type PlaybookDocumentInput,
  type PlaybookElementNode,
} from './playbook-01';
import {
  buildClauseContainer,
  collectNamedFieldValues,
  defaultIdFactory,
  type ExtractedFieldSlot,
  hydrateNamedFieldValues,
} from './playbook-04';

/**
 * Plans a slot-safe tracked fallback swap for a confirmed clause match,
 * transferring filled inline `field` values by semantic `name` with type/bounds
 * validation, fresh unique `fieldId`s, intra-clause condition remapping, and
 * explicit `fieldsPreserved` / `fieldsDropped` accounting.
 */
export function planFallbackSwap(
  document: PlaybookDocumentInput,
  match: ClauseMatch,
  rule: PlaybookClauseRule,
  targetPosition: ClausePosition,
  playbookVersion: string,
  options?: PlanFallbackSwapOptions
): FallbackSwapPlan {
  const idFactory = options?.idFactory ?? defaultIdFactory;
  const counter = { count: 0 };
  let occurrenceId = options?.clauseOccurrenceId ?? match.clauseOccurrenceId;
  if (!occurrenceId) {
    const occIndex = counter.count;
    counter.count += 1;
    occurrenceId = idFactory('occ', occIndex);
  }

  const targetSlice =
    match.startIndex >= 0 && match.endIndex >= match.startIndex
      ? document.children.slice(match.startIndex, match.endIndex + 1)
      : [];

  const extractedSlots: ExtractedFieldSlot[] = [];
  collectNamedFieldValues(
    targetSlice,
    0,
    DEFAULT_PLAYBOOK_LIMITS.maxNestingDepth,
    extractedSlots
  );
  const availableByName = new Map<string, ExtractedFieldSlot[]>();
  for (const slot of extractedSlots) {
    const queue = availableByName.get(slot.name) ?? [];
    queue.push(slot);
    availableByName.set(slot.name, queue);
  }

  const remapped = buildClauseContainer(rule, targetPosition, {
    clauseOccurrenceId: occurrenceId,
    idFactory: (prefix, idx) => idFactory(prefix, idx + counter.count),
    locked: false,
    playbookVersion,
  });

  const fieldsPreserved: FieldTransferRecord[] = [];
  const fieldsDropped: FieldTransferRecord[] = [];
  const hydrated = hydrateNamedFieldValues(
    remapped,
    availableByName,
    fieldsPreserved,
    fieldsDropped,
    0,
    DEFAULT_PLAYBOOK_LIMITS.maxNestingDepth
  ) as PlaybookElementNode;

  // Any remaining extracted field values whose slot name is absent from the
  // fallback position are explicitly reported as dropped.
  for (const remaining of availableByName.values()) {
    for (const slot of remaining) {
      fieldsDropped.push({
        kind: slot.kind,
        name: slot.name,
        reason: `Target position "${targetPosition.label}" omits field "${slot.name}".`,
        value: slot.value,
      });
    }
  }

  return {
    clauseId: rule.clauseId,
    clauseOccurrenceId: occurrenceId,
    clauseVersion: playbookVersion,
    expectedFingerprint: match.fingerprint,
    fieldsDropped,
    fieldsPreserved,
    positionId: targetPosition.id,
    replacementNode: {
      ...hydrated,
      clauseId: rule.clauseId,
      clauseOccurrenceId: occurrenceId,
      clauseVersion: playbookVersion,
      type: CLAUSE_ELEMENT_TYPE,
    },
    targetBlockIds: match.blockIds,
    targetEndIndex: match.endIndex,
    targetStartIndex: match.startIndex,
  };
}
