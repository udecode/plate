import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  type EditorJsonValue,
  getPlainText,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
} from '../core';
import { parseStrictFrontmatter } from './frontmatter-cloud-safe';
import {
  type DocId,
  type DocSummary,
  parseDocId,
  type WorkspaceLinkKind,
  type WorkspaceLinkRef,
} from './types';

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
  if (!rawTarget || rawTarget.includes('/')) return null;
  return parseDocId(rawTarget);
}

function walkPlateDescendants(
  nodes: readonly Descendant[],
  links: WorkspaceLinkRef[],
  tags: Set<string>,
  state: { title?: string },
  currentBlockId?: string,
  docId?: DocId
): void {
  for (const node of nodes) {
    if (isTextNode(node)) {
      const record = node as Readonly<Record<string, unknown>>;
      if (typeof record.url === 'string') {
        const parsed = parseDocUrlLite(record.url);
        if (parsed) {
          links.push({
            kind: 'link',
            resolved: true,
            targetId: parsed.id,
            ...(parsed.blockId !== undefined
              ? { blockId: parsed.blockId }
              : {}),
            ...(node.text.trim().length > 0 ? { label: node.text.trim() } : {}),
            ...(parsed.root !== undefined ? { root: parsed.root } : {}),
            ...(currentBlockId !== undefined
              ? { sourceBlockId: currentBlockId }
              : {}),
          });
        }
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
      if (headingText.length > 0) {
        state.title = headingText;
      }
    }

    if (record.type === 'tag' && typeof record.value === 'string') {
      const tag = record.value.trim();
      if (tag.length > 0) tags.add(tag);
    }

    if (record.type === 'mention' && typeof record.ref === 'string') {
      const parsedUrl = parseDocUrlLite(record.ref);
      if (parsedUrl) {
        links.push({
          kind: 'link',
          resolved: true,
          targetId: parsedUrl.id,
          ...(parsedUrl.blockId !== undefined
            ? { blockId: parsedUrl.blockId }
            : {}),
          ...(typeof record.value === 'string' && record.value.trim().length > 0
            ? { label: record.value.trim() }
            : {}),
          ...(parsedUrl.root !== undefined ? { root: parsedUrl.root } : {}),
          ...(blockId !== undefined ? { sourceBlockId: blockId } : {}),
        });
      } else {
        const slashId = parseSlashDocId(record.ref);
        if (slashId) {
          links.push({
            kind: 'link',
            resolved: true,
            targetId: slashId,
            ...(typeof record.value === 'string' &&
            record.value.trim().length > 0
              ? { label: record.value.trim() }
              : {}),
            ...(blockId !== undefined ? { sourceBlockId: blockId } : {}),
          });
        }
      }
    }

    if (record.type === 'reference' && typeof record.ref === 'string') {
      const kind: WorkspaceLinkKind = record.embed ? 'embed' : 'link';
      const parsedUrl = parseDocUrlLite(record.ref);
      const refBlockId =
        typeof record.blockId === 'string' && record.blockId.length > 0
          ? record.blockId
          : undefined;
      const refRoot =
        typeof record.root === 'string' && record.root.length > 0
          ? record.root
          : undefined;
      const refAlias =
        typeof record.alias === 'string' && record.alias.length > 0
          ? record.alias
          : undefined;
      if (parsedUrl) {
        links.push({
          kind,
          resolved: true,
          targetId: parsedUrl.id,
          ...(parsedUrl.blockId !== undefined
            ? { blockId: parsedUrl.blockId }
            : {}),
          ...(refBlockId !== undefined ? { blockId: refBlockId } : {}),
          ...(parsedUrl.root !== undefined ? { root: parsedUrl.root } : {}),
          ...(refRoot !== undefined ? { root: refRoot } : {}),
          ...(blockId !== undefined ? { sourceBlockId: blockId } : {}),
        });
      } else {
        const slashId = parseSlashDocId(record.ref);
        if (slashId) {
          links.push({
            kind,
            resolved: true,
            targetId: slashId,
            ...(refBlockId !== undefined ? { blockId: refBlockId } : {}),
            ...(refRoot !== undefined ? { root: refRoot } : {}),
            ...(blockId !== undefined ? { sourceBlockId: blockId } : {}),
          });
        } else {
          const trimmed = record.ref.trim();
          if (trimmed.length > 0) {
            links.push({
              kind,
              resolved: false,
              unresolvedTarget: trimmed,
              ...(refBlockId !== undefined ? { blockId: refBlockId } : {}),
              ...(refAlias !== undefined ? { label: refAlias } : {}),
              ...(refRoot !== undefined ? { root: refRoot } : {}),
              ...(blockId !== undefined ? { sourceBlockId: blockId } : {}),
            });
          }
        }
      }
    }

    const urlField =
      typeof record.docUrl === 'string'
        ? record.docUrl
        : typeof record.url === 'string'
          ? record.url
          : undefined;

    if (urlField !== undefined) {
      const parsed = parseDocUrlLite(urlField);
      if (parsed) {
        const hasChildRoots =
          typeof record.childRoots === 'object' &&
          record.childRoots !== null &&
          !Array.isArray(record.childRoots) &&
          Object.keys(record.childRoots).length > 0;
        const isSyncedPortal =
          record.type === 'synced_block' ||
          (hasChildRoots && typeof record.docUrl === 'string');

        if (isSyncedPortal && docId !== undefined && parsed.id === docId) {
          walkPlateDescendants(
            node.children,
            links,
            tags,
            state,
            blockId,
            docId
          );
          continue;
        }

        const kind: WorkspaceLinkKind =
          record.type === 'embed' || isSyncedPortal ? 'embed' : 'link';

        links.push({
          kind,
          resolved: true,
          targetId: parsed.id,
          ...(parsed.blockId !== undefined ? { blockId: parsed.blockId } : {}),
          ...(parsed.root !== undefined ? { root: parsed.root } : {}),
          ...(blockId !== undefined ? { sourceBlockId: blockId } : {}),
        });
      }
    }

    walkPlateDescendants(node.children, links, tags, state, blockId, docId);
  }
}

function toStringList(value: EditorJsonValue | undefined): string[] {
  if (typeof value === 'string' && value.trim().length > 0) {
    return [value.trim()];
  }
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function extractFrontmatterMeta(document: DocumentValue): Readonly<{
  aliases: readonly string[];
  properties?: Readonly<Record<string, EditorJsonValue>>;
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
  if (parsed.status !== 'valid') {
    return { aliases: [], tags: [] };
  }

  const { fields } = parsed;
  let title: string | undefined;
  const aliases: string[] = [];
  const tags: string[] = [];

  for (const [key, val] of Object.entries(fields)) {
    const lower = key.toLowerCase();
    if (lower === 'title' && typeof val === 'string' && val.trim().length > 0) {
      title = val.trim();
    } else if (lower === 'aliases' || lower === 'alias') {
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
  readonly value: () => DocumentValue;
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
        doc: DocumentValue,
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
        doc: DocumentValue,
        docId: DocId
      ) => Partial<DocSummary>;
    }>;

/** Evaluates a `DocProjectionSpec` against a document value to produce summary fields. */
export function runDocProjection(
  spec: DocProjectionSpec,
  doc: DocumentValue,
  docId: DocId
): Partial<DocSummary> {
  if (spec.project) return spec.project(doc, docId);
  if (spec.compute) return spec.compute({ value: () => doc }, docId);
  return {};
}

/** Extracts a normalized workspace summary input from a Plate document value. */
export function extractPlateDocProjection(
  document: DocumentValue,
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
  if (document.roots) {
    for (const rootChildren of Object.values(document.roots)) {
      if (Array.isArray(rootChildren)) {
        walkPlateDescendants(
          rootChildren,
          links,
          tags,
          state,
          undefined,
          docId
        );
      }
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
      if (!isSafeObjectKey(key) || !Object.hasOwn(meta, key)) continue;
      properties[key] = cloneValue(meta[key]);
    }
  }
  if (fmMeta.properties) {
    Object.assign(properties, fmMeta.properties);
  }
  if (Array.isArray(meta?.tags)) {
    for (const v of meta.tags) {
      if (typeof v === 'string' && v.trim().length > 0) tags.add(v.trim());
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
  const project = (doc: DocumentValue, docId: DocId): Partial<DocSummary> =>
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
