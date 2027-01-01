import {
  type DocumentJSON,
  isElementNode,
  isTextNode,
  type Json,
  type NodeJSON,
} from '../core';
import { isRecord } from '../internal/engine-kit';
import { readStoredFrontmatter } from './frontmatter-fields.internal';
import {
  type DocId,
  type DocSummary,
  parseDocId,
  parseDocUrl,
  type WorkspaceLinkKind,
  type WorkspaceLinkRef,
} from './types';
import { cloneValue, getPlainText } from './value-utils.internal';

const nonEmptyStr = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined;

const trimmedStr = (value: unknown): string | undefined =>
  typeof value === 'string' ? nonEmptyStr(value.trim()) : undefined;

const trimmedList = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [value]).flatMap(
    (item) => trimmedStr(item) ?? []
  );

interface LinkPlace {
  readonly blockId?: string;
  readonly label?: string;
  readonly root?: string;
}
interface LinkTarget extends LinkPlace {
  readonly id: DocId;
}

const parseUrl = (url: unknown): LinkTarget | null =>
  typeof url === 'string' ? parseDocUrl(url) : null;

/** Reads a document address, or a `/doc-id` with its query and hash. */
function parseRef(ref: string): LinkTarget | null {
  const target = parseDocUrl(ref);
  if (target || !ref.startsWith('/')) return target;
  const name = ref.slice(1).split(/[?#]/, 1)[0].trim();
  const id = name && !name.includes('/') ? parseDocId(name) : null;
  return id && { id };
}

/** Collects what the summary needs, in the order of the document. */
class DocScan {
  readonly links: WorkspaceLinkRef[] = [];
  readonly tags = new Set<string>();
  title?: string;
  readonly #docId?: DocId;

  constructor(docId?: DocId) {
    this.#docId = docId;
  }

  read(nodes: readonly NodeJSON[], parentBlockId?: string): void {
    for (const node of nodes) {
      if (isTextNode(node)) {
        const target = parseUrl((node as { url?: unknown }).url);
        const label = trimmedStr(node.text);
        if (target) this.#link('link', { ...target, label }, parentBlockId);
      } else if (isElementNode(node)) {
        const fields: Readonly<Record<string, unknown>> = node;
        const blockId = typeof fields.id === 'string' ? fields.id : undefined;
        const source = blockId ?? parentBlockId;
        const isTitle =
          fields.type === 'h1' ||
          (fields.type === 'heading' && fields.level === 1);
        if (isTitle) this.title ??= trimmedStr(getPlainText([node]));
        this.#readElement(fields, source);
        this.read(node.children, source);
      }
    }
  }

  #readElement(
    fields: Readonly<Record<string, unknown>>,
    source?: string
  ): void {
    const { ref, type } = fields;
    const tag = type === 'tag' && trimmedStr(fields.value);
    if (tag) this.tags.add(tag);
    if (type === 'mention' && typeof ref === 'string') {
      const target = parseRef(ref);
      const label = trimmedStr(fields.value);
      if (target) this.#link('link', { ...target, label }, source);
    }
    if (type === 'reference' && typeof ref === 'string') {
      this.#readReference(fields, ref, source);
    }

    const target = parseUrl(
      typeof fields.docUrl === 'string' ? fields.docUrl : fields.url
    );
    if (!target) return;
    const isSynced =
      type === 'synced_block' ||
      (typeof fields.docUrl === 'string' &&
        isRecord(fields.childRoots) &&
        Object.keys(fields.childRoots).length > 0);
    // A synced block whose source is this document does not link anywhere else.
    if (isSynced && target.id === this.#docId) return;
    const kind = type === 'embed' || isSynced ? 'embed' : 'link';
    this.#link(kind, target, source);
  }

  #readReference(
    fields: Readonly<Record<string, unknown>>,
    ref: string,
    source?: string
  ): void {
    const kind = fields.embed ? 'embed' : 'link';
    const blockId = nonEmptyStr(fields.blockId);
    const root = nonEmptyStr(fields.root);
    const target = parseRef(ref);
    const unresolvedTarget = trimmedStr(ref);
    if (target) {
      const place = {
        blockId: blockId ?? target.blockId,
        root: root ?? target.root,
      };
      this.#link(kind, { id: target.id, ...place }, source);
    } else if (unresolvedTarget) {
      const label = nonEmptyStr(fields.alias);
      const place = linkPlace({ blockId, label, root }, source);
      this.links.push({ kind, resolved: false, unresolvedTarget, ...place });
    }
  }

  #link(
    kind: WorkspaceLinkKind,
    { id, ...place }: LinkTarget,
    source?: string
  ): void {
    const rest = linkPlace(place, source);
    this.links.push({ kind, resolved: true, targetId: id, ...rest });
  }
}

/** Leaves out the fields that have no value. */
const linkPlace = (
  { blockId, label, root }: LinkPlace,
  sourceBlockId?: string
) => ({
  ...(blockId !== undefined && { blockId }),
  ...(label !== undefined && { label }),
  ...(root !== undefined && { root }),
  ...(sourceBlockId !== undefined && { sourceBlockId }),
});

function readFrontmatter(document: DocumentJSON) {
  const stored = readStoredFrontmatter(document.meta);
  const fields: Readonly<Record<string, Json>> =
    stored.status === 'valid' ? stored.fields : {};
  const aliases: string[] = [];
  const tags: string[] = [];
  let title: string | undefined;
  for (const [key, value] of Object.entries(fields)) {
    const name = key.toLowerCase();
    if (name === 'title') title = trimmedStr(value) ?? title;
    if (name === 'alias' || name === 'aliases') {
      aliases.push(...trimmedList(value));
    }
    if (name === 'tag' || name === 'tags') tags.push(...trimmedList(value));
  }
  return { aliases, fields, tags, title };
}

/** Read context passed to `DocProjectionSpec.compute`. */
export interface DocProjectionReadContext {
  readonly value: () => DocumentJSON;
  readonly [key: string]: unknown;
}

interface DocProjectionMethods {
  readonly compute: (
    ctx: DocProjectionReadContext,
    docId: DocId
  ) => Partial<DocSummary>;
  readonly equals: (a: Partial<DocSummary>, b: Partial<DocSummary>) => boolean;
  readonly project: (doc: DocumentJSON, docId: DocId) => Partial<DocSummary>;
}

/** Document summary projector contract used by `Workspace` and `WorkspaceSyncServer`. */
export type DocProjectionSpec =
  | (Partial<DocProjectionMethods> & Pick<DocProjectionMethods, 'compute'>)
  | (Partial<DocProjectionMethods> & Pick<DocProjectionMethods, 'project'>);

/** Evaluates a `DocProjectionSpec` against a document value to produce summary fields. */
export function runDocProjection(
  spec: DocProjectionSpec,
  doc: DocumentJSON,
  docId: DocId
): Partial<DocSummary> {
  if (spec.project) return spec.project(doc, docId);
  return spec.compute?.({ value: () => doc }, docId) ?? {};
}

/** Extracts a normalized workspace summary input from a Plate document value. */
export function extractPlateDocProjection(
  document: DocumentJSON,
  docId?: DocId
): Partial<DocSummary> {
  const { children, roots = {} } = document;
  const meta: Readonly<Record<string, unknown>> = isRecord(document.meta)
    ? document.meta
    : {};
  const scan = new DocScan(docId);
  for (const nodes of [children, ...Object.values(roots)]) {
    if (Array.isArray(nodes)) scan.read(nodes);
  }

  const frontmatter = readFrontmatter(document);
  const metaTags = Array.isArray(meta.tags) ? trimmedList(meta.tags) : [];
  const tags = new Set([...scan.tags, ...frontmatter.tags, ...metaTags]);
  const metaAliases = Array.isArray(meta.aliases) ? meta.aliases : [];
  const aliases = [
    ...frontmatter.aliases,
    ...metaAliases.filter((alias) => typeof alias === 'string'),
  ];
  const properties = { ...cloneValue(meta), ...frontmatter.fields };
  const metaTitle = typeof meta.title === 'string' ? meta.title : undefined;
  const title = frontmatter.title ?? metaTitle ?? scan.title;
  const bodyText = Array.isArray(children) ? getPlainText(children) : '';

  return {
    ...(aliases.length > 0 && { aliases }),
    ...(bodyText && { bodyText }),
    ...(docId !== undefined && { docId, id: docId }),
    links: scan.links,
    ...(Object.keys(properties).length > 0 && { properties }),
    ...(tags.size > 0 && { tags: [...tags] }),
    ...(title !== undefined && { title }),
  };
}

/** Creates the standard headless Plate document summary projector (title, bodyText, links, frontmatter, properties). */
export const createPlateDocProjection = (): DocProjectionSpec =>
  Object.freeze({
    compute: (ctx: DocProjectionReadContext, docId: DocId) =>
      extractPlateDocProjection(ctx.value(), docId),
    project: extractPlateDocProjection,
  });
