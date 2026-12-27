import { type Descendant, isElementNode, isTextNode } from '../../../core';
import type {
  EditorDocumentRecords,
  EditorStateSchemaApi,
} from '../../internal/plateAdapter.internal';
import {
  extractRecordNode,
  forEachReserveRecordNode,
  iterActiveAuthoredMembers,
  walkOverEntries,
} from './verifyReviewMatcher.internal';

export const collectAuthoredAuthors = (
  nodes: readonly Descendant[],
  excludeKinds: ReadonlySet<string>,
  out = new Set<string>()
): Set<string> => {
  for (const node of nodes) {
    const record = node as Record<string, unknown>;

    for (const entry of iterActiveAuthoredMembers(record.authored, {
      excludeKinds,
    })) {
      if (typeof entry.author === 'string') {
        out.add(entry.author);
      }
      walkOverEntries(entry.over, (rec) => {
        if (typeof rec.author === 'string') out.add(rec.author);
        if (rec.member && typeof rec.member === 'object') {
          const member = rec.member as Record<string, unknown>;

          if (
            typeof member.author === 'string' &&
            (typeof member.kind !== 'string' || !excludeKinds.has(member.kind))
          ) {
            out.add(member.author);
          }
        }
      });
    }
    if (isElementNode(node)) {
      collectAuthoredAuthors(node.children, excludeKinds, out);
    }
  }

  return out;
};

type DualMarkedContent = {
  blocks: number;
  currentSegment: string;
  segments: string[];
  text: string;
};

export type AuthorEditSegments = {
  del: Map<string, string[]>;
  dual: Map<string, string[]>;
  dualContent: DualMarkedContent;
  formatText: Map<string, string[]>;
  ins: Map<string, string[]>;
  touchedText: Map<string, string[]>;
  voids: Map<string, number>;
};

const FORMAT_MARK_KINDS = new Set(['as', 'format', 'unwrap', 'wrap']);

const pushText = (map: Map<string, string[]>, key: string, text: string) => {
  const list = map.get(key);

  if (list) list.push(text);
  else map.set(key, [text]);
};

export const collectAuthorEditSegments = (
  nodes: readonly Descendant[],
  editorSchema: EditorStateSchemaApi,
  mapAuthor: (userId: string) => string = (userId) => userId,
  ancestorInsAuthors: ReadonlySet<string> = new Set(),
  ancestorDelAuthors: ReadonlySet<string> = new Set(),
  ancestorFormatAuthors: ReadonlySet<string> = new Set(),
  ancestorHasIns = false,
  ancestorHasDel = false,
  out: AuthorEditSegments = {
    del: new Map(),
    dual: new Map(),
    dualContent: { blocks: 0, currentSegment: '', segments: [], text: '' },
    formatText: new Map(),
    ins: new Map(),
    touchedText: new Map(),
    voids: new Map(),
  }
): AuthorEditSegments => {
  const bumpVoid = (key: string) => {
    out.voids.set(key, (out.voids.get(key) ?? 0) + 1);
  };
  const flushDualSegment = () => {
    if (out.dualContent.currentSegment.length > 0) {
      out.dualContent.segments.push(out.dualContent.currentSegment);
      out.dualContent.currentSegment = '';
    }
  };

  for (const node of nodes) {
    const record = node as Record<string, unknown>;
    const ownIns = new Set<string>();
    const ownDel = new Set<string>();
    const ownFormat = new Set<string>();
    let hasIns = ancestorHasIns;
    let hasDel = ancestorHasDel;

    for (const entry of iterActiveAuthoredMembers(record.authored, {
      skipMovedInserts: true,
    })) {
      if (entry.kind === 'insert') hasIns = true;
      else if (entry.kind === 'delete') hasDel = true;

      if (typeof entry.author !== 'string') continue;
      const resolved = mapAuthor(entry.author);

      if (entry.kind === 'insert') ownIns.add(resolved);
      else if (entry.kind === 'delete') ownDel.add(resolved);
      else if (
        typeof entry.kind === 'string' &&
        FORMAT_MARK_KINDS.has(entry.kind)
      ) {
        ownFormat.add(resolved);
      }
    }

    const insAuthors = ownIns.size > 0 ? ownIns : ancestorInsAuthors;
    const delAuthors = ownDel.size > 0 ? ownDel : ancestorDelAuthors;
    const formatAuthors =
      ownFormat.size > 0
        ? new Set([...ancestorFormatAuthors, ...ownFormat])
        : ancestorFormatAuthors;

    if (isTextNode(node)) {
      if (node.text.length > 0) {
        if (hasIns && hasDel) {
          out.dualContent.text += node.text;
          out.dualContent.currentSegment += node.text;
        } else {
          flushDualSegment();
        }
        for (const author of insAuthors) {
          pushText(out.touchedText, author, node.text);
        }
        for (const author of delAuthors) {
          pushText(out.touchedText, author, node.text);
        }
        for (const author of formatAuthors) {
          pushText(out.formatText, author, node.text);
          pushText(out.touchedText, author, node.text);
        }
        if (insAuthors.size > 0 && delAuthors.size === 0) {
          for (const author of insAuthors) pushText(out.ins, author, node.text);
        } else if (delAuthors.size > 0 && insAuthors.size === 0) {
          for (const author of delAuthors) pushText(out.del, author, node.text);
        } else if (insAuthors.size > 0 && delAuthors.size > 0) {
          for (const insAuthor of insAuthors) {
            for (const delAuthor of delAuthors) {
              pushText(out.dual, `${insAuthor}\0${delAuthor}`, node.text);
            }
          }
        }
      }
    } else {
      const isInline = editorSchema.isInline(node);

      if (!isInline) flushDualSegment();
      const isVoidOrObj =
        editorSchema.isVoid(node) || editorSchema.isObject(node);
      const isEmptyDualBlock =
        !isVoidOrObj &&
        hasIns &&
        hasDel &&
        node.children.every((c) => isTextNode(c) && c.text.length === 0);

      if ((isVoidOrObj && hasIns && hasDel) || isEmptyDualBlock) {
        out.dualContent.blocks += 1;
      }
      if (isVoidOrObj) {
        for (const author of insAuthors) {
          bumpVoid(`${author}\0insert\0${node.type}`);
          if (delAuthors.has(author)) {
            bumpVoid(`${author}\0format\0${node.type}`);
          }
        }
        for (const author of delAuthors) {
          bumpVoid(`${author}\0delete\0${node.type}`);
        }
        for (const author of ownFormat) {
          bumpVoid(`${author}\0format\0${node.type}`);
        }
      }
      if (!editorSchema.isVoid(node)) {
        collectAuthorEditSegments(
          node.children,
          editorSchema,
          mapAuthor,
          insAuthors,
          delAuthors,
          isVoidOrObj ? ancestorFormatAuthors : formatAuthors,
          hasIns,
          hasDel,
          out
        );
      }
      if (!isInline) flushDualSegment();
    }
  }
  flushDualSegment();

  return out;
};

export const segmentsOrderedInText = (
  segments: readonly string[],
  haystack: string
): boolean => {
  let offset = 0;

  for (const segment of segments) {
    const found = haystack.indexOf(segment, offset);

    if (found === -1) return false;
    offset = found + segment.length;
  }

  return true;
};

export const dualSegmentsBacked = (
  reviewSegments: readonly string[],
  nativeSegments: readonly string[]
): boolean => {
  let segIndex = 0;
  let charOffset = 0;

  for (const segment of reviewSegments) {
    let matched = false;

    while (segIndex < nativeSegments.length) {
      const found = nativeSegments[segIndex].indexOf(segment, charOffset);

      if (found !== -1) {
        charOffset = found + segment.length;
        matched = true;
        break;
      }
      segIndex += 1;
      charOffset = 0;
    }
    if (!matched) return false;
  }

  return true;
};

export const reserveNodeHasUnbackedContent = (
  node: Descendant,
  editorSchema: EditorStateSchemaApi
): boolean => {
  if (isTextNode(node)) return node.text.length > 0;
  if (editorSchema.isVoid(node) || editorSchema.isObject(node)) return true;

  return node.children.some((child) =>
    reserveNodeHasUnbackedContent(child, editorSchema)
  );
};

export const collectReserveNodes = (
  nodes: readonly Descendant[],
  records?: EditorDocumentRecords,
  out: Descendant[] = []
): Descendant[] => {
  for (const node of nodes) {
    const record = node as Record<string, unknown>;

    if (Array.isArray(record.authored)) {
      for (const member of record.authored) {
        if (
          member &&
          typeof member === 'object' &&
          (member as Record<string, unknown>).kind === 'reserve'
        ) {
          const reserveNode = extractRecordNode(member);

          if (reserveNode) out.push(reserveNode);
        }
      }
    }
    if (isElementNode(node)) {
      collectReserveNodes(node.children, undefined, out);
    }
  }
  if (records) {
    forEachReserveRecordNode(records, (node) => {
      out.push(node);
    });
  }

  return out;
};
