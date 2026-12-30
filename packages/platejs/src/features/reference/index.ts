import {
  definePlugin,
  type DocumentJSON,
  domElementSpecFacet,
  draw,
  type Editor,
  type ElementNode,
  ends,
  htmlRule,
  isElementNode,
  isTextNode,
  type NodeJSON,
  nodeSchema,
  plainTextRule,
  type PluginHandle,
  pluginStoreFacet,
  type Point,
  point,
  provide,
  rangeOf,
  replace,
  select,
  type Span,
  type Transaction,
} from '../../core';

const MAIN_ROOT_KEY = 'main';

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
  readonly bold?: boolean;
  readonly embed?: boolean;
  readonly heading?: string;
  readonly italic?: boolean;
  readonly label?: string;
  readonly quote?: string;
  readonly ref: string;
  readonly revision?: string;
  readonly root?: string;
  readonly strikethrough?: boolean;
  readonly type: 'reference';
  readonly underline?: boolean;
}

/** Extracted document reference record paired with its source index path and root. */
export type ExtractedDocumentReference = Readonly<{
  alias?: string;
  blockId?: string;
  embed?: boolean;
  heading?: string;
  label?: string;
  path: readonly number[];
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
  document?: DocumentJSON;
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
  source: DocumentJSON | readonly NodeJSON[],
  options?: ExtractDocumentReferencesOptions
): readonly ExtractedDocumentReference[] {
  const refType = options?.type ?? 'reference';
  const includeDeleted = options?.includeDeleted ?? false;
  const inlineTypes = buildInlineTypeSet(options?.inlineTypes);
  const out: ExtractedDocumentReference[] = [];

  const walk = (
    list: readonly NodeJSON[],
    sourceRoot: string,
    prefix: readonly number[],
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
    const doc = source as DocumentJSON;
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
  document: DocumentJSON,
  blockId: string
): ElementNode | null {
  const search = (nodes: readonly NodeJSON[]): ElementNode | null => {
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
  nodes: readonly NodeJSON[],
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
  document: DocumentJSON,
  normalizedQuote: string,
  inlineTypes: ReadonlySet<string>
): string | undefined {
  if (normalizedQuote.length === 0) return undefined;
  const matchedBlockIds = new Set<string>();
  const scan = (nodes: readonly NodeJSON[]): boolean => {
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
  if (target === null) return { status: 'unavailable' };
  if (target.partialVisibility === true) return { status: 'unverifiable' };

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
    if (currentRevision === undefined) return { status: 'unverifiable' };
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
  readonly [key: string]: unknown;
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

const insertReferenceInTx = (
  tx: Transaction,
  type: ReferenceElement['type'],
  input: ReferenceInsertInput,
  options?: Readonly<{
    at?: Point | Span;
    select?: boolean;
    trailingSpace?: boolean;
  }>
): boolean => {
  if (!isValidReferenceString(input.ref)) {
    throw new TypeError(
      'Reference ref must be a non-empty string without NUL bytes.'
    );
  }
  const target =
    options?.at !== undefined
      ? 'pos' in options.at
        ? { anchor: options.at, focus: options.at }
        : options.at
      : rangeOf(tx.state.selection);
  if (!target) return false;
  const { from, to, root } = ends(target);
  const normalizedQuote =
    input.quote === undefined
      ? undefined
      : normalizeReferenceQuote(input.quote);
  const reference: ReferenceElement = {
    ...(isValidReferenceString(input.alias) ? { alias: input.alias } : {}),
    ...(isValidReferenceString(input.blockId)
      ? { blockId: input.blockId }
      : {}),
    children: [],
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
  const nodes: NodeJSON[] = options?.trailingSpace
    ? [reference, { text: ' ' }]
    : [reference];
  replace(tx, from, to, root, nodes);
  if (options?.select !== false) {
    select(tx, point(from + (options?.trailingSpace ? 2 : 1), root));
  }
  return true;
};

const rawBaseReferencePlugin = definePlugin<ReferencePluginOptions>({
  build: ({ options }) => [
    nodeSchema(
      {
        inline: true,
        properties: {
          alias: { kind: 'string' },
          blockId: { kind: 'string' },
          bold: { kind: 'boolean' },
          embed: { kind: 'boolean' },
          heading: { kind: 'string' },
          italic: { kind: 'boolean' },
          label: { kind: 'string' },
          quote: { kind: 'string' },
          ref: { kind: 'string', required: true },
          revision: { kind: 'string' },
          root: { kind: 'string' },
          strikethrough: { kind: 'boolean' },
          underline: { kind: 'boolean' },
        },
        type: 'reference',
        void: true,
      },
      'reference'
    ),
    provide(domElementSpecFacet, {
      renderer: (node) =>
        draw({
          attrs: {
            'data-editor-html-reference': 'true',
            'data-editor-html-reference-ref':
              typeof node.ref === 'string' ? node.ref : undefined,
          },
          children: [],
          tag: 'span',
        }),
      type: 'reference',
    }),
    plainTextRule('reference', {
      encode: ({ node }) => {
        const el = node as ReferenceElement;
        return el.alias ?? el.label ?? el.ref ?? '';
      },
    }),
    htmlRule('reference', {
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
          children: [],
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
        node,
        preserve,
      }: Readonly<{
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
          children: [{ text: display }],
          tag: 'span',
        };
      },
      match: [
        { attributes: { 'data-editor-html-reference': true }, tag: 'span' },
      ],
      priority: 15,
    }),
    provide(pluginStoreFacet, {
      initialState: () => {
        const initState = options.initialState as
          | Readonly<{ markdownFormat?: ReferenceMarkdownFormat }>
          | undefined;
        return {
          markdownFormat:
            options.markdownFormat ?? initState?.markdownFormat ?? 'ref',
        };
      },
      key: 'reference',
    }),
  ],
  key: 'reference',
  options: {},
});

/** Headless plugin defining inline document reference void elements. */
export const ReferencePlugin: PluginHandle<ReferencePluginOptions> & {
  readonly name: 'reference';
} = Object.freeze({
  ...rawBaseReferencePlugin,
  name: 'reference' as const,
});

/** Inserts an inline document reference element on `target` (`Editor` or `Transaction`). */
export function referenceInsert(
  target: Editor | Transaction,
  input: ReferenceInsertInput,
  options?: Readonly<{
    at?: Point | Span;
    select?: boolean;
    trailingSpace?: boolean;
  }>
): boolean {
  if ('step' in target && 'start' in target) {
    return insertReferenceInTx(target, 'reference', input, options);
  }
  let inserted = false;
  return (
    target.update((tx) => {
      inserted = insertReferenceInTx(tx, 'reference', input, options);
    }) !== null && inserted
  );
}
