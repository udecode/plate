import {
  definePlugin,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  pluginNodeType,
  type TextNode,
  type Transaction,
  nodesInsert,
  textInsert,
} from '../../core';
import {
  encodeReferenceComponent,
  decodeReferenceComponent,
} from '../../interchange/reference-uri';

const MAIN_ROOT_KEY = 'main';
const REFERENCE_URL_PREFIX = 'ref:';

const getLeafMarkEntries = (
  leaf: TextNode
): Array<readonly [string, unknown]> =>
  Object.entries(leaf).filter(
    ([key, value]) => key !== 'text' && value !== undefined
  );

const KNOWN_INLINE_TYPES: ReadonlySet<string> = new Set([
  'a',
  'date',
  'footnoteReference',
  'inlineEquation',
  'kbd',
  'link',
  'mention',
  'reference',
]);

const readOptionalValidString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 && !value.includes('\0')
    ? value
    : undefined;

const isValidReferenceString = (value: unknown): value is string =>
  readOptionalValidString(value) !== undefined;

const normalizeReferenceQuote = (value: string): string =>
  value.replace(/\r\n?/g, '\n');

const normalizeWhitespace = (value: string): string =>
  value.replace(/\s+/g, ' ').trim();

/** Markdown syntax format used when serializing document references. */
export type ReferenceMarkdownFormat = 'ref' | 'wikilink';

/** Runtime state holding the active markdown format for document references. */
export type ReferencePluginState = Readonly<{
  markdownFormat: ReferenceMarkdownFormat;
}>;

/** Input payload describing a document or block reference to insert. */
export type ReferenceInsertInput = Readonly<{
  alias?: string;
  blockId?: string;
  embed?: boolean;
  heading?: string;
  label?: string;
  quote?: string;
  ref: string;
  revision?: string;
  root?: string;
}>;

/** Inline void element node linking to an external document or block. */
export interface ReferenceElement extends ElementNode {
  readonly alias?: string;
  readonly blockId?: string;
  readonly embed?: boolean;
  readonly heading?: string;
  readonly label?: string;
  readonly quote?: string;
  readonly ref: string;
  readonly revision?: string;
  readonly root?: string;
  readonly type: 'reference';
}

/** Extracted document reference record paired with its source path and root. */
export type ExtractedDocumentReference = Readonly<{
  alias?: string;
  blockId?: string;
  embed?: boolean;
  heading?: string;
  label?: string;
  path: Path;
  quote?: string;
  ref: string;
  revision?: string;
  root?: string;
  sourceBlockId?: string;
  sourceRoot: string;
}>;

/** Options filtering reference extraction across roots and authored deletions. */
export type ExtractDocumentReferencesOptions = Readonly<{
  includeDeleted?: boolean;
  inlineTypes?: Iterable<string>;
  type?: string;
}>;

/** Target document snapshot or live text evaluated for reference drift. */
export type ReferenceDriftTarget = Readonly<{
  document?: DocumentValue;
  inlineTypes?: Iterable<string>;
  liveText?: string;
  partialVisibility?: boolean;
  revision?: string;
}>;

/** Result indicating whether a pinned reference is current, drifted, or unverifiable. */
export type ReferenceDriftResult =
  | Readonly<{ status: 'unpinned' }>
  | Readonly<{ status: 'unavailable' }>
  | Readonly<{ status: 'unverifiable' }>
  | Readonly<{
      currentRevision?: string;
      liveText?: string;
      status: 'current';
    }>
  | Readonly<{
      currentRevision?: string;
      liveText?: string;
      pinnedQuote?: string;
      pinnedRevision?: string;
      reanchoredBlockId?: string;
      reason: 'quote-changed' | 'revision-changed' | 'target-not-found';
      status: 'drifted';
    }>;

function buildInlineTypeSet(extra?: Iterable<string>): ReadonlySet<string> {
  if (!extra) return KNOWN_INLINE_TYPES;
  const set = new Set(KNOWN_INLINE_TYPES);
  for (const t of extra) set.add(t);
  return set;
}

function hasAuthoredDeleteMark(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const { authored } = node as Record<string, unknown>;
  if (!Array.isArray(authored)) return false;
  return authored.some(
    (entry) =>
      entry &&
      typeof entry === 'object' &&
      (entry as Record<string, unknown>).kind === 'delete'
  );
}

/** Walks a document or node list and extracts all reference elements. */
export function extractDocumentReferences(
  source: DocumentValue | readonly Descendant[],
  options?: ExtractDocumentReferencesOptions
): readonly ExtractedDocumentReference[] {
  const refType = options?.type ?? 'reference';
  const includeDeleted = options?.includeDeleted ?? false;
  const inlineTypes = buildInlineTypeSet(options?.inlineTypes);
  const out: ExtractedDocumentReference[] = [];

  const walk = (
    list: readonly Descendant[],
    sourceRoot: string,
    prefix: Path,
    enclosingBlockId: string | undefined
  ) => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      if (!isElementNode(node)) continue;
      if (!includeDeleted && hasAuthoredDeleteMark(node)) continue;
      const path = [...prefix, i];

      if (node.type === refType) {
        const ref = readOptionalValidString(node.ref);
        if (ref !== undefined) {
          const alias = readOptionalValidString(node.alias);
          const blockId = readOptionalValidString(node.blockId);
          const heading = readOptionalValidString(node.heading);
          const label = readOptionalValidString(node.label);
          const quote = readOptionalValidString(node.quote);
          const revision = readOptionalValidString(node.revision);
          const root = readOptionalValidString(node.root);
          const embed = node.embed === true ? true : undefined;
          out.push({
            ...(alias !== undefined ? { alias } : {}),
            ...(blockId !== undefined ? { blockId } : {}),
            ...(embed ? { embed } : {}),
            ...(heading !== undefined ? { heading } : {}),
            ...(label !== undefined ? { label } : {}),
            path,
            ...(quote !== undefined ? { quote } : {}),
            ref,
            ...(revision !== undefined ? { revision } : {}),
            ...(root !== undefined ? { root } : {}),
            ...(enclosingBlockId !== undefined
              ? { sourceBlockId: enclosingBlockId }
              : {}),
            sourceRoot,
          });
        }
        continue;
      }

      const isInline = inlineTypes.has(node.type);
      const nodeId = !isInline ? readOptionalValidString(node.id) : undefined;
      walk(node.children, sourceRoot, path, nodeId ?? enclosingBlockId);
    }
  };

  if (Array.isArray(source)) {
    walk(source, MAIN_ROOT_KEY, [], undefined);
  } else {
    const doc = source as DocumentValue;
    walk(doc.children, MAIN_ROOT_KEY, [], undefined);
    if (doc.roots) {
      for (const [rootKey, rootNodes] of Object.entries(doc.roots)) {
        if (Array.isArray(rootNodes)) {
          walk(rootNodes, rootKey, [], undefined);
        }
      }
    }
  }

  return out;
}

function findElementByIdAcrossRoots(
  document: DocumentValue,
  blockId: string
): ElementNode | null {
  const search = (nodes: readonly Descendant[]): ElementNode | null => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (hasAuthoredDeleteMark(node)) continue;
      if (node.id === blockId) return node;
      const nested = search(node.children);
      if (nested) return nested;
    }
    return null;
  };
  const inMain = search(document.children);
  if (inMain) return inMain;
  if (document.roots) {
    for (const rootNodes of Object.values(document.roots)) {
      if (!Array.isArray(rootNodes)) continue;
      const inRoot = search(rootNodes);
      if (inRoot) return inRoot;
    }
  }
  return null;
}

function extractReferencePlainText(
  nodes: readonly Descendant[],
  inlineTypes: ReadonlySet<string>,
  seen: WeakSet<object> = new WeakSet<object>()
): string {
  const hasInlineSibling = nodes.some(isTextNode);
  let out = '';
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (hasAuthoredDeleteMark(n)) continue;
    if (isTextNode(n)) {
      out += n.text;
    } else if (isElementNode(n)) {
      if (seen.has(n)) continue;
      seen.add(n);
      const isInlineEl = hasInlineSibling || inlineTypes.has(n.type);
      if (!isInlineEl && i > 0 && out.length > 0 && !out.endsWith('\n')) {
        out += '\n';
      }
      if (n.type === 'reference') {
        out +=
          readOptionalValidString(n.alias) ??
          readOptionalValidString(n.label) ??
          readOptionalValidString(n.ref) ??
          '';
      } else {
        out += extractReferencePlainText(n.children, inlineTypes, seen);
      }
      seen.delete(n);
    }
  }
  return out;
}

function findUniqueQuoteBlockId(
  document: DocumentValue,
  normalizedQuote: string,
  inlineTypes: ReadonlySet<string>
): string | undefined {
  if (normalizedQuote.length === 0) return undefined;
  const matchedBlockIds = new Set<string>();
  const scan = (nodes: readonly Descendant[]): boolean => {
    let anyChildMatched = false;
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (hasAuthoredDeleteMark(node)) continue;
      if (inlineTypes.has(node.type)) continue;
      const childMatched = scan(node.children);
      if (childMatched) {
        anyChildMatched = true;
        continue;
      }
      const id = readOptionalValidString(node.id);
      if (id === undefined) continue;
      const text = normalizeWhitespace(
        extractReferencePlainText([node], inlineTypes)
      );
      if (text.includes(normalizedQuote)) {
        matchedBlockIds.add(id);
        anyChildMatched = true;
      }
    }
    return anyChildMatched;
  };
  scan(document.children);
  if (document.roots) {
    for (const rootNodes of Object.values(document.roots)) {
      if (Array.isArray(rootNodes)) scan(rootNodes);
    }
  }
  return matchedBlockIds.size === 1
    ? matchedBlockIds.values().next().value
    : undefined;
}

/** Compares a pinned reference's revision and quote against its target document. */
export function evaluateReferenceDrift(
  reference: Pick<
    ReferenceInsertInput,
    'blockId' | 'quote' | 'ref' | 'revision' | 'root'
  >,
  target: ReferenceDriftTarget | null
): ReferenceDriftResult {
  const pinnedRevision = readOptionalValidString(reference.revision);
  const pinnedQuote =
    reference.quote === undefined
      ? undefined
      : readOptionalValidString(normalizeReferenceQuote(reference.quote));

  if (pinnedRevision === undefined && pinnedQuote === undefined) {
    return { status: 'unpinned' };
  }
  if (target === null) {
    return { status: 'unavailable' };
  }
  if (target.partialVisibility === true) {
    return { status: 'unverifiable' };
  }

  const inlineTypes = buildInlineTypeSet(target.inlineTypes);
  const currentRevision = readOptionalValidString(target.revision);
  let liveText: string | undefined = target.liveText;

  if (liveText === undefined && target.document !== undefined) {
    const blockId = readOptionalValidString(reference.blockId);
    const root = readOptionalValidString(reference.root);
    if (blockId !== undefined) {
      const found = findElementByIdAcrossRoots(target.document, blockId);
      if (!found) {
        const reanchoredBlockId =
          pinnedQuote === undefined
            ? undefined
            : findUniqueQuoteBlockId(
                target.document,
                normalizeWhitespace(pinnedQuote),
                inlineTypes
              );
        return {
          ...(currentRevision ? { currentRevision } : {}),
          ...(pinnedQuote ? { pinnedQuote } : {}),
          ...(pinnedRevision ? { pinnedRevision } : {}),
          ...(reanchoredBlockId ? { reanchoredBlockId } : {}),
          reason: 'target-not-found',
          status: 'drifted',
        };
      }
      liveText = extractReferencePlainText([found], inlineTypes);
    } else if (root !== undefined && root !== MAIN_ROOT_KEY) {
      const targetRoots = target.document.roots;
      const rootNodes =
        targetRoots && Object.hasOwn(targetRoots, root)
          ? targetRoots[root]
          : undefined;
      if (!Array.isArray(rootNodes)) {
        return {
          ...(currentRevision ? { currentRevision } : {}),
          ...(pinnedQuote ? { pinnedQuote } : {}),
          ...(pinnedRevision ? { pinnedRevision } : {}),
          reason: 'target-not-found',
          status: 'drifted',
        };
      }
      liveText = extractReferencePlainText(rootNodes, inlineTypes);
    } else {
      liveText = extractReferencePlainText(
        target.document.children,
        inlineTypes
      );
    }
  }

  if (pinnedQuote !== undefined) {
    if (liveText === undefined && target.document === undefined) {
      return { status: 'unverifiable' };
    }
    const normalizedPinned = normalizeWhitespace(pinnedQuote);
    const normalizedLive =
      liveText === undefined ? '' : normalizeWhitespace(liveText);
    if (liveText === undefined || !normalizedLive.includes(normalizedPinned)) {
      const reanchoredBlockId =
        target.document === undefined
          ? undefined
          : findUniqueQuoteBlockId(
              target.document,
              normalizedPinned,
              inlineTypes
            );
      return {
        ...(currentRevision ? { currentRevision } : {}),
        ...(liveText === undefined ? {} : { liveText }),
        pinnedQuote,
        ...(pinnedRevision ? { pinnedRevision } : {}),
        ...(reanchoredBlockId ? { reanchoredBlockId } : {}),
        reason: 'quote-changed',
        status: 'drifted',
      };
    }
  }

  if (pinnedRevision !== undefined) {
    if (currentRevision === undefined) {
      return { status: 'unverifiable' };
    }
    if (pinnedRevision !== currentRevision) {
      return {
        currentRevision,
        ...(liveText === undefined ? {} : { liveText }),
        ...(pinnedQuote ? { pinnedQuote } : {}),
        pinnedRevision,
        reason: 'revision-changed',
        status: 'drifted',
      };
    }
  }

  return {
    ...(currentRevision ? { currentRevision } : {}),
    ...(liveText === undefined ? {} : { liveText }),
    status: 'current',
  };
}

/** Configuration options for the inline document reference plugin. */
export interface ReferencePluginOptions {
  readonly component?: unknown;
  readonly initialState?: Partial<ReferencePluginState>;
  readonly [key: string]: unknown;
}

const defaultReferenceOptions: ReferencePluginOptions = {};

function escapeReferenceHtmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function escapeReferenceHtmlText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function serializeReferenceHtmlAttributes(
  node: ReferenceElement
): Readonly<Record<string, boolean | string | undefined>> {
  return {
    'data-editor-html-reference': true,
    'data-editor-html-reference-alias': node.alias,
    'data-editor-html-reference-block-id': node.blockId,
    'data-editor-html-reference-embed': node.embed ? 'true' : undefined,
    'data-editor-html-reference-heading': node.heading,
    'data-editor-html-reference-label': node.label,
    'data-editor-html-reference-quote':
      node.quote === undefined
        ? undefined
        : normalizeReferenceQuote(node.quote),
    'data-editor-html-reference-ref': node.ref,
    'data-editor-html-reference-revision': node.revision,
    'data-editor-html-reference-root': node.root,
  };
}

function serializeReferenceHtml(node: ReferenceElement): string {
  const attrs = serializeReferenceHtmlAttributes(node);
  let attrStr = '';
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    attrStr += v === true ? ` ${k}` : ` ${k}="${escapeReferenceHtmlAttr(v)}"`;
  }
  const display = node.alias ?? node.label ?? node.ref ?? '';
  return `<span${attrStr}>${escapeReferenceHtmlText(display)}</span>`;
}

const insertReferenceInTx = (
  tx: Transaction,
  type: ReferenceElement['type'],
  input: ReferenceInsertInput,
  options?: Readonly<Record<string, unknown>>
): boolean => {
  if (!isValidReferenceString(input.ref)) {
    throw new TypeError(
      'Reference ref must be a non-empty string without NUL bytes.'
    );
  }
  const { trailingSpace, ...insertOptions } = options ?? {};
  const normalizedQuote =
    input.quote === undefined
      ? undefined
      : normalizeReferenceQuote(input.quote);
  const reference: ReferenceElement = {
    ...(isValidReferenceString(input.alias) ? { alias: input.alias } : {}),
    ...(isValidReferenceString(input.blockId)
      ? { blockId: input.blockId }
      : {}),
    children: [{ text: '' }],
    ...(input.embed ? { embed: true } : {}),
    ...(isValidReferenceString(input.heading)
      ? { heading: input.heading }
      : {}),
    ...(isValidReferenceString(input.label) ? { label: input.label } : {}),
    ...(isValidReferenceString(normalizedQuote)
      ? { quote: normalizedQuote }
      : {}),
    ref: input.ref,
    ...(isValidReferenceString(input.revision)
      ? { revision: input.revision }
      : {}),
    ...(isValidReferenceString(input.root) ? { root: input.root } : {}),
    type,
  };
  nodesInsert(tx, reference, insertOptions);
  if (trailingSpace && insertOptions.at === undefined) {
    textInsert(tx, ' ');
  }
  return true;
};

const rawBaseReferencePlugin = definePlugin({
  __nodeType: pluginNodeType<ReferenceElement>(),
  commands: ({ editor }) => ({
    insert: (
      input: ReferenceInsertInput,
      options?: Readonly<Record<string, unknown>>
    ): boolean => {
      let inserted = false;
      editor.update((tx) => {
        inserted = insertReferenceInTx(tx, 'reference', input, options);
      });
      return inserted;
    },
  }),
  formats: {
    plainText: {
      encode: (context) => {
        if (
          !context ||
          typeof context !== 'object' ||
          !('node' in context) ||
          !isElementNode(context.node)
        ) {
          return undefined;
        }
        const { alias, label, ref } = context.node;
        return alias ?? label ?? ref;
      },
    },
    html: {
      decode: ({
        element,
        preserve,
      }: Readonly<{
        element: Readonly<{ getAttribute: (name: string) => string | null }>;
        preserve?: (...attrs: string[]) => void;
      }>) => {
        const ref = element.getAttribute('data-editor-html-reference-ref');
        if (!isValidReferenceString(ref)) return undefined;

        const blockId = element.getAttribute(
          'data-editor-html-reference-block-id'
        );
        const embedAttr = element.getAttribute(
          'data-editor-html-reference-embed'
        );
        const heading = element.getAttribute(
          'data-editor-html-reference-heading'
        );
        const root = element.getAttribute('data-editor-html-reference-root');
        const label = element.getAttribute('data-editor-html-reference-label');
        const alias = element.getAttribute('data-editor-html-reference-alias');
        const revision = element.getAttribute(
          'data-editor-html-reference-revision'
        );
        const rawQuote = element.getAttribute(
          'data-editor-html-reference-quote'
        );
        const quote =
          rawQuote === null ? null : normalizeReferenceQuote(rawQuote);

        preserve?.(
          'data-editor-html-reference',
          'data-editor-html-reference-alias',
          'data-editor-html-reference-block-id',
          'data-editor-html-reference-embed',
          'data-editor-html-reference-heading',
          'data-editor-html-reference-label',
          'data-editor-html-reference-quote',
          'data-editor-html-reference-ref',
          'data-editor-html-reference-revision',
          'data-editor-html-reference-root'
        );

        return {
          ...(isValidReferenceString(alias) ? { alias } : {}),
          ...(isValidReferenceString(blockId) ? { blockId } : {}),
          children: [{ text: '' }],
          ...(embedAttr === 'true' || embedAttr === '1' ? { embed: true } : {}),
          ...(isValidReferenceString(heading) ? { heading } : {}),
          ...(isValidReferenceString(label) ? { label } : {}),
          ...(isValidReferenceString(quote) ? { quote } : {}),
          ref,
          ...(isValidReferenceString(revision) ? { revision } : {}),
          ...(isValidReferenceString(root) ? { root } : {}),
          type: 'reference',
        };
      },
      encode: ({
        content,
        node,
        preserve,
      }: Readonly<{
        content?: unknown;
        node: ReferenceElement;
        preserve?: (...keys: string[]) => void;
      }>) => {
        preserve?.(
          'alias',
          'blockId',
          'embed',
          'heading',
          'label',
          'quote',
          'ref',
          'revision',
          'root'
        );
        const display = node.alias ?? node.label ?? node.ref ?? '';
        return {
          attributes: serializeReferenceHtmlAttributes(node),
          children: content ?? [{ text: display }],
          tag: 'span',
        };
      },
      match: [
        { attributes: { 'data-editor-html-reference': true }, tag: 'span' },
      ],
      priority: 15,
      serialize: (node: unknown) =>
        serializeReferenceHtml(node as ReferenceElement),
    } as any,
    markdown: [
      {
        decode: ({
          decode,
          marks = {},
          node,
          report,
        }: Readonly<{
          decode: (
            children: readonly unknown[],
            marks: Record<string, unknown>
          ) => readonly Descendant[];
          marks?: Record<string, unknown>;
          node: Readonly<{
            children?: readonly unknown[];
            title?: unknown;
            url?: unknown;
          }>;
          report?: (diag: Record<string, unknown>) => void;
        }>) => {
          if (
            typeof node.url !== 'string' ||
            !node.url.startsWith(REFERENCE_URL_PREFIX)
          ) {
            return undefined;
          }

          const rest = node.url.slice(REFERENCE_URL_PREFIX.length);
          const hashIndex = rest.indexOf('#');
          const beforeHash = hashIndex === -1 ? rest : rest.slice(0, hashIndex);
          const rawFragment =
            hashIndex === -1 ? undefined : rest.slice(hashIndex + 1);
          const queryIndex = beforeHash.indexOf('?');
          const rawRef =
            queryIndex === -1 ? beforeHash : beforeHash.slice(0, queryIndex);
          const rawQuery =
            queryIndex === -1 ? undefined : beforeHash.slice(queryIndex + 1);

          const ref = decodeReferenceComponent(rawRef);
          if (ref === null || !isValidReferenceString(ref)) return undefined;

          let blockId: string | undefined;
          if (rawFragment !== undefined && rawFragment.length > 0) {
            const decodedFragment = decodeReferenceComponent(rawFragment);
            if (decodedFragment === null) return undefined;
            if (isValidReferenceString(decodedFragment)) {
              blockId = decodedFragment;
            }
          }

          let root: string | undefined;
          let revision: string | undefined;
          let queryLabel: string | undefined;
          let hasAliasFlag = false;
          let embed = false;
          let heading: string | undefined;
          let queryQuote: string | undefined;

          if (rawQuery !== undefined && rawQuery.length > 0) {
            for (const pair of rawQuery.split('&')) {
              if (pair.length === 0) continue;
              const eqIndex = pair.indexOf('=');
              const rawKey = eqIndex === -1 ? pair : pair.slice(0, eqIndex);
              const rawVal = eqIndex === -1 ? '' : pair.slice(eqIndex + 1);
              const key = decodeReferenceComponent(rawKey);
              const val = decodeReferenceComponent(rawVal);

              if (key === null || val === null) return undefined;

              switch (key) {
                case 'alias': {
                  if (val === '1') hasAliasFlag = true;
                  break;
                }
                case 'embed': {
                  if (val === '1' || val === 'true') embed = true;
                  break;
                }
                case 'heading': {
                  if (isValidReferenceString(val)) heading = val;
                  break;
                }
                case 'label': {
                  if (isValidReferenceString(val)) queryLabel = val;
                  break;
                }
                case 'quote': {
                  const normalized = normalizeReferenceQuote(val);
                  if (isValidReferenceString(normalized)) {
                    queryQuote = normalized;
                  }
                  break;
                }
                case 'rev': {
                  if (isValidReferenceString(val)) revision = val;
                  break;
                }
                case 'root': {
                  if (isValidReferenceString(val)) root = val;
                  break;
                }
                default: {
                  break;
                }
              }
            }
          }

          const titleQuote =
            typeof node.title === 'string'
              ? normalizeReferenceQuote(node.title)
              : undefined;
          const quote =
            queryQuote ??
            (isValidReferenceString(titleQuote) ? titleQuote : undefined);

          const buildDecodedMarkdownNode = (
            leaf: Record<string, unknown>,
            resolvedAlias?: string,
            resolvedLabel?: string
          ) => ({
            ...(resolvedAlias ? { alias: resolvedAlias } : {}),
            ...(blockId ? { blockId } : {}),
            children: [{ ...leaf, text: '' }],
            ...(embed ? { embed: true } : {}),
            ...(heading ? { heading } : {}),
            ...(resolvedLabel ? { label: resolvedLabel } : {}),
            ...(quote ? { quote } : {}),
            ref,
            ...(revision ? { revision } : {}),
            ...(root ? { root } : {}),
            type: 'reference' as const,
          });

          const rawChildren = Array.isArray(node.children) ? node.children : [];
          if (rawChildren.length === 0) {
            return buildDecodedMarkdownNode(marks, undefined, queryLabel);
          }

          const decoded = decode(rawChildren, marks);
          const leaves: TextNode[] = [];
          let hasNonText = false;

          for (const child of decoded) {
            if (isTextNode(child)) {
              leaves.push(child);
            } else {
              hasNonText = true;
            }
          }

          if (hasNonText) {
            report?.({
              action: 'dropped',
              kind: 'element',
              message:
                'Markdown reference link cannot contain non-text inline elements.',
              nodeType: 'link',
            });
          }

          const rawDisplay = leaves.map((leaf) => leaf.text).join('');
          const nonEmptyLeaves = leaves.filter((leaf) => leaf.text.length > 0);
          let resolvedMarks: Record<string, unknown>;

          if (nonEmptyLeaves.length === 0) {
            resolvedMarks = { ...marks };
          } else {
            const firstEntries = getLeafMarkEntries(nonEmptyLeaves[0]);
            const shared: Record<string, unknown> = {};

            for (const [key, value] of firstEntries) {
              if (
                nonEmptyLeaves.every(
                  (leaf) =>
                    Object.hasOwn(leaf, key) &&
                    Object.is((leaf as Record<string, unknown>)[key], value)
                )
              ) {
                shared[key] = value;
              }
            }

            const hasPartialMarks = nonEmptyLeaves.some((leaf) =>
              getLeafMarkEntries(leaf).some(
                ([key, value]) =>
                  !Object.hasOwn(shared, key) || !Object.is(shared[key], value)
              )
            );

            if (hasPartialMarks) {
              report?.({
                action: 'dropped',
                kind: 'property',
                message:
                  'Markdown reference link cannot preserve partial formatting across its label.',
                nodeType: 'link',
              });
            }

            resolvedMarks = shared;
          }

          let alias: string | undefined;
          let label: string | undefined;

          if (hasAliasFlag) {
            if (isValidReferenceString(rawDisplay)) {
              alias = rawDisplay;
            }
            label = queryLabel;
          } else {
            label =
              queryLabel ??
              (isValidReferenceString(rawDisplay) && rawDisplay !== ref
                ? rawDisplay
                : undefined);
          }

          return buildDecodedMarkdownNode(resolvedMarks, alias, label);
        },
        encode: ({
          encodePhrasing,
          node,
          pluginState,
          preserve,
        }: Readonly<{
          encodePhrasing: (nodes: readonly TextNode[]) => readonly unknown[];
          node: ReferenceElement;
          pluginState?: Partial<ReferencePluginState>;
          preserve?: (...keys: string[]) => void;
        }>) => {
          preserve?.(
            'alias',
            'blockId',
            'embed',
            'heading',
            'label',
            'quote',
            'ref',
            'revision',
            'root'
          );

          const isWikilinkSafe = (value: string) =>
            !/[\r\n\t\\`[\]|]/.test(value) && value.trim() === value;
          const [leaf] = node.children;
          const hasLeafMarks =
            leaf !== undefined &&
            isTextNode(leaf) &&
            getLeafMarkEntries(leaf).length > 0;
          const canEmitWikilink =
            pluginState?.markdownFormat === 'wikilink' &&
            !hasLeafMarks &&
            node.quote === undefined &&
            node.revision === undefined &&
            node.root === undefined &&
            node.label === undefined &&
            !(node.blockId !== undefined && node.heading !== undefined) &&
            isWikilinkSafe(node.ref) &&
            !node.ref.includes('#') &&
            (node.blockId === undefined ||
              (isWikilinkSafe(node.blockId) &&
                !node.blockId.includes('#') &&
                !node.blockId.startsWith('^'))) &&
            (node.heading === undefined ||
              (isWikilinkSafe(node.heading) &&
                !node.heading.includes('#') &&
                !node.heading.startsWith('^'))) &&
            (node.alias === undefined || isWikilinkSafe(node.alias));

          if (canEmitWikilink) {
            return {
              ...(node.alias !== undefined ? { alias: node.alias } : {}),
              ...(node.blockId !== undefined ? { blockId: node.blockId } : {}),
              ...(node.embed ? { embed: true } : {}),
              ...(node.heading !== undefined ? { heading: node.heading } : {}),
              target: node.ref,
              type: 'wikilink' as const,
            };
          }

          const params: string[] = [];
          if (node.root !== undefined) {
            params.push(`root=${encodeReferenceComponent(node.root)}`);
          }
          if (node.revision !== undefined) {
            params.push(`rev=${encodeReferenceComponent(node.revision)}`);
          }
          if (node.embed) {
            params.push('embed=1');
          }
          if (node.heading !== undefined) {
            params.push(`heading=${encodeReferenceComponent(node.heading)}`);
          }
          if (node.alias !== undefined) {
            if (node.label !== undefined) {
              params.push(`label=${encodeReferenceComponent(node.label)}`);
            }
            params.push('alias=1');
          } else if (node.label !== undefined && node.label === node.ref) {
            params.push(`label=${encodeReferenceComponent(node.label)}`);
          }

          let title: string | undefined;
          if (node.quote !== undefined) {
            const normalizedQuote = normalizeReferenceQuote(node.quote);
            if (normalizedQuote.includes('\n')) {
              params.push(`quote=${encodeReferenceComponent(normalizedQuote)}`);
            } else {
              title = normalizedQuote;
            }
          }

          const encodedRef = encodeReferenceComponent(node.ref);
          const query = params.length > 0 ? `?${params.join('&')}` : '';
          const fragment =
            node.blockId === undefined
              ? ''
              : `#${encodeReferenceComponent(node.blockId)}`;
          const text = node.alias ?? node.label ?? node.ref;
          const baseLeaf = leaf && isTextNode(leaf) ? leaf : { text: '' };
          const children = encodePhrasing([{ ...baseLeaf, text }]);
          const url = `${REFERENCE_URL_PREFIX}${encodedRef}${query}${fragment}`;

          return title !== undefined
            ? { children, title, type: 'link' as const, url }
            : { children, type: 'link' as const, url };
        },
        node: 'link',
        priority: 11,
      },
      {
        decode: ({
          marks = {},
          node,
        }: Readonly<{
          marks?: Record<string, unknown>;
          node: Readonly<{
            alias?: unknown;
            blockId?: unknown;
            embed?: unknown;
            heading?: unknown;
            target?: unknown;
          }>;
        }>) => {
          if (!isValidReferenceString(node.target)) return undefined;
          return {
            ...(isValidReferenceString(node.alias)
              ? { alias: node.alias }
              : {}),
            ...(isValidReferenceString(node.blockId)
              ? { blockId: node.blockId }
              : {}),
            children: [{ ...marks, text: '' }],
            ...(node.embed ? { embed: true } : {}),
            ...(isValidReferenceString(node.heading)
              ? { heading: node.heading }
              : {}),
            ref: node.target,
            type: 'reference' as const,
          };
        },
        node: 'wikilink',
        priority: 11,
      },
    ] as any,
  },
  key: 'reference',
  node: { inline: true, markableVoid: true, type: 'reference', void: true },
  options: defaultReferenceOptions,
  stateFields: () => ({
    markdownFormat: 'ref' as ReferenceMarkdownFormat,
  }),
  update: ({ tx }) => ({
    insert: (
      input: ReferenceInsertInput,
      options?: Readonly<Record<string, unknown>>
    ): boolean =>
      insertReferenceInTx(tx as Transaction, 'reference', input, options),
  }),
});

/** Headless plugin defining inline document reference void elements. */
export const BaseReferencePlugin = Object.freeze({
  ...rawBaseReferencePlugin,
  name: 'reference' as const,
});

/** Inserts an inline document reference element on `target` (`Editor` or `Transaction`). */
export function referenceInsert(
  target: Editor | Transaction,
  input: ReferenceInsertInput,
  options?: Readonly<Record<string, unknown>>
): boolean {
  if ('tx' in target) {
    let inserted = false;
    target.update((tx) => {
      inserted = insertReferenceInTx(tx, 'reference', input, options);
    });
    return inserted;
  }
  return insertReferenceInTx(target, 'reference', input, options);
}
