import {
  type DocumentJSON,
  isElementNode,
  isTextNode,
  type Json,
  type NodeJSON,
} from '../core';
import { parseStrictFrontmatter } from './frontmatter-cloud-safe';
import {
  type DocId,
  type DocSummary,
  parseDocId,
  type WorkspaceLinkKind,
  type WorkspaceLinkRef,
} from './types';
import {
  cloneValue,
  getPlainText,
  isSafeObjectKey,
} from './value-utils.internal';

const REF_QUERY_OR_HASH = /[?#]/;
const MARKDOWN_FRONTMATTER_KEY = 'markdown.frontmatter';

function parseDocUrlLite(url: string): {
  readonly blockId?: string;
  readonly id: DocId;
  readonly root?: string;
} | null {
  if (!url.startsWith('doc://')) return null;
  const rest = url.slice('doc://'.length);
  const hashIdx = rest.indexOf('#');
  const mainPart = hashIdx === -1 ? rest : rest.slice(0, hashIdx);
  const fragment = hashIdx === -1 ? '' : rest.slice(hashIdx + 1);
  const slashIdx = mainPart.indexOf('/');
  const rawId = slashIdx === -1 ? mainPart : mainPart.slice(0, slashIdx);
  const rawRoot = slashIdx === -1 ? '' : mainPart.slice(slashIdx + 1);
  const id = parseDocId(rawId);
  if (!id) return null;
  return {
    ...(fragment ? { blockId: fragment } : {}),
    id,
    ...(rawRoot ? { root: rawRoot } : {}),
  };
}

function parseSlashDocId(ref: string): DocId | null {
  if (!ref.startsWith('/')) return null;
  const rawTarget = ref.slice(1).split(REF_QUERY_OR_HASH, 1)[0]?.trim();
  return rawTarget && !rawTarget.includes('/') ? parseDocId(rawTarget) : null;
}

const nonEmptyStr = (v: unknown): string | undefined =>
  typeof v === 'string' && v.length > 0 ? v : undefined;

const trimmedStr = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const optLinkMeta = (meta: {
  blockId?: string;
  label?: string;
  root?: string;
  sourceBlockId?: string;
}) => ({
  ...(meta.blockId !== undefined ? { blockId: meta.blockId } : {}),
  ...(meta.label !== undefined ? { label: meta.label } : {}),
  ...(meta.root !== undefined ? { root: meta.root } : {}),
  ...(meta.sourceBlockId !== undefined
    ? { sourceBlockId: meta.sourceBlockId }
    : {}),
});

function walkPlateDescendants(
  nodes: readonly NodeJSON[],
  links: WorkspaceLinkRef[],
  tags: Set<string>,
  state: { title?: string },
  currentBlockId?: string,
  docId?: DocId
): void {
  for (const node of nodes) {
    if (isTextNode(node)) {
      const record = node as Readonly<Record<string, unknown>>;
      const parsed =
        typeof record.url === 'string' ? parseDocUrlLite(record.url) : null;
      if (parsed) {
        links.push({
          kind: 'link',
          resolved: true,
          targetId: parsed.id,
          ...optLinkMeta({
            blockId: parsed.blockId,
            label: trimmedStr(node.text),
            root: parsed.root,
            sourceBlockId: currentBlockId,
          }),
        });
      }
      continue;
    }

    if (!isElementNode(node)) continue;

    const record = node as Readonly<Record<string, unknown>>;
    const blockId = typeof record.id === 'string' ? record.id : currentBlockId;

    if (
      state.title === undefined &&
      ((record.type === 'heading' && record.level === 1) ||
        record.type === 'h1')
    ) {
      const headingText = getPlainText([node]).trim();
      if (headingText) state.title = headingText;
    }

    if (record.type === 'tag') {
      const tag = trimmedStr(record.value);
      if (tag) tags.add(tag);
    }

    if (record.type === 'mention' && typeof record.ref === 'string') {
      const label = trimmedStr(record.value);
      const parsedUrl = parseDocUrlLite(record.ref);
      const targetId = parsedUrl?.id ?? parseSlashDocId(record.ref);
      if (targetId) {
        links.push({
          kind: 'link',
          resolved: true,
          targetId,
          ...optLinkMeta({
            blockId: parsedUrl?.blockId,
            label,
            root: parsedUrl?.root,
            sourceBlockId: blockId,
          }),
        });
      }
    }

    if (record.type === 'reference' && typeof record.ref === 'string') {
      const kind: WorkspaceLinkKind = record.embed ? 'embed' : 'link';
      const parsedUrl = parseDocUrlLite(record.ref);
      const refBlockId = nonEmptyStr(record.blockId);
      const refRoot = nonEmptyStr(record.root);
      const refAlias = nonEmptyStr(record.alias);
      const targetId = parsedUrl?.id ?? parseSlashDocId(record.ref);
      if (targetId) {
        links.push({
          kind,
          resolved: true,
          targetId,
          ...optLinkMeta({
            blockId: refBlockId ?? parsedUrl?.blockId,
            root: refRoot ?? parsedUrl?.root,
            sourceBlockId: blockId,
          }),
        });
      } else {
        const unresolvedTarget = trimmedStr(record.ref);
        if (unresolvedTarget) {
          links.push({
            kind,
            resolved: false,
            unresolvedTarget,
            ...optLinkMeta({
              blockId: refBlockId,
              label: refAlias,
              root: refRoot,
              sourceBlockId: blockId,
            }),
          });
        }
      }
    }

    const urlField =
      typeof record.docUrl === 'string'
        ? record.docUrl
        : typeof record.url === 'string'
          ? record.url
          : undefined;
    const parsedUrl = urlField !== undefined ? parseDocUrlLite(urlField) : null;
    if (parsedUrl) {
      const hasChildRoots =
        typeof record.childRoots === 'object' &&
        record.childRoots !== null &&
        !Array.isArray(record.childRoots) &&
        Object.keys(record.childRoots).length > 0;
      const isSyncedPortal =
        record.type === 'synced_block' ||
        (hasChildRoots && typeof record.docUrl === 'string');

      if (isSyncedPortal && docId !== undefined && parsedUrl.id === docId) {
        walkPlateDescendants(node.children, links, tags, state, blockId, docId);
        continue;
      }

      links.push({
        kind: record.type === 'embed' || isSyncedPortal ? 'embed' : 'link',
        resolved: true,
        targetId: parsedUrl.id,
        ...optLinkMeta({
          blockId: parsedUrl.blockId,
          root: parsedUrl.root,
          sourceBlockId: blockId,
        }),
      });
    }

    walkPlateDescendants(node.children, links, tags, state, blockId, docId);
  }
}

function toStringList(value: Json | undefined): string[] {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
  }
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const trimmed = trimmedStr(item);
    return trimmed ? [trimmed] : [];
  });
}

function extractFrontmatterMeta(document: DocumentJSON): Readonly<{
  aliases: readonly string[];
  properties?: Readonly<Record<string, Json>>;
  tags: readonly string[];
  title?: string;
}> {
  const stored = document.meta?.[MARKDOWN_FRONTMATTER_KEY];
  if (
    typeof stored !== 'object' ||
    stored === null ||
    !('format' in stored) ||
    !('value' in stored) ||
    (stored.format !== 'yaml' && stored.format !== 'toml') ||
    typeof stored.value !== 'string'
  ) {
    return { aliases: [], tags: [] };
  }

  const fence = stored.format === 'toml' ? '+++' : '---';
  const parsed = parseStrictFrontmatter(
    `${fence}\n${stored.value}\n${fence}\n`
  );
  if (parsed.status !== 'valid') return { aliases: [], tags: [] };

  const { fields } = parsed;
  let title: string | undefined;
  const aliases: string[] = [];
  const tags: string[] = [];
  for (const [key, val] of Object.entries(fields)) {
    const lower = key.toLowerCase();
    if (lower === 'title') title = trimmedStr(val) ?? title;
    else if (lower === 'aliases' || lower === 'alias') {
      aliases.push(...toStringList(val));
    } else if (lower === 'tags' || lower === 'tag') {
      tags.push(...toStringList(val));
    }
  }

  return {
    aliases,
    ...(Object.keys(fields).length > 0 ? { properties: fields } : {}),
    tags,
    ...(title !== undefined ? { title } : {}),
  };
}

/** Read context passed to `DocProjectionSpec.compute`. */
export interface DocProjectionReadContext {
  readonly value: () => DocumentJSON;
  readonly [key: string]: unknown;
}

/** Document summary projector contract used by `Workspace` and `WorkspaceSyncServer`. */
export type DocProjectionSpec =
  | Readonly<{
      readonly compute: (
        ctx: DocProjectionReadContext,
        docId: DocId
      ) => Partial<DocSummary>;
      readonly equals?: (
        a: Partial<DocSummary>,
        b: Partial<DocSummary>
      ) => boolean;
      readonly project?: (
        doc: DocumentJSON,
        docId: DocId
      ) => Partial<DocSummary>;
    }>
  | Readonly<{
      readonly compute?: (
        ctx: DocProjectionReadContext,
        docId: DocId
      ) => Partial<DocSummary>;
      readonly equals?: (
        a: Partial<DocSummary>,
        b: Partial<DocSummary>
      ) => boolean;
      readonly project: (
        doc: DocumentJSON,
        docId: DocId
      ) => Partial<DocSummary>;
    }>;

/** Evaluates a `DocProjectionSpec` against a document value to produce summary fields. */
export function runDocProjection(
  spec: DocProjectionSpec,
  doc: DocumentJSON,
  docId: DocId
): Partial<DocSummary> {
  if (spec.project) return spec.project(doc, docId);
  if (spec.compute) return spec.compute({ value: () => doc }, docId);
  return {};
}

/** Extracts a normalized workspace summary input from a Plate document value. */
export function extractPlateDocProjection(
  document: DocumentJSON,
  docId?: DocId
): Partial<DocSummary> {
  const links: WorkspaceLinkRef[] = [];
  const tags = new Set<string>();
  const state: { title?: string } = {};

  if (Array.isArray(document.children)) {
    walkPlateDescendants(
      document.children,
      links,
      tags,
      state,
      undefined,
      docId
    );
  }
  for (const rootChildren of Object.values(document.roots ?? {})) {
    if (Array.isArray(rootChildren)) {
      walkPlateDescendants(rootChildren, links, tags, state, undefined, docId);
    }
  }

  const fmMeta = extractFrontmatterMeta(document);
  for (const tag of fmMeta.tags) tags.add(tag);

  const bodyText = Array.isArray(document.children)
    ? getPlainText(document.children)
    : '';
  const { meta } = document;
  const properties: Record<string, unknown> = {};
  if (meta && typeof meta === 'object') {
    for (const key of Object.keys(meta)) {
      if (isSafeObjectKey(key) && Object.hasOwn(meta, key)) {
        properties[key] = cloneValue(meta[key]);
      }
    }
  }
  if (fmMeta.properties) Object.assign(properties, fmMeta.properties);
  if (Array.isArray(meta?.tags)) {
    for (const v of meta.tags) {
      const tag = trimmedStr(v);
      if (tag) tags.add(tag);
    }
  }
  const aliases = [
    ...fmMeta.aliases,
    ...(Array.isArray(meta?.aliases)
      ? meta.aliases.filter((v): v is string => typeof v === 'string')
      : []),
  ];
  const resolvedTitle =
    fmMeta.title ??
    (meta && typeof meta.title === 'string' ? meta.title : undefined) ??
    state.title;

  return {
    ...(aliases.length > 0 ? { aliases } : {}),
    ...(bodyText.length > 0 ? { bodyText } : {}),
    ...(docId !== undefined ? { docId, id: docId } : {}),
    links,
    ...(Object.keys(properties).length > 0 ? { properties } : {}),
    ...(tags.size > 0 ? { tags: [...tags] } : {}),
    ...(resolvedTitle !== undefined ? { title: resolvedTitle } : {}),
  };
}

/** Creates the standard headless Plate document summary projector (title, bodyText, links, frontmatter, properties). */
export function createPlateDocProjection(): DocProjectionSpec {
  const project = (doc: DocumentJSON, docId: DocId): Partial<DocSummary> =>
    extractPlateDocProjection(doc, docId);
  return Object.freeze({
    compute: (ctx, docId) => project(ctx.value(), docId),
    project,
  });
}

/** Default Plate document projection spec extracting titles, links, and tags. */
export const defaultDocProjection =
  /*#__PURE__*/
  createPlateDocProjection();
