import { cloneJson, jsonEqual } from '../core/change/json';
import { defineIndex } from '../core/index-definition';
import { ElementApi } from '../interfaces/element';
import type { EditorIndex, IndexReadContext } from '../interfaces/index-engine';
import type { EditorJsonValue } from '../interfaces/json';
import type { Descendant } from '../interfaces/node';
import { TextApi } from '../interfaces/text';
import type {
  DocId,
  DocProjectionSpec,
  DocSummary,
  DocSummaryInput,
  WorkspaceLinkKind,
  WorkspaceLinkRef,
} from './types';
import { parseDocUrl } from './url';

const normalizeStringList = (values?: readonly string[]): readonly string[] => {
  if (!values || values.length === 0) return Object.freeze([]);
  const seen = new Set<string>();
  const out: string[] = [];

  for (const raw of values) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();

    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  out.sort();

  return Object.freeze(out);
};

const normalizeLinks = (
  links?: readonly WorkspaceLinkRef[]
): readonly WorkspaceLinkRef[] => {
  if (!links || links.length === 0) return Object.freeze([]);
  const out: WorkspaceLinkRef[] = [];

  for (const link of links) {
    if (link.resolved) {
      out.push(
        Object.freeze({
          kind: link.kind,
          resolved: true as const,
          targetId: link.targetId,
          ...(link.blockId !== undefined ? { blockId: link.blockId } : {}),
          ...(link.label !== undefined ? { label: link.label } : {}),
          ...(link.root !== undefined ? { root: link.root } : {}),
          ...(link.sourceBlockId !== undefined
            ? { sourceBlockId: link.sourceBlockId }
            : {}),
        })
      );
    } else {
      const target = link.unresolvedTarget.trim();

      if (target.length === 0) continue;
      out.push(
        Object.freeze({
          kind: link.kind,
          resolved: false as const,
          unresolvedTarget: target,
          ...(link.blockId !== undefined ? { blockId: link.blockId } : {}),
          ...(link.label !== undefined ? { label: link.label } : {}),
          ...(link.root !== undefined ? { root: link.root } : {}),
          ...(link.sourceBlockId !== undefined
            ? { sourceBlockId: link.sourceBlockId }
            : {}),
        })
      );
    }
  }

  return Object.freeze(out);
};

const sanitizeJsonValue = (value: EditorJsonValue): EditorJsonValue => {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;

    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeJsonValue(item as EditorJsonValue));
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, EditorJsonValue> = {};

    for (const key of Object.keys(value).sort()) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        continue;
      }
      const item = (value as Readonly<Record<string, EditorJsonValue>>)[key];

      if (item !== undefined) {
        out[key] = sanitizeJsonValue(item);
      }
    }

    return out;
  }

  return value;
};

const normalizeProperties = (
  properties?: Readonly<Record<string, EditorJsonValue>>
): Readonly<Record<string, EditorJsonValue>> => {
  if (!properties) return Object.freeze({});
  const out: Record<string, EditorJsonValue> = {};

  for (const key of Object.keys(properties).sort()) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      continue;
    }
    const val = properties[key];

    if (val !== undefined) {
      out[key] = cloneJson(sanitizeJsonValue(val));
    }
  }

  return Object.freeze(out);
};

/** Normalizes a `DocSummaryInput` into an immutable canonical `DocSummary`. */
export const normalizeDocSummary = (
  id: DocId,
  input: DocSummaryInput,
  summaryRevision: number
): DocSummary =>
  Object.freeze({
    aliases: normalizeStringList(input.aliases),
    ...(typeof input.collection === 'string' &&
    input.collection.trim().length > 0
      ? { collection: input.collection.trim() }
      : {}),
    id,
    links: normalizeLinks(input.links),
    properties: normalizeProperties(input.properties),
    summaryRevision,
    tags: normalizeStringList(input.tags),
    title: typeof input.title === 'string' ? input.title : '',
  });

/** Compares two normalized `DocSummary` values ignoring `summaryRevision`. */
export const summaryContentEqual = (a: DocSummary, b: DocSummary): boolean =>
  a.id === b.id &&
  a.title === b.title &&
  a.collection === b.collection &&
  jsonEqual(a.aliases, b.aliases) &&
  jsonEqual(a.tags, b.tags) &&
  jsonEqual(a.properties, b.properties) &&
  jsonEqual(a.links, b.links);

const pushDocUrlLink = (
  links: WorkspaceLinkRef[],
  rawUrl: string,
  kind: WorkspaceLinkKind,
  label: string | undefined,
  sourceBlockId: string | undefined
) => {
  const parsed = parseDocUrl(rawUrl);

  if (!parsed) return;
  links.push({
    kind,
    resolved: true,
    targetId: parsed.id,
    ...(parsed.blockId !== undefined ? { blockId: parsed.blockId } : {}),
    ...(label !== undefined && label.length > 0 ? { label } : {}),
    ...(parsed.root !== undefined ? { root: parsed.root } : {}),
    ...(sourceBlockId !== undefined ? { sourceBlockId } : {}),
  });
};

const extractLinksFromDescendants = (
  children: readonly Descendant[],
  links: WorkspaceLinkRef[],
  currentBlockId?: string
): void => {
  for (const node of children) {
    if (TextApi.isText(node)) {
      const record = node as Readonly<Record<string, unknown>>;

      if (typeof record.url === 'string') {
        pushDocUrlLink(
          links,
          record.url,
          'link',
          node.text.trim() || undefined,
          currentBlockId
        );
      }
      continue;
    }

    if (!ElementApi.isElement(node)) continue;

    const record = node as Readonly<Record<string, unknown>>;
    const blockId = typeof record.id === 'string' ? record.id : currentBlockId;
    const hasChildRoots =
      typeof record.childRoots === 'object' &&
      record.childRoots !== null &&
      !Array.isArray(record.childRoots) &&
      Object.keys(record.childRoots).length > 0;
    const kind: WorkspaceLinkKind =
      record.type === 'embed' ||
      record.type === 'synced_block' ||
      (hasChildRoots && typeof record.docUrl === 'string')
        ? 'embed'
        : 'link';

    if (typeof record.url === 'string') {
      pushDocUrlLink(
        links,
        record.url,
        kind,
        typeof record.label === 'string' ? record.label : undefined,
        blockId
      );
    }
    if (typeof record.docUrl === 'string') {
      pushDocUrlLink(
        links,
        record.docUrl,
        kind,
        typeof record.label === 'string' ? record.label : undefined,
        blockId
      );
    }
    if (typeof record.unresolvedTarget === 'string') {
      const trimmed = record.unresolvedTarget.trim();

      if (trimmed.length > 0) {
        links.push({
          kind,
          resolved: false,
          unresolvedTarget: trimmed,
          ...(blockId !== undefined ? { sourceBlockId: blockId } : {}),
        });
      }
    }

    extractLinksFromDescendants(node.children, links, blockId);
  }
};

/**
 * Neutral default `DocProjectionSpec` for headless documents.
 * Extracts `doc://...` links and embeds from elements and text marks.
 */
export const defaultDocProjection: DocProjectionSpec = Object.freeze({
  compute: (ctx: IndexReadContext, _docId: DocId): DocSummaryInput => {
    const links: WorkspaceLinkRef[] = [];
    const doc = ctx.value();

    extractLinksFromDescendants(doc.children, links);
    if (doc.roots) {
      for (const rootChildren of Object.values(doc.roots)) {
        if (Array.isArray(rootChildren)) {
          extractLinksFromDescendants(rootChildren, links);
        }
      }
    }

    return {
      links,
    };
  },
  equals: (a, b) => jsonEqual(a, b),
});

/**
 * Wraps a `DocProjectionSpec` inside a `#2 defineIndex` handle with Salsa
 * early-cutoff equality so ordinary prose typing that leaves summary metadata
 * unchanged produces zero downstream workspace graph recomputations.
 */
export const createDocSummaryIndex = (
  docId: DocId,
  projection: DocProjectionSpec
): EditorIndex<DocSummaryInput> =>
  defineIndex(`workspace-summary:${docId}`, {
    compute: (ctx) => projection.compute(ctx, docId),
    equals: projection.equals ?? ((a, b) => jsonEqual(a, b)),
  });
