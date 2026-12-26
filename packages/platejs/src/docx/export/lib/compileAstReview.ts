import type { Descendant } from '../../../core';
import { docxLossyContent } from '../../internal/diagnostics';
import type { EditorDocumentRecords } from '../../internal/plateAdapter.internal';
import type { DocxDiagnostic } from '../../internal/types';
import type { MainBlockRenderRecord } from './compileAstTypes';
import type {
  PreparedDocxReviewBinding,
  ReviewProjection,
} from './reviewProjection';

export { anchorCommentsOnAst } from './compileAstCommentAnchor';

const stripDroppedKeysFromRecord = (
  record: Record<string, unknown>,
  droppedKeys: ReadonlySet<string>
): Record<string, unknown> => {
  const next: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(record)) {
    if (!droppedKeys.has(key)) next[key] = value;
  }

  return next;
};

const stripDroppedAuthoredMembers = (
  authored: readonly unknown[],
  droppedKeys: ReadonlySet<string>
): unknown[] => {
  const next: unknown[] = [];

  for (const member of authored) {
    if (!member || typeof member !== 'object' || Array.isArray(member)) {
      next.push(member);
      continue;
    }
    const record = member as Record<string, unknown>;

    if (
      record.kind === 'format' &&
      typeof record.key === 'string' &&
      droppedKeys.has(record.key)
    ) {
      continue;
    }
    if (
      record.kind === 'as' &&
      record.values &&
      typeof record.values === 'object' &&
      !Array.isArray(record.values)
    ) {
      const values = stripDroppedKeysFromRecord(
        record.values as Record<string, unknown>,
        droppedKeys
      );

      if (Object.keys(values).length > 0) {
        next.push({ ...record, values });
      }
      continue;
    }
    if (record.kind === 'split') {
      let updated: Record<string, unknown> = record;

      if (
        record.kept &&
        typeof record.kept === 'object' &&
        !Array.isArray(record.kept)
      ) {
        const kept = stripDroppedKeysFromRecord(
          record.kept as Record<string, unknown>,
          droppedKeys
        );

        if (Object.keys(kept).length > 0) {
          updated = { ...updated, kept };
        } else {
          const { kept: _kept, ...rest } = updated;

          updated = rest;
        }
      }
      if (
        record.gave &&
        typeof record.gave === 'object' &&
        !Array.isArray(record.gave)
      ) {
        const gave = stripDroppedKeysFromRecord(
          record.gave as Record<string, unknown>,
          droppedKeys
        );

        if (Object.keys(gave).length > 0) {
          updated = { ...updated, gave };
        } else {
          const { gave: _gave, ...rest } = updated;

          updated = rest;
        }
      }
      next.push(updated);
      continue;
    }
    if (
      record.kind === 'reserve' &&
      record.node &&
      typeof record.node === 'object' &&
      !Array.isArray(record.node)
    ) {
      next.push({
        ...record,
        node: stripDroppedReviewNode(record.node as Descendant, droppedKeys),
      });
      continue;
    }
    next.push(member);
  }

  return next;
};

const stripDroppedReviewNode = <T extends Descendant>(
  node: T,
  droppedKeys: ReadonlySet<string>
): T => {
  if (droppedKeys.size === 0) return node;
  const record: Record<string, unknown> = { ...node };
  const next: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(record)) {
    if (droppedKeys.has(key)) continue;
    if (key === 'authored' && Array.isArray(value)) {
      const filtered = stripDroppedAuthoredMembers(value, droppedKeys);

      if (filtered.length > 0) next.authored = filtered;
      continue;
    }
    if (key === 'children' && Array.isArray(value)) {
      next.children = value.map((child) =>
        stripDroppedReviewNode(child as Descendant, droppedKeys)
      );
      continue;
    }
    next[key] = value;
  }

  return next as T;
};

const canonicalReserveJsonKey = (value: unknown): string => {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalReserveJsonKey(item)).join(',')}]`;
  }
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;

    return `{${Object.keys(record)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalReserveJsonKey(record[key])}`
      )
      .join(',')}}`;
  }

  return `${typeof value}:${JSON.stringify(value)}`;
};

// Matches core `hashSchemaIdentityString` (FNV-1a 64-bit) so stripped
// `built: true` authored-reserves keep valid content-hashed record IDs.
const hashReserveNodeKey = (value: string): string => {
  let high = 0xcb_f2_9c_e4;
  let low = 0x84_22_23_25;

  for (let index = 0; index < value.length; index++) {
    low = (low ^ value.charCodeAt(index)) >>> 0;

    const lowProduct = low * 0x01_b3;
    const carry = Math.floor(lowProduct / 0x1_00_00_00_00);

    high = (Math.imul(high, 0x01_b3) + Math.imul(low, 0x01_00) + carry) >>> 0;
    low = lowProduct >>> 0;
  }

  return `${high.toString(16).padStart(8, '0')}${low.toString(16).padStart(8, '0')}`;
};

const recomputeBuiltReserveId = (id: string, node: Descendant): string => {
  try {
    const parsed: unknown = JSON.parse(id);

    if (
      Array.isArray(parsed) &&
      parsed.length === 5 &&
      typeof parsed[4] === 'string' &&
      parsed[4].startsWith('b:')
    ) {
      const next = [...parsed];

      next[4] = `b:${hashReserveNodeKey(canonicalReserveJsonKey(node))}`;

      return JSON.stringify(next);
    }
  } catch {
    return id;
  }

  return id;
};

export const stripDroppedReviewRecords = (
  records: EditorDocumentRecords | undefined,
  droppedKeys: ReadonlySet<string>
): EditorDocumentRecords | undefined => {
  if (!records || droppedKeys.size === 0) return records;
  const reserves = records['authored-reserves'];

  if (!reserves || typeof reserves !== 'object') return records;
  const nextReserves: Record<string, Record<string, unknown>> = {};

  for (const [id, entry] of Object.entries(reserves)) {
    if (
      entry &&
      typeof entry === 'object' &&
      !Array.isArray(entry) &&
      'node' in entry &&
      entry.node &&
      typeof entry.node === 'object' &&
      !Array.isArray(entry.node)
    ) {
      const strippedNode = stripDroppedReviewNode(
        entry.node as Descendant,
        droppedKeys
      );
      const nextId =
        entry.built === true &&
        canonicalReserveJsonKey(strippedNode) !==
          canonicalReserveJsonKey(entry.node)
          ? recomputeBuiltReserveId(id, strippedNode)
          : id;

      nextReserves[nextId] = {
        ...entry,
        node: strippedNode,
      };
    } else {
      nextReserves[id] = entry;
    }
  }

  return {
    ...records,
    'authored-reserves': nextReserves,
  };
};

export const attachReviewBindings = (
  review: ReviewProjection | undefined,
  mainBlockRecords: ReadonlyMap<number, MainBlockRenderRecord>,
  diagnostics: DocxDiagnostic[],
  droppedKeys: ReadonlySet<string>
): PreparedDocxReviewBinding[] => {
  if (!review) return [];
  const bindings: PreparedDocxReviewBinding[] = [];

  for (const blockIndex of review.bound) {
    const record = mainBlockRecords.get(blockIndex);

    if (!record || !record.firstBlock || !record.lastBlock) {
      diagnostics.push(
        docxLossyContent({
          feature: 'authored-review',
          message: `The review marks of block ${blockIndex} have no rendered host to bind them to.`,
          path: [blockIndex],
        })
      );
      continue;
    }
    if (
      record.count > 1 ||
      record.duplicateTextPath ||
      record.hasForeignRoot ||
      record.hasSiblingMainBlock
    ) {
      continue;
    }
    const name = `_ReviewBlock${bindings.length + 1}`;

    record.firstBlock.reviewBlockStart = [
      ...(record.firstBlock.reviewBlockStart ?? []),
      name,
    ];
    record.lastBlock.reviewBlockEnd = [
      ...(record.lastBlock.reviewBlockEnd ?? []),
      name,
    ];
    bindings.push({
      name,
      nodes: [
        stripDroppedReviewNode(review.stored.children[blockIndex], droppedKeys),
      ],
    });
  }

  return bindings;
};
