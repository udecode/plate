import { isPlainRecord } from '../internal/engine-kit';
import {
  type PlaybookNode,
  isElementNode,
  isTextNode,
  FORBIDDEN_KEYS,
  FIELD_ELEMENT_TYPE,
  type PlaybookElementNode,
  readOptionalString,
  type FieldTransferRecord,
  type PlaybookClauseRule,
  type ClausePosition,
  type BuildClauseContainerOptions,
  fingerprintClauseText,
  DEFAULT_PLAYBOOK_LIMITS,
  CLAUSE_ELEMENT_TYPE,
  type PlaybookDocumentInput,
  type ClauseMatch,
  type PlanFallbackSwapOptions,
  type FallbackSwapPlan,
} from './clauses';

function cloneNodeWithFreshIds(
  node: PlaybookNode,
  idFactory: (prefix: string, index: number) => string,
  counter: { count: number },
  fieldIdRemap: Map<string, string>,
  depth: number,
  maxDepth: number
): PlaybookNode {
  if (depth > maxDepth || !isElementNode(node)) {
    return isTextNode(node) ? { ...node } : node;
  }

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (FORBIDDEN_KEYS.has(key) || key === 'children' || key === 'id') continue;
    if (node.type === FIELD_ELEMENT_TYPE && key === 'fieldId') continue;
    out[key] = value;
  }

  if (node.type === FIELD_ELEMENT_TYPE) {
    const fieldIndex = counter.count;
    counter.count += 1;
    const freshFieldId = idFactory('fld', fieldIndex);
    if (typeof node.fieldId === 'string' && node.fieldId.length > 0) {
      fieldIdRemap.set(node.fieldId, freshFieldId);
    }
    out.fieldId = freshFieldId;
  }

  out.children = node.children.map((child) =>
    cloneNodeWithFreshIds(
      child,
      idFactory,
      counter,
      fieldIdRemap,
      depth + 1,
      maxDepth
    )
  );

  return out as PlaybookElementNode;
}

function remapConditionObject(
  condition: Record<string, unknown>,
  remap: ReadonlyMap<string, string>,
  depth: number
): Record<string, unknown> {
  if (depth > 8) return condition;
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(condition)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    if (key === 'ref' && typeof value === 'string' && remap.has(value)) {
      next[key] = remap.get(value);
    } else if ((key === 'all' || key === 'any') && Array.isArray(value)) {
      next[key] = value.map((item) =>
        isPlainRecord(item)
          ? remapConditionObject(item, remap, depth + 1)
          : item
      );
    } else {
      next[key] = value;
    }
  }
  return next;
}

function remapFieldConditions(
  node: PlaybookNode,
  fieldIdRemap: ReadonlyMap<string, string>,
  depth: number,
  maxDepth: number
): PlaybookNode {
  if (depth > maxDepth || !isElementNode(node)) return node;

  const remappedChildren = node.children.map((child) =>
    remapFieldConditions(child, fieldIdRemap, depth + 1, maxDepth)
  );

  if (node.type === FIELD_ELEMENT_TYPE && isPlainRecord(node.condition)) {
    return {
      ...node,
      children: remappedChildren,
      condition: remapConditionObject(node.condition, fieldIdRemap, 0),
    };
  }

  return {
    ...node,
    children: remappedChildren,
  };
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoCalendarDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value)
  );
}

function readFieldOptionValues(
  fieldNode: PlaybookElementNode
): readonly string[] {
  if (!Array.isArray(fieldNode.options)) return [];
  const values: string[] = [];
  for (const opt of fieldNode.options) {
    if (isPlainRecord(opt) && typeof opt.value === 'string') {
      values.push(opt.value);
    } else if (typeof opt === 'string') {
      values.push(opt);
    }
  }
  return values;
}

/**
 * Validates whether a transferred inline `field` value satisfies Plate's
 * `fitsField` contract (`kind`, `options`, `max`, strict ISO calendar date,
 * no `-0`, no line breaks in `text`, no duplicate `multiple` entries).
 */
export function isFieldValueCompatible(
  fieldNode: PlaybookElementNode,
  value: unknown
): boolean {
  if (value === undefined) return true;
  if (value === null) return false;
  const kind = typeof fieldNode.kind === 'string' ? fieldNode.kind : 'text';

  switch (kind) {
    case 'boolean':
    case 'checkbox': {
      return typeof value === 'boolean';
    }
    case 'number': {
      return (
        typeof value === 'number' &&
        Number.isFinite(value) &&
        !Object.is(value, -0)
      );
    }
    case 'choice': {
      if (typeof value !== 'string') return false;
      const options = readFieldOptionValues(fieldNode);
      return options.includes(value);
    }
    case 'multiple': {
      if (!Array.isArray(value)) return false;
      if (!value.every((item): item is string => typeof item === 'string')) {
        return false;
      }
      if (
        typeof fieldNode.max === 'number' &&
        Number.isInteger(fieldNode.max) &&
        fieldNode.max >= 1 &&
        value.length > fieldNode.max
      ) {
        return false;
      }
      const allowed = new Set(readFieldOptionValues(fieldNode));
      const seen = new Set<string>();
      for (const entry of value) {
        if (!allowed.has(entry) || seen.has(entry)) return false;
        seen.add(entry);
      }
      return true;
    }
    case 'date': {
      return typeof value === 'string' && isValidIsoCalendarDate(value);
    }
    case 'text': {
      return typeof value === 'string' && !/[\n\r]/.test(value);
    }
    default: {
      return typeof value === 'string';
    }
  }
}

type ExtractedFieldSlot = Readonly<{
  kind: string;
  name: string;
  value: unknown;
}>;

function collectNamedFieldValues(
  nodes: readonly PlaybookNode[],
  depth: number,
  maxDepth: number,
  out: ExtractedFieldSlot[]
): void {
  if (depth > maxDepth) return;
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (node.type === FIELD_ELEMENT_TYPE) {
      const name = readOptionalString(node, 'name');
      if (name && node.value !== undefined) {
        out.push({
          kind: typeof node.kind === 'string' ? node.kind : 'text',
          name,
          value: node.value,
        });
      }
      continue;
    }
    collectNamedFieldValues(node.children, depth + 1, maxDepth, out);
  }
}

function hydrateNamedFieldValues(
  node: PlaybookNode,
  availableByName: Map<string, ExtractedFieldSlot[]>,
  preserved: FieldTransferRecord[],
  dropped: FieldTransferRecord[],
  depth: number,
  maxDepth: number
): PlaybookNode {
  if (depth > maxDepth || !isElementNode(node)) return node;

  if (node.type === FIELD_ELEMENT_TYPE) {
    const name = readOptionalString(node, 'name');
    if (name) {
      const queue = availableByName.get(name);
      const slot = queue?.shift();
      if (slot) {
        if (isFieldValueCompatible(node, slot.value)) {
          preserved.push({
            kind: typeof node.kind === 'string' ? node.kind : 'text',
            name,
            value: slot.value,
          });
          return {
            ...node,
            value: slot.value,
          };
        }
        dropped.push({
          kind: slot.kind,
          name,
          reason: `Incompatible target field kind "${typeof node.kind === 'string' ? node.kind : 'text'}".`,
          value: slot.value,
        });
      }
    }
    return node;
  }

  return {
    ...node,
    children: node.children.map((child) =>
      hydrateNamedFieldValues(
        child,
        availableByName,
        preserved,
        dropped,
        depth + 1,
        maxDepth
      )
    ),
  };
}

function defaultIdFactory(prefix: string, index: number): string {
  return `${prefix}_${Date.now().toString(36)}_${index.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Builds a registry-owned `type: 'clause'` container element carrying ONLY
 * opaque identifiers (`clauseId`, `clauseVersion`, `clauseOccurrenceId`) and
 * never internal strategy (`tier` or `rationale`).
 */
export function buildClauseContainer(
  rule: PlaybookClauseRule,
  position: ClausePosition,
  options?: BuildClauseContainerOptions
): PlaybookElementNode {
  const idFactory = options?.idFactory ?? defaultIdFactory;
  const counter = { count: 0 };
  const fieldIdRemap = new Map<string, string>();
  const occurrenceId =
    options?.clauseOccurrenceId ??
    `occ_${rule.clauseId}_${fingerprintClauseText(`${rule.clauseId}:${position.id}`).slice(0, 8)}`;

  const rawChildren: readonly PlaybookElementNode[] =
    position.blocks && position.blocks.length > 0
      ? position.blocks
      : [
          {
            children: [{ text: rule.title }],
            level: 3,
            type: 'heading',
          },
          ...(position.text ?? '')
            .split(/\n{2,}/)
            .map((para) => para.trim())
            .filter((para) => para.length > 0)
            .map((para) => ({
              children: [{ text: para }],
              type: 'paragraph',
            })),
        ];

  const clonedChildren = rawChildren.map((child) =>
    cloneNodeWithFreshIds(
      child,
      idFactory,
      counter,
      fieldIdRemap,
      0,
      DEFAULT_PLAYBOOK_LIMITS.maxNestingDepth
    )
  );
  const remappedChildren = clonedChildren.map((child) =>
    remapFieldConditions(
      child,
      fieldIdRemap,
      0,
      DEFAULT_PLAYBOOK_LIMITS.maxNestingDepth
    )
  ) as PlaybookElementNode[];

  let finalChildren: PlaybookElementNode[] = remappedChildren;
  if (options?.fieldValues) {
    const slotMap = new Map<string, ExtractedFieldSlot[]>();
    for (const [name, value] of Object.entries(options.fieldValues)) {
      slotMap.set(name, [{ kind: 'unknown', name, value }]);
    }
    const preserved: FieldTransferRecord[] = [];
    const dropped: FieldTransferRecord[] = [];
    finalChildren = remappedChildren.map(
      (child) =>
        hydrateNamedFieldValues(
          child,
          slotMap,
          preserved,
          dropped,
          0,
          DEFAULT_PLAYBOOK_LIMITS.maxNestingDepth
        ) as PlaybookElementNode
    );
  }

  return {
    children:
      finalChildren.length > 0
        ? finalChildren
        : [{ children: [{ text: '' }], type: 'paragraph' }],
    clauseId: rule.clauseId,
    clauseOccurrenceId: occurrenceId,
    ...(options?.playbookVersion
      ? { clauseVersion: options.playbookVersion }
      : {}),
    ...(options?.locked === true ? { locked: true } : {}),
    type: CLAUSE_ELEMENT_TYPE,
  };
}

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
