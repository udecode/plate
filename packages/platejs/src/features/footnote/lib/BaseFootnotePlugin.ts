import {
  BaseParagraphPlugin,
  ContentSlice,
  ElementApi,
  NodeApi,
  PLUGINS,
  PathApi,
  PointApi,
  RangeApi,
  defineIndex,
  defineLens,
  definePlugin,
  editorReads,
  property,
  type Descendant,
  type Editor,
  type EditorLens,
  type Element,
  type ElementOf,
  type NodeEntry,
  type NodeKey,
  type Path,
  type NodeInsertOptions,
  txLocate,
  txSelection,
  locateAt,
} from '../../../core';
import {
  cloneEditorJsonValue,
  MAIN_ROOT_KEY,
  getPluginContributions,
  getUpdateStartValue,
  type InternalEditorSchemaApi,
  isProposeOnlyView,
  nodeWriteVeto,
  nonWritableRoot,
  readAuthoredView,
  readDocumentRootChildren,
  withStoredAuthoredRead,
} from '../../../facade';
import { getCompiledPlatePlugin } from '../../../internal/plugin/compilePlateModel';
import { endMatterPartition } from '../../../internal/plugin/endMatterPartition';
import { selectAfterInline } from '../../../internal/plugin/inlineInsertion';
import {
  getMarkdownParagraphType,
  groupMarkdownInlineRuns,
} from '../../../internal/plugin/markdownParagraph';
import {
  getPagedFootnoteOrdinals,
  paginationFlowSource,
} from '../../../internal/plugin/pagedFootnotes.internal';
import {
  type StaticReuseKeyReader,
  withStaticReuseKey,
} from '../../../internal/plugin/staticReuseKey.internal';
import { resolveTrailingBlockType } from '../../../utils/plugins/resolveTrailingBlockType.internal';
import { TrailingBlockPlugin } from '../../../utils/plugins/TrailingBlockPlugin';
import { getFootnoteTarget } from './internal/getFootnoteTarget';

const NUMERIC_REF_REGEX = /^\d+$/;
const isNonBlankRef = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

/** Controls how footnote references and definitions derive their displayed label. */
export type FootnoteNumbering = 'document' | 'literal' | 'page';

/** Formatting style applied to derived sequential footnote ordinals. */
export type FootnoteNumberingFormat =
  | 'decimal'
  | 'lower-alpha'
  | 'lower-roman'
  | 'symbol'
  | 'upper-alpha'
  | 'upper-roman';

/** Configurable plugin store state for `BaseFootnotePlugin`. */
export type FootnotePluginState = {
  numbering: FootnoteNumbering;
  numberingFormat: FootnoteNumberingFormat;
};

/** Options for `tx.footnote.renumber()`. */
export type RenumberFootnotesOptions = {
  /** Allow rewriting stored refs when a collaborative sync plugin is installed. */
  allowSynced?: boolean;
  /** Keep non-numeric stored refs (such as `note`) untouched and renumber numeric refs only. */
  preserveNamed?: boolean;
  /** Reorder unlocked root-level footnote definitions into reading order when canonical-safe. */
  reorderDefinitions?: boolean;
};

const FOOTNOTE_SYMBOLS = ['*', '†', '‡', '§', '‖', '¶'] as const;

const ROMAN_NUMERALS: ReadonlyArray<readonly [number, string]> = [
  [1000, 'm'],
  [900, 'cm'],
  [500, 'd'],
  [400, 'cd'],
  [100, 'c'],
  [90, 'xc'],
  [50, 'l'],
  [40, 'xl'],
  [10, 'x'],
  [9, 'ix'],
  [5, 'v'],
  [4, 'iv'],
  [1, 'i'],
];

const formatAlphaOrdinal = (ordinal: number): string => {
  if (!Number.isSafeInteger(ordinal) || ordinal <= 0) return String(ordinal);
  let remaining = ordinal;
  let result = '';

  while (remaining > 0) {
    remaining -= 1;
    result = String.fromCharCode(97 + (remaining % 26)) + result;
    remaining = Math.floor(remaining / 26);
  }

  return result;
};

const formatRomanOrdinal = (ordinal: number): string => {
  if (!Number.isSafeInteger(ordinal) || ordinal <= 0 || ordinal >= 4000) {
    return String(ordinal);
  }
  let remaining = ordinal;
  let result = '';

  for (const [value, numeral] of ROMAN_NUMERALS) {
    while (remaining >= value) {
      result += numeral;
      remaining -= value;
    }
  }

  return result;
};

/** Format a 1-based footnote ordinal using the configured typographic format. */
export const formatFootnoteOrdinal = (
  ordinal: number,
  format: FootnoteNumberingFormat
): string => {
  if (!Number.isSafeInteger(ordinal) || ordinal <= 0) return String(ordinal);

  switch (format) {
    case 'lower-alpha': {
      return formatAlphaOrdinal(ordinal);
    }
    case 'upper-alpha': {
      return formatAlphaOrdinal(ordinal).toUpperCase();
    }
    case 'lower-roman': {
      return formatRomanOrdinal(ordinal);
    }
    case 'upper-roman': {
      return formatRomanOrdinal(ordinal).toUpperCase();
    }
    case 'symbol': {
      const symbol = FOOTNOTE_SYMBOLS[(ordinal - 1) % FOOTNOTE_SYMBOLS.length];
      const repeat = Math.floor((ordinal - 1) / FOOTNOTE_SYMBOLS.length) + 1;

      return symbol.repeat(repeat);
    }
    default: {
      return String(ordinal);
    }
  }
};

type FootnoteAnchor = { id: string; target?: string };
type FootnoteNode = Element & { ref: string };
type FootnoteIndex = {
  anchors: Map<string, FootnoteAnchor>;
  definitions: Array<NodeEntry<FootnoteNode>>;
  definitionsByRef: Map<string, Array<NodeEntry<FootnoteNode>>>;
  footnotes: Array<NodeEntry<FootnoteNode>>;
  ordinalsByRef: Map<string, number>;
  referencesByRef: Map<string, Array<NodeEntry<FootnoteNode>>>;
};

const unfilteredIndexes = new WeakMap<
  readonly Descendant[],
  Map<string, FootnoteIndex>
>();

const encodeRef = (ref: string) => {
  let encoded = '';

  for (const character of ref) {
    const code = character.charCodeAt(0);

    encoded +=
      character.length === 1 && code >= 0xd8_00 && code <= 0xdf_ff
        ? [
            0xe0 | (code >> 12),
            0x80 | ((code >> 6) & 0x3f),
            0x80 | (code & 0x3f),
          ]
            .map((byte) => `%${byte.toString(16).toUpperCase()}`)
            .join('')
        : encodeURIComponent(character);
  }

  return encoded;
};

const finalizeFootnoteIndex = (
  index: FootnoteIndex,
  definitionType: string | undefined,
  root: string
): FootnoteIndex => {
  const encodedRoot = root === MAIN_ROOT_KEY ? undefined : encodeRef(root);
  const definitionCounts = new Map<string, number>();
  const referenceCounts = new Map<string, number>();

  for (const [footnote, path] of index.footnotes) {
    if (!footnote.ref) continue;
    const isDefinition = footnote.type === definitionType;
    const counts = isDefinition ? definitionCounts : referenceCounts;
    const occurrence = (counts.get(footnote.ref) ?? 0) + 1;
    counts.set(footnote.ref, occurrence);

    const encoded = encodeRef(footnote.ref);
    const idPrefix =
      encodedRoot === undefined
        ? `${isDefinition ? 'fn' : 'fnref'}-${encoded}`
        : `${isDefinition ? 'fn' : 'fnref'}@${encodedRoot}@${encoded}`;
    const targetId =
      encodedRoot === undefined
        ? `${isDefinition ? 'fnref' : 'fn'}-${encoded}`
        : `${isDefinition ? 'fnref' : 'fn'}@${encodedRoot}@${encoded}`;
    const hasTarget = isDefinition
      ? occurrence === 1 && index.referencesByRef.has(footnote.ref)
      : index.definitionsByRef.has(footnote.ref);

    index.anchors.set(path.join(','), {
      id: occurrence > 1 ? `${idPrefix}:${occurrence}` : idPrefix,
      ...(hasTarget ? { target: targetId } : {}),
    });

    if (!isDefinition && !index.ordinalsByRef.has(footnote.ref)) {
      index.ordinalsByRef.set(footnote.ref, index.ordinalsByRef.size + 1);
    }
  }

  for (const [definition] of index.definitions) {
    if (definition.ref && !index.ordinalsByRef.has(definition.ref)) {
      index.ordinalsByRef.set(definition.ref, index.ordinalsByRef.size + 1);
    }
  }

  return index;
};

const buildFootnoteIndex = (
  children: readonly Descendant[],
  referenceType: string | undefined,
  definitionType: string | undefined,
  root: string
): FootnoteIndex => {
  const index: FootnoteIndex = {
    anchors: new Map(),
    definitions: [],
    definitionsByRef: new Map(),
    footnotes: [],
    ordinalsByRef: new Map(),
    referencesByRef: new Map(),
  };
  const walk = (nodes: readonly Descendant[], parent: Path) => {
    nodes.forEach((node, offset) => {
      if (!ElementApi.isElement(node)) return;
      const path = [...parent, offset];

      if (node.type === referenceType || node.type === definitionType) {
        const footnote = node as FootnoteNode;
        const entry: NodeEntry<FootnoteNode> = [footnote, path];
        const isDefinition = node.type === definitionType;

        index.footnotes.push(entry);
        if (isDefinition) index.definitions.push(entry);
        if (footnote.ref) {
          const byRef = isDefinition
            ? index.definitionsByRef
            : index.referencesByRef;
          const entries = byRef.get(footnote.ref) ?? [];
          entries.push(entry);
          byRef.set(footnote.ref, entries);
        }
      }
      walk(node.children, path);
    });
  };
  walk(children, []);

  return finalizeFootnoteIndex(index, definitionType, root);
};

const footnoteContentIndex = defineIndex('footnote.content', {
  compute: (ctx): FootnoteIndex => {
    const referenceType = ctx.schema.elementType(PLUGINS.footnote);
    const definitionType = ctx.schema.elementType(PLUGINS.footnoteDefinition);
    const index: FootnoteIndex = {
      anchors: new Map(),
      definitions: [],
      definitionsByRef: new Map(),
      footnotes: [],
      ordinalsByRef: new Map(),
      referencesByRef: new Map(),
    };
    const types: string[] = [];

    if (referenceType) types.push(referenceType);
    if (definitionType && definitionType !== referenceType) {
      types.push(definitionType);
    }
    if (types.length === 0) return index;

    for (const nodeEntry of ctx.nodes.byType(types, { paths: true })) {
      if (!ctx.nodes.isContent(nodeEntry.node)) continue;
      const footnote = nodeEntry.node as FootnoteNode;
      const entry: NodeEntry<FootnoteNode> = [footnote, nodeEntry.path];
      const isDefinition = footnote.type === definitionType;

      index.footnotes.push(entry);
      if (isDefinition) index.definitions.push(entry);
      if (footnote.ref) {
        const byRef = isDefinition
          ? index.definitionsByRef
          : index.referencesByRef;
        const entries = byRef.get(footnote.ref) ?? [];
        entries.push(entry);
        byRef.set(footnote.ref, entries);
      }
    }

    return finalizeFootnoteIndex(
      index,
      definitionType,
      ctx.root ?? MAIN_ROOT_KEY
    );
  },
});

/** Model-only footnote citation emitted by `footnotePageFlowIndex` for pagination flow budgets. */
export type FootnotePageFlowCitation = Readonly<{
  definitionKey: string;
  id: string;
}>;

/** Model-only per-block footnote flow hint emitted by `footnotePageFlowIndex`. */
export type FootnotePageFlowBlockHint = Readonly<{
  footnotes: readonly FootnotePageFlowCitation[];
}>;

/** Snapshot produced by `footnotePageFlowIndex`, structurally compatible with `PageFlowSnapshot`. */
export type FootnotePageFlowSnapshot = Readonly<{
  blocks: ReadonlyMap<string, FootnotePageFlowBlockHint>;
  footnoteDefinitionKeys: ReadonlySet<string>;
}>;

const EMPTY_FOOTNOTE_PAGE_FLOW: FootnotePageFlowSnapshot = Object.freeze({
  blocks: new Map<string, FootnotePageFlowBlockHint>(),
  footnoteDefinitionKeys: new Set<string>(),
});

const sameFootnotePageFlow = (
  prev: FootnotePageFlowSnapshot,
  next: FootnotePageFlowSnapshot
): boolean => {
  if (prev === next) return true;
  if (prev.footnoteDefinitionKeys.size !== next.footnoteDefinitionKeys.size) {
    return false;
  }
  for (const key of prev.footnoteDefinitionKeys) {
    if (!next.footnoteDefinitionKeys.has(key)) return false;
  }
  if (prev.blocks.size !== next.blocks.size) return false;
  for (const [blockKey, prevHint] of prev.blocks) {
    const nextHint = next.blocks.get(blockKey);

    if (!nextHint || prevHint.footnotes.length !== nextHint.footnotes.length) {
      return false;
    }
    for (let i = 0; i < prevHint.footnotes.length; i += 1) {
      if (
        prevHint.footnotes[i].definitionKey !==
        nextHint.footnotes[i].definitionKey
      ) {
        return false;
      }
    }
  }

  return true;
};

/**
 * Reactive flow index projecting top-level footnote citations and canonical
 * root `footnoteDefinition` keys into pagination's `PageFlowSource` contract
 * without mutating stored document nodes.
 */
export const footnotePageFlowIndex = defineIndex<FootnotePageFlowSnapshot>(
  'footnote.pageFlow',
  {
    compute: (ctx): FootnotePageFlowSnapshot => {
      const referenceType = ctx.schema.elementType(PLUGINS.footnote);
      const definitionType = ctx.schema.elementType(PLUGINS.footnoteDefinition);

      if (!referenceType || !definitionType) return EMPTY_FOOTNOTE_PAGE_FLOW;

      const registry = ctx.index(footnoteContentIndex);

      if (registry.definitions.length === 0) return EMPTY_FOOTNOTE_PAGE_FLOW;

      const children = ctx.nodes.children();
      const canonicalDefKeyByRef = new Map<string, string>();
      const footnoteDefinitionKeys = new Set<string>();

      for (const [ref, entries] of registry.definitionsByRef) {
        const canonical = entries[0];

        if (!canonical || canonical[1].length !== 1) continue;
        const defKey = ctx.key(canonical[0]);

        if (!defKey) continue;
        canonicalDefKeyByRef.set(ref, defKey);
        footnoteDefinitionKeys.add(defKey);
      }

      if (footnoteDefinitionKeys.size === 0) return EMPTY_FOOTNOTE_PAGE_FLOW;

      const citationsByBlock = new Map<string, FootnotePageFlowCitation[]>();
      const seenByBlock = new Map<string, Set<string>>();

      for (const [node, path] of registry.footnotes) {
        if (node.type !== referenceType || !node.ref) continue;
        const defKey = canonicalDefKeyByRef.get(node.ref);

        if (!defKey) continue;
        const topIndex = path[0];
        const topNode = topIndex !== undefined ? children[topIndex] : undefined;

        if (!topNode) continue;
        const blockKey = ctx.key(topNode);

        if (!blockKey || blockKey === defKey) continue;

        let seen = seenByBlock.get(blockKey);

        if (!seen) {
          seen = new Set<string>();
          seenByBlock.set(blockKey, seen);
        }
        if (seen.has(defKey)) continue;
        seen.add(defKey);

        let list = citationsByBlock.get(blockKey);

        if (!list) {
          list = [];
          citationsByBlock.set(blockKey, list);
        }
        list.push(Object.freeze({ definitionKey: defKey, id: defKey }));
      }

      const blocks = new Map<string, FootnotePageFlowBlockHint>();

      for (const [blockKey, list] of citationsByBlock) {
        blocks.set(blockKey, Object.freeze({ footnotes: Object.freeze(list) }));
      }

      return Object.freeze({ blocks, footnoteDefinitionKeys });
    },
    equals: sameFootnotePageFlow,
  }
);

/**
 * Create a writable bidirectional `EditorLens` selecting the canonical
 * root `footnoteDefinition` blocks matching `refs` for one paginated page's
 * page-bottom footnote band without changing the stored document schema.
 */
export function createPageFootnotesLens(
  refs: readonly string[],
  options?: Readonly<{
    name?: string;
    readOnly?: boolean;
    root?: string;
  }>
): EditorLens {
  const refSet = new Set(refs);
  const targetRoot = options?.root ?? MAIN_ROOT_KEY;

  return defineLens({
    blocks: {
      select: (children, ctx) => {
        if (refSet.size === 0 || ctx.root !== targetRoot) return [];
        const definitionType = ctx.schema.elementType(
          PLUGINS.footnoteDefinition
        );

        if (!definitionType) return [];

        const seen = new Set<string>();
        const indices: number[] = [];

        for (let i = 0; i < children.length; i += 1) {
          const child = children[i];

          if (
            !ElementApi.isElement(child) ||
            child.type !== definitionType ||
            typeof child.ref !== 'string' ||
            !refSet.has(child.ref) ||
            seen.has(child.ref)
          ) {
            continue;
          }
          seen.add(child.ref);
          indices.push(i);
        }

        return indices;
      },
    },
    name: options?.name ?? `footnote:page:${[...refSet].join(',')}`,
    ...(options?.readOnly ? { readOnly: true } : {}),
  });
}

const getFootnoteIndex = (
  children: readonly Descendant[],
  referenceType: string | undefined,
  definitionType: string | undefined,
  root = MAIN_ROOT_KEY
): FootnoteIndex => {
  let byKey = unfilteredIndexes.get(children);
  if (!byKey) {
    byKey = new Map();
    unfilteredIndexes.set(children, byKey);
  }
  const key = JSON.stringify([
    root,
    referenceType ?? null,
    definitionType ?? null,
  ]);
  const cached = byKey.get(key);
  if (cached) return cached;

  const index = buildFootnoteIndex(
    children,
    referenceType,
    definitionType,
    root
  );
  byKey.set(key, index);

  return index;
};

const getStoredRootChildren = (
  editor: Editor,
  root: string
): readonly Descendant[] => {
  const start = getUpdateStartValue(editor);

  if (start) {
    return readDocumentRootChildren(start, root) ?? [];
  }

  return withStoredAuthoredRead(editor, () =>
    editor.read(
      (stored) => readDocumentRootChildren(stored.value(), root) ?? []
    )
  );
};

const getGithubFootnote = (document: Document, href: string | null) => {
  if (!href) return null;
  const hash = href.indexOf('#');
  if (hash === -1) return null;
  const fragment = href.slice(hash + 1);
  if (!fragment.startsWith('fn-') && !fragment.startsWith('user-content-fn-')) {
    return null;
  }
  const fragments = [fragment];
  try {
    const decoded = decodeURIComponent(fragment);
    if (decoded !== fragment) fragments.push(decoded);
  } catch {
    // A malformed escape can still name an item by its literal id.
  }
  for (const id of fragments) {
    const target =
      document.getElementById(id) ??
      document.getElementById(
        id.startsWith('user-content-')
          ? id.slice('user-content-'.length)
          : `user-content-${id}`
      );
    if (target) return target;
  }
  return null;
};

const isWhitespaceOnlyHtmlNode = (node: ChildNode): boolean => {
  if (node.nodeType === 8) return true;
  if (node.nodeType === 3) {
    return /^[ \t\r\n\u00A0]*$/.test(node.textContent ?? '');
  }
  if (node.nodeType === 1) {
    const element = node as HTMLElement;
    return (
      element.tagName === 'SPAN' &&
      element.children.length === 0 &&
      /^[ \t\r\n\u00A0]*$/.test(element.textContent ?? '')
    );
  }
  return false;
};

const classifyTrailingBackref = (
  next: ChildNode | null
): 'chain' | 'final' | false => {
  let cursor = next;
  while (cursor) {
    if (isWhitespaceOnlyHtmlNode(cursor)) {
      cursor = cursor.nextSibling;
      continue;
    }
    if (
      cursor.nodeType === 1 &&
      (cursor as HTMLElement).matches('[data-footnote-backref]')
    ) {
      return 'chain';
    }
    return false;
  }
  return 'final';
};

const trimTrailingBackrefSpace = (next: ChildNode | null) => {
  let cursor = next;
  while (cursor) {
    const following = cursor.nextSibling;
    if (cursor.nodeType !== 8 && isWhitespaceOnlyHtmlNode(cursor)) {
      cursor.remove();
    }
    cursor = following;
  }
};

const trimBackrefSeparator = (node: ChildNode | null) => {
  let cursor = node;
  while (cursor && isWhitespaceOnlyHtmlNode(cursor)) {
    const previous = cursor.previousSibling;
    if (cursor.nodeType !== 8) cursor.remove();
    cursor = previous;
  }
  if (!cursor) return;

  const textNode =
    cursor.nodeType === 3
      ? cursor
      : cursor.nodeType === 1 &&
          (cursor as HTMLElement).tagName === 'SPAN' &&
          cursor.lastChild?.nodeType === 3
        ? cursor.lastChild
        : null;

  if (!textNode?.textContent) return;

  const trimmed = textNode.textContent.replace(/[ \t\u00A0]+$/, '');
  if (trimmed.length === 0) {
    textNode.remove();
    if (cursor !== textNode && cursor.childNodes.length === 0) {
      cursor.remove();
    }
  } else {
    textNode.textContent = trimmed;
  }
};

const readFootnoteStaticReuseKey: StaticReuseKeyReader = ({
  editor,
  element,
  path,
}) => {
  if (!getCompiledPlatePlugin(editor, PLUGINS.footnote)) return undefined;

  const { read } = editor.plugin(BaseFootnotePlugin);
  const anchor = read.anchor({ path });
  const ref =
    ElementApi.isElement(element) && typeof element.ref === 'string'
      ? element.ref
      : '';
  const label = ref ? (read.label({ ref }) ?? '') : '';

  return anchor ? `${anchor.id}|${anchor.target ?? ''}|${label}` : '';
};

/** Enables support for block footnote definitions. */
export const BaseFootnoteDefinitionPlugin = withStaticReuseKey(
  definePlugin(PLUGINS.footnoteDefinition, {
    dependencies: [BaseParagraphPlugin],
    schema: ({ plugins }) => ({
      element: {
        slice: { endMatter: true },
        content: plugins.blockContent({
          default: BaseParagraphPlugin,
          min: 1,
        }),
        properties: {
          ref: property.string({
            required: true,
            validate: isNonBlankRef,
            validationVersion: 1,
          }),
        },
      },
    }),
    formats: ({ defineFormats, schema: { type } }) =>
      defineFormats({
        docx: {
          decode: ({ decodeBlocks, node }) => ({
            children: decodeBlocks(node.children),
            ref: node.ref,
            type,
          }),
          encode: ({ encodeBlocks, node }) => ({
            children: encodeBlocks(),
            kind: 'footnoteDefinition',
            ref: node.ref ?? '',
          }),
          node: 'footnoteDefinition',
        },
        plainText: {
          encode: ({ children, node }) =>
            children ? `[${node.ref}]: ${children}` : `[${node.ref}]:`,
        },
        html: {
          priority: 70,
          match: [
            {
              tag: 'div',
              attributes: { 'data-editor-html-footnote-definition': true },
            },
          ],
          prepareDocument: ({ document }) => {
            const labels = new Map<HTMLElement, string>();
            for (const anchor of document.querySelectorAll(
              'a[data-footnote-ref]'
            )) {
              const target = getGithubFootnote(
                document,
                anchor.getAttribute('href')
              );
              const label = anchor.textContent?.trim();
              if (target && label && !labels.has(target)) {
                labels.set(target, label);
              }
            }
            const used = new Set<string>();
            for (const section of document.querySelectorAll(
              'section[data-footnotes]'
            )) {
              const definitions: HTMLElement[] = [];
              for (const list of [...section.children].filter(
                (child) => child.tagName === 'OL'
              )) {
                [...list.children].forEach((item, position) => {
                  if (item.tagName !== 'LI') return;
                  const label =
                    labels.get(item as HTMLElement) ?? `${position + 1}`;
                  let ref = label;
                  let suffix = 2;
                  while (used.has(ref)) {
                    ref = `${label}-${suffix}`;
                    suffix += 1;
                  }
                  used.add(ref);
                  const definition = document.createElement('div');
                  if (item.id) definition.id = item.id;
                  definition.setAttribute(
                    'data-editor-html-footnote-definition',
                    ref
                  );
                  definition.append(...item.childNodes);
                  definitions.push(definition);
                });
              }
              section.replaceWith(...definitions);
            }
            for (const definition of document.querySelectorAll(
              'div[data-editor-html-footnote-definition]'
            )) {
              if (
                definition.querySelector('[data-editor-footnote-body]') &&
                !definition.querySelector(
                  '[data-editor-html-footnote-chrome="label"]'
                )
              ) {
                definition.removeAttribute(
                  'data-editor-html-footnote-definition'
                );
              }
              for (const chrome of [
                ...definition.querySelectorAll(
                  '[data-footnote-backref], [data-editor-html-footnote-chrome]'
                ),
              ]) {
                const isBackref = chrome.hasAttribute('data-footnote-backref');
                const previous = chrome.previousSibling;
                const next = chrome.nextSibling;

                chrome.remove();

                if (isBackref) {
                  const trailing = classifyTrailingBackref(next);
                  if (trailing) {
                    trimBackrefSeparator(previous);
                    if (trailing === 'final') {
                      trimTrailingBackrefSpace(next);
                    }
                  }
                }
              }
            }
          },
          decode: ({ element, preserve }) => {
            const ref = element.getAttribute(
              'data-editor-html-footnote-definition'
            );
            if (!isNonBlankRef(ref)) return undefined;
            preserve('data-editor-html-footnote-definition');
            return { ref };
          },
          encode: ({
            content,
            document,
            node,
            path,
            preserve,
            registry,
            root = MAIN_ROOT_KEY,
          }) => {
            const anchor = getFootnoteIndex(
              readDocumentRootChildren(document, root) ?? [],
              registry.type(PLUGINS.footnote),
              type,
              root
            ).anchors.get(path.join(','));
            if (!anchor) {
              throw new Error(
                'Footnote definition is missing from the document index.'
              );
            }
            preserve('ref');
            return {
              tag: 'div',
              attributes: {
                'data-editor-html-footnote-definition': node.ref,
                id: anchor.id,
              },
              children: [
                content,
                ...(anchor.target
                  ? [
                      {
                        tag: 'a',
                        attributes: {
                          'data-editor-html-footnote-chrome': '',
                          href: `#${anchor.target}`,
                        },
                        children: [{ text: '↩' }],
                      },
                    ]
                  : []),
              ],
            };
          },
        },
        markdown: {
          node: 'footnoteDefinition',
          decode: ({ decode, marks, isInline, node, registry }) => {
            // `label` keeps the source spelling; `identifier` is normalized.
            const ref = node.label ?? node.identifier;

            if (!isNonBlankRef(ref)) return undefined;

            const paragraphType = getMarkdownParagraphType(registry);
            const blocks = groupMarkdownInlineRuns(
              node.children.length === 0 ? [] : decode(node.children, marks),
              {
                defaultEmpty: true,
                isBlock: (child) => !isInline(child),
                paragraphType,
              }
            );

            return {
              children: blocks,
              ref,
              type,
            };
          },
          encode: ({ encodeFlow, node, preserve }) => {
            preserve('ref');

            return {
              children: encodeFlow(node.children),
              identifier: node.ref,
              type: 'footnoteDefinition',
            };
          },
        },
      }),
  }),
  readFootnoteStaticReuseKey
);

const collectSliceFootnoteRefs = (
  nodes: readonly Descendant[],
  referenceType: string,
  definitionType: string,
  references: Set<string>,
  definitions: Set<string>
) => {
  for (const node of nodes) {
    if (!ElementApi.isElement(node)) continue;
    if (node.type === referenceType && isNonBlankRef(node.ref)) {
      references.add(node.ref);
    } else if (node.type === definitionType && isNonBlankRef(node.ref)) {
      definitions.add(node.ref);
    }
    collectSliceFootnoteRefs(
      node.children,
      referenceType,
      definitionType,
      references,
      definitions
    );
  }
};

const remapSliceFootnoteRefs = (
  nodes: readonly Descendant[],
  referenceType: string,
  definitionType: string,
  remap: ReadonlyMap<string, string>
): readonly Descendant[] => {
  let changed = false;
  const result = nodes.map((node) => {
    if (!ElementApi.isElement(node)) return node;
    const children = remapSliceFootnoteRefs(
      node.children,
      referenceType,
      definitionType,
      remap
    );
    const nextRef =
      (node.type === referenceType || node.type === definitionType) &&
      typeof node.ref === 'string'
        ? remap.get(node.ref)
        : undefined;

    if (children === node.children && nextRef === undefined) return node;
    changed = true;
    return {
      ...node,
      ...(nextRef !== undefined ? { ref: nextRef } : {}),
      children,
    };
  });

  return changed ? result : nodes;
};

const allocateFreshFootnoteRef = (ref: string, taken: Set<string>): string => {
  if (NUMERIC_REF_REGEX.test(ref)) {
    let next = 1;

    while (taken.has(`${next}`)) next += 1;
    taken.add(`${next}`);

    return `${next}`;
  }

  let suffix = 2;

  while (taken.has(`${ref}-${suffix}`)) suffix += 1;
  const fresh = `${ref}-${suffix}`;

  taken.add(fresh);

  return fresh;
};

type FootnoteDefinitionNode = ElementOf<typeof BaseFootnoteDefinitionPlugin>;

type CreateFootnoteDefinitionOptions = {
  focus?: boolean;
  fragment?: readonly Descendant[];
  ref: string;
};

const initialState: FootnotePluginState = {
  numbering: 'literal',
  numberingFormat: 'decimal',
};

/** Enables footnote references and their document-level operations. */
export const BaseFootnotePlugin = withStaticReuseKey(
  definePlugin('footnote', {
    dependencies: [BaseFootnoteDefinitionPlugin],
    initialState,
    formats: ({ defineFormats, schema: { type } }) =>
      defineFormats({
        docx: {
          decode: ({ node }) => ({
            children: [{ text: '' }],
            ref: node.ref,
            type,
          }),
          encode: ({ node }) => ({
            kind: 'footnoteReference',
            ref: node.ref ?? '',
          }),
          node: 'footnoteReference',
        },
        html: {
          priority: 10,
          match: [
            { tag: 'a', attributes: { 'data-editor-html-footnote-ref': true } },
          ],
          prepareDocument: ({ document }) => {
            for (const anchor of document.querySelectorAll(
              'a[data-footnote-ref]'
            )) {
              const href = anchor.getAttribute('href');
              const fragment = href?.slice(href.indexOf('#') + 1);
              if (
                !href?.includes('#') ||
                (!fragment?.startsWith('fn-') &&
                  !fragment?.startsWith('user-content-fn-'))
              ) {
                continue;
              }
              const target = getGithubFootnote(document, href);
              const ref =
                target?.getAttribute('data-editor-html-footnote-definition') ??
                anchor.textContent?.trim();
              if (isNonBlankRef(ref)) {
                anchor.setAttribute('data-editor-html-footnote-ref', ref);
              }
            }
            for (const sup of document.querySelectorAll('sup')) {
              const significant = [...sup.childNodes].filter((child) =>
                child.nodeType === 3
                  ? !!child.textContent?.trim()
                  : child.nodeType === 1 &&
                    !(child as HTMLElement).hasAttribute('data-editor-spacer')
              );
              const anchor = significant[0];
              if (
                significant.length === 1 &&
                anchor?.nodeType === 1 &&
                (anchor as HTMLElement).matches(
                  'a[data-editor-html-footnote-ref]'
                )
              ) {
                sup.replaceWith(anchor);
              }
            }
          },
          decode: ({ element, preserve }) => {
            const ref = element.getAttribute('data-editor-html-footnote-ref');
            if (!isNonBlankRef(ref)) return undefined;
            preserve('data-editor-html-footnote-ref');
            return { children: [{ text: '' }], ref };
          },
          encode: ({
            content,
            document,
            node,
            path,
            preserve,
            registry,
            root = MAIN_ROOT_KEY,
          }) => {
            const anchor = getFootnoteIndex(
              readDocumentRootChildren(document, root) ?? [],
              type,
              registry.type(BaseFootnoteDefinitionPlugin),
              root
            ).anchors.get(path.join(','));
            if (!anchor) {
              throw new Error(
                'Footnote reference is missing from the document index.'
              );
            }
            preserve('ref');
            return {
              tag: 'sup',
              children: [
                {
                  tag: 'a',
                  attributes: {
                    'data-editor-html-footnote-ref': node.ref,
                    ...(anchor.target ? { href: `#${anchor.target}` } : {}),
                    id: anchor.id,
                  },
                  children: [content, { text: `${node.ref}` }],
                },
              ],
            };
          },
        },
        markdown: {
          node: 'footnoteReference',
          decode: ({ node }) => {
            const ref = node.label ?? node.identifier;

            return isNonBlankRef(ref)
              ? { children: [{ text: '' }], ref, type }
              : undefined;
          },
          encode: ({ node, preserve }) => {
            preserve('ref');

            return { identifier: node.ref, type: 'footnoteReference' };
          },
        },
        plainText: {
          encode: ({ node }) => `[${node.ref}]`,
        },
      }),
    read: ({ editor, schema, state, store }) => {
      const definitionType = editor.plugin(BaseFootnoteDefinitionPlugin).schema
        .type;
      const referenceType = schema.type;
      const getRegistry = () => state.index(footnoteContentIndex);
      const getUnfilteredRegistries = () => {
        const root = state.view.root() ?? MAIN_ROOT_KEY;
        const currentChildren = state.children();
        const storedChildren = getStoredRootChildren(editor, root);
        const current = getFootnoteIndex(
          currentChildren,
          referenceType,
          definitionType,
          root
        );

        return storedChildren === currentChildren
          ? [current]
          : [
              current,
              getFootnoteIndex(
                storedChildren,
                referenceType,
                definitionType,
                root
              ),
            ];
      };
      const definitions = ({ ref }: { ref?: string } = {}): Array<
        NodeEntry<FootnoteDefinitionNode>
      > => {
        const current = getRegistry();

        if (ref !== undefined && !isNonBlankRef(ref)) return [];

        return (
          ((ref !== undefined
            ? current.definitionsByRef.get(ref)
            : current.definitions
          )?.slice() as Array<NodeEntry<FootnoteDefinitionNode>> | undefined) ??
          []
        );
      };
      const references = ({
        ref,
      }: {
        ref: string;
      }): Array<NodeEntry<Element & { ref: string }>> =>
        getRegistry().referencesByRef.get(ref)?.slice() ?? [];

      return {
        anchor: ({ path }: { path: Path }) =>
          getRegistry().anchors.get(path.join(',')),
        definition: ({
          ref,
        }: {
          ref: string;
        }): NodeEntry<FootnoteDefinitionNode> | undefined =>
          definitions({ ref })[0],
        definitions,
        refs: () => [...getRegistry().definitionsByRef.keys()],
        isDuplicateDefinition: ({ path }: { path: Path }) => {
          const entry = state.nodes.get(path, {
            match: (node): node is FootnoteDefinitionNode =>
              ElementApi.isElement(node) && node.type === definitionType,
          });

          if (!entry || entry[0].type !== definitionType) return false;

          const { ref } = entry[0];

          if (!ref) return false;

          return definitions({ ref }).some(
            ([, definitionPath], index) =>
              index > 0 && PathApi.equals(definitionPath, path)
          );
        },
        label: ({ ref }: { ref: string }): string | undefined => {
          if (!isNonBlankRef(ref)) return undefined;

          const current = getRegistry();

          if (
            !current.referencesByRef.has(ref) &&
            !current.definitionsByRef.has(ref)
          ) {
            return undefined;
          }

          const numbering = store.get('numbering');

          if (numbering === 'literal') return ref;

          const numberingFormat = store.get('numberingFormat');

          if (numbering === 'page') {
            const pagedOrdinals = getPagedFootnoteOrdinals(editor);

            if (pagedOrdinals !== null) {
              const canonicalDef = current.definitionsByRef.get(ref)?.[0];

              if (canonicalDef && canonicalDef[1].length === 1) {
                const defKey = state.key(canonicalDef[1]);
                const pageOrdinal = defKey
                  ? pagedOrdinals.get(defKey)
                  : undefined;

                if (pageOrdinal !== undefined) {
                  return formatFootnoteOrdinal(pageOrdinal, numberingFormat);
                }
              }

              return ref;
            }
          }

          const ordinal = current.ordinalsByRef.get(ref);

          return ordinal !== undefined
            ? formatFootnoteOrdinal(ordinal, numberingFormat)
            : ref;
        },
        nextRef: () => {
          const used = new Set<number>();

          for (const registry of getUnfilteredRegistries()) {
            for (const [footnote] of registry.footnotes) {
              if (footnote.ref && NUMERIC_REF_REGEX.test(footnote.ref)) {
                used.add(Number.parseInt(footnote.ref, 10));
              }
            }
          }

          let next = 1;

          while (used.has(next)) next += 1;

          return `${next}`;
        },
        references,
      };
    },
    component: 'sup',
    schema: {
      element: {
        properties: {
          ref: property.string({
            required: true,
            validate: isNonBlankRef,
            validationVersion: 1,
          }),
        },
        type: 'footnoteReference',
        void: 'inline',
      },
    },
  }).extend(({ editor, plugin, schema: { type } }) => ({
    contributions: [
      paginationFlowSource.of(footnotePageFlowIndex),
      endMatterPartition.of(({ endMatter, groups }) => {
        const definitionType = editor.plugin(BaseFootnoteDefinitionPlugin)
          .schema.type;
        const definitions = endMatter.filter(
          (node): node is FootnoteNode =>
            ElementApi.isElement(node) &&
            node.type === definitionType &&
            isNonBlankRef(node.ref)
        );

        if (definitions.length === 0) return undefined;

        const expandTransitiveRefs = (refs: Set<string>) => {
          let grew = true;

          while (grew) {
            grew = false;
            for (const definition of definitions) {
              if (!refs.has(definition.ref)) continue;
              const before = refs.size;

              collectSliceFootnoteRefs(
                definition.children,
                type,
                definitionType,
                refs,
                new Set()
              );
              if (refs.size > before) grew = true;
            }
          }
        };

        const groupRefs = groups.map((nodes) => {
          const refs = new Set<string>();

          collectSliceFootnoteRefs(
            nodes,
            type,
            definitionType,
            refs,
            new Set()
          );
          expandTransitiveRefs(refs);

          return refs;
        });

        return groupRefs.map((refs) =>
          definitions.filter((definition) => refs.has(definition.ref))
        );
      }),
    ],
    readMiddleware: ({ around }) => [
      around(editorReads.slice.landing, ({ input, next, state }) => {
        const landed = next();

        if (input.intent !== 'copy') return landed;

        const definitionType = editor.plugin(BaseFootnoteDefinitionPlugin)
          .schema.type;
        const sliceRefs = new Set<string>();
        const sliceDefs = new Set<string>();

        collectSliceFootnoteRefs(
          landed.slice.content,
          type,
          definitionType,
          sliceRefs,
          sliceDefs
        );

        const pairedRefs = [...sliceRefs].filter((ref) => sliceDefs.has(ref));

        if (pairedRefs.length === 0) return landed;

        const root = input.target.root ?? state.view.root() ?? MAIN_ROOT_KEY;
        const currentChildren =
          root === MAIN_ROOT_KEY ? state.children() : state.root(root);
        const storedChildren = getStoredRootChildren(editor, root);
        const usedRefs = new Set<string>();
        const collectUsed = (children: readonly Descendant[]) => {
          const index = getFootnoteIndex(children, type, definitionType, root);

          for (const ref of index.definitionsByRef.keys()) usedRefs.add(ref);
          for (const ref of index.referencesByRef.keys()) usedRefs.add(ref);
        };

        collectUsed(currentChildren);
        if (storedChildren !== currentChildren) {
          collectUsed(storedChildren);
        }

        const colliding = pairedRefs.filter((ref) => usedRefs.has(ref));

        if (colliding.length === 0) return landed;

        const taken = new Set<string>([
          ...usedRefs,
          ...sliceRefs,
          ...sliceDefs,
        ]);
        const remap = new Map<string, string>();

        for (const ref of colliding) {
          remap.set(ref, allocateFreshFootnoteRef(ref, taken));
        }

        const rewrite = (targetSlice: typeof landed.slice) => {
          const content = remapSliceFootnoteRefs(
            targetSlice.content,
            type,
            definitionType,
            remap
          );

          return content === targetSlice.content
            ? targetSlice
            : ContentSlice.withContent(targetSlice, content, {
                open: 'preserve',
              });
        };

        return {
          ...landed,
          slice: rewrite(landed.slice),
          ...(landed.replaceEmpty
            ? {
                replaceEmpty: {
                  ...landed.replaceEmpty,
                  slice: rewrite(landed.replaceEmpty.slice),
                },
              }
            : {}),
        };
      }),
    ],
    update: ({ editor: updateEditor, tx }) => {
      const definitionType = editor.plugin(BaseFootnoteDefinitionPlugin).schema
        .type;
      const normalizeDuplicateDefinition = ({
        path,
        ref,
      }: {
        ref?: string;
        path: Path;
      }) => {
        const entry = tx.nodes.get(path, {
          match: (node): node is FootnoteDefinitionNode =>
            ElementApi.isElement(node) && node.type === definitionType,
        });

        if (!entry || entry[0].type !== definitionType) return false;
        if (!entry[0].ref) return false;
        if (!tx.plugin(plugin).isDuplicateDefinition({ path })) {
          return false;
        }

        if (ref !== undefined && !isNonBlankRef(ref)) {
          throw new TypeError('Footnote ref must be a non-empty string.');
        }

        const nextRef = ref ?? tx.plugin(plugin).nextRef();

        if (nextRef === entry[0].ref) return false;

        const root = tx.view.root() ?? MAIN_ROOT_KEY;
        const currentChildren = tx.children();
        const storedChildren = getStoredRootChildren(editor, root);
        const hasRefCollision = (children: readonly Descendant[]) => {
          const unfiltered = getFootnoteIndex(
            children,
            type,
            definitionType,
            root
          );

          return (
            unfiltered.definitionsByRef.has(nextRef) ||
            unfiltered.referencesByRef.has(nextRef)
          );
        };

        if (
          hasRefCollision(currentChildren) ||
          (storedChildren !== currentChildren &&
            hasRefCollision(storedChildren))
        ) {
          return false;
        }

        tx.nodes.set({ ref: nextRef }, { at: path });

        return nextRef;
      };
      const selectDefinition = ({ ref }: { ref: string }): boolean => {
        const target = getFootnoteTarget(
          tx,
          tx.plugin(plugin).definition({ ref })?.[1],
          'definition'
        );

        if (!target) return false;

        const { point } = target;
        tx.selection.set({ anchor: point, focus: point });

        return true;
      };
      const selectReference = ({
        ref,
        index = 0,
      }: {
        ref: string;
        index?: number;
      }): boolean => {
        const target = getFootnoteTarget(
          tx,
          tx.plugin(plugin).references({ ref })[index]?.[1],
          'reference'
        );

        if (!target) return false;

        const { point } = target;
        tx.selection.set({ anchor: point, focus: point });

        return true;
      };
      const getEndMatterInsertIndex = (node: Element) => {
        const trailingBlock = getCompiledPlatePlugin(
          editor,
          PLUGINS.trailingBlock
        )
          ? editor.plugin(TrailingBlockPlugin).store.get()
          : null;
        const trailingType = trailingBlock
          ? resolveTrailingBlockType(editor, trailingBlock.type)
          : undefined;
        const trailingTypes = trailingType ? [trailingType] : undefined;

        const schemaApi = tx.schema as unknown as InternalEditorSchemaApi;
        const root = tx.view.root() ?? MAIN_ROOT_KEY;
        const children = tx.children();
        const trailing = schemaApi.tryCreateDefaultChild({
          at: [children.length],
          root: root === MAIN_ROOT_KEY ? undefined : root,
        });
        const acceptedTypes = new Set<string>(trailingTypes);

        if (NodeApi.isElement(trailing)) acceptedTypes.add(trailing.type);

        const holdsNoContent = (element: Element): boolean =>
          element.children.every((child) => {
            if (NodeApi.isText(child)) return child.text === '';
            const childBehavior = schemaApi.getElementBehavior(child);

            return (
              !childBehavior.void &&
              !childBehavior.atom &&
              !childBehavior.object &&
              Object.keys(schemaApi.getElementContentRoots(child)).length ===
                0 &&
              holdsNoContent(child)
            );
          });

        let boundary = children.length;

        while (boundary > 1) {
          const candidate = children[boundary - 1];
          const behavior = NodeApi.isElement(candidate)
            ? schemaApi.getElementBehavior(candidate)
            : null;

          if (
            !NodeApi.isElement(candidate) ||
            !behavior ||
            behavior.void ||
            behavior.atom ||
            behavior.object ||
            !acceptedTypes.has(candidate.type) ||
            !holdsNoContent(candidate) ||
            !schemaApi.canPlaceAt(null, children, [node], boundary - 1, {
              removing: [],
              root,
            })
          ) {
            break;
          }
          boundary -= 1;
        }

        return boundary;
      };
      const createDefinition = ({
        focus = true,
        fragment,
        ref,
      }: CreateFootnoteDefinitionOptions) => {
        if (!isNonBlankRef(ref)) {
          throw new TypeError('Footnote ref must be a non-empty string.');
        }

        const existingDefinition = tx.plugin(plugin).definition({
          ref,
        });

        if (existingDefinition) {
          if (focus) selectDefinition({ ref });

          return existingDefinition[1];
        }

        const paragraphType = editor.plugin(BaseParagraphPlugin).schema.type;
        const clonedFragment = fragment ? cloneEditorJsonValue(fragment) : [];
        const children: Element[] = [];
        let inlineChildren: Descendant[] = [];
        const flushInlineChildren = () => {
          if (inlineChildren.length === 0) return;

          children.push({
            children: inlineChildren,
            type: paragraphType,
          });
          inlineChildren = [];
        };
        const dissolveNestedDefinitions = (node: Descendant): Descendant[] => {
          if (!ElementApi.isElement(node)) return [node];
          if (node.type === definitionType) {
            return node.children.flatMap(dissolveNestedDefinitions);
          }

          return [
            {
              ...node,
              children: node.children.flatMap(dissolveNestedDefinitions),
            },
          ];
        };
        const appendFragmentNodes = (nodes: readonly Descendant[]) => {
          for (const child of nodes.flatMap(dissolveNestedDefinitions)) {
            if (ElementApi.isElement(child) && tx.schema.isBlock(child)) {
              flushInlineChildren();
              children.push(child);
            } else {
              inlineChildren.push(child);
            }
          }
        };

        appendFragmentNodes(clonedFragment);
        flushInlineChildren();

        if (children.length === 0) {
          children.push({ children: [{ text: '' }], type: paragraphType });
        }

        const definitionNode = {
          ...tx.schema.create(definitionType, { ref }),
          children,
        };
        const path = [getEndMatterInsertIndex(definitionNode)];

        tx.nodes.insert(definitionNode, { at: path });

        if (focus) selectDefinition({ ref });

        return path;
      };
      const insert = (
        {
          focusDefinition: shouldFocusDefinition = true,
          ref,
        }: {
          focusDefinition?: boolean;
          ref?: string;
        } = {},
        options: NodeInsertOptions = {}
      ) => {
        const selection = tx.selection();

        if (!selection && options.at === undefined) return;

        if (ref !== undefined && !isNonBlankRef(ref)) {
          throw new TypeError('Footnote ref must be a non-empty string.');
        }

        const nextRef = ref ?? tx.plugin(plugin).nextRef();
        const explicitRange =
          options.at !== undefined && RangeApi.isRange(options.at)
            ? options.at
            : undefined;
        const targetRange =
          explicitRange ??
          (options.at === undefined ? (selection ?? undefined) : undefined);
        const isExpandedTarget = Boolean(
          targetRange && RangeApi.isExpanded(targetRange)
        );
        const existingDefinition = tx.plugin(plugin).definition({
          ref: nextRef,
        });

        let insertOptions = options;
        let fragment: Descendant[] | undefined;
        const preservedDefinitions: Array<{
          key: NodeKey | undefined;
          node: FootnoteDefinitionNode;
        }> = [];

        if (isExpandedTarget && targetRange) {
          if (existingDefinition) {
            insertOptions = {
              ...options,
              at: RangeApi.end(targetRange),
              ...(options.at === undefined && options.select === undefined
                ? { select: true }
                : {}),
            };
          } else {
            const [rangeStart, rangeEnd] = RangeApi.edges(targetRange);
            const firstRootIndex = rangeStart.path[0] ?? 0;
            const lastRootIndex = rangeEnd.path[0] ?? firstRootIndex;
            const completeIndices = new Set<number>();
            const rootChildren = tx.children();

            for (
              let rootIndex = firstRootIndex + 1;
              rootIndex <= lastRootIndex;
              rootIndex++
            ) {
              const child = rootChildren[rootIndex];
              if (
                !child ||
                !ElementApi.isElement(child) ||
                child.type !== definitionType
              ) {
                continue;
              }
              const defStart = tx.points.start([rootIndex]);
              const defEnd = tx.points.end([rootIndex]);
              if (
                defStart &&
                defEnd &&
                PointApi.compare(rangeStart, defStart) <= 0 &&
                PointApi.compare(rangeEnd, defEnd) >= 0
              ) {
                completeIndices.add(rootIndex);
                preservedDefinitions.push({
                  key: tx.key([rootIndex]) ?? undefined,
                  node: cloneEditorJsonValue(child) as FootnoteDefinitionNode,
                });
              }
            }

            const endMatterBoundary = getEndMatterInsertIndex(
              tx.schema.create(definitionType, { ref: nextRef })
            );
            let trailingStart =
              lastRootIndex >= endMatterBoundary &&
              completeIndices.has(endMatterBoundary - 1)
                ? endMatterBoundary
                : lastRootIndex + 1;

            while (
              trailingStart > firstRootIndex + 1 &&
              completeIndices.has(trailingStart - 1)
            ) {
              trailingStart -= 1;
            }

            const rawFragment = tx.fragment({ at: targetRange });
            const flowFragment: Descendant[] = [];

            rawFragment.forEach((node, index) => {
              const rootIndex = firstRootIndex + index;
              if (
                rootIndex >= trailingStart ||
                completeIndices.has(rootIndex)
              ) {
                return;
              }
              flowFragment.push(node);
            });
            fragment = flowFragment;

            if (trailingStart <= lastRootIndex) {
              const clampedEnd = tx.points.end([trailingStart - 1]);

              if (clampedEnd && PointApi.compare(rangeStart, clampedEnd) <= 0) {
                insertOptions = {
                  ...options,
                  at: { anchor: rangeStart, focus: clampedEnd },
                  ...(options.at === undefined && options.select === undefined
                    ? { select: true }
                    : {}),
                };
              }
            }
          }
        }

        tx.nodes.insert(
          tx.schema.create(type, { ref: nextRef }),
          insertOptions
        );

        const caretInReference =
          options.at === undefined || options.select ? tx.selection() : null;
        const referencePath =
          caretInReference && PathApi.parent(caretInReference.anchor.path);
        const referenceKey = referencePath ? tx.key(referencePath) : undefined;
        const survivingDuplicateKeyByRef = new Map<string, NodeKey>();

        if (preservedDefinitions.length > 0) {
          tx.children().forEach((child, index) => {
            if (!ElementApi.isElement(child) || child.type !== definitionType) {
              return;
            }
            const childRef = (child as FootnoteDefinitionNode).ref;
            if (survivingDuplicateKeyByRef.has(childRef)) return;
            const key = tx.key([index]);
            if (key) survivingDuplicateKeyByRef.set(childRef, key);
          });
        }

        for (const preserved of preservedDefinitions) {
          const stillPresent = preserved.key
            ? Boolean(tx.nodes.path(preserved.key))
            : false;

          if (!stillPresent) {
            const survivingKey = survivingDuplicateKeyByRef.get(
              preserved.node.ref
            );
            const survivingPath = survivingKey
              ? tx.nodes.path(survivingKey)
              : undefined;
            const targetIndex = survivingPath
              ? survivingPath[0]
              : getEndMatterInsertIndex(preserved.node);

            tx.nodes.insert(preserved.node, {
              at: [targetIndex],
            });
          }
        }

        createDefinition({
          focus: shouldFocusDefinition,
          fragment,
          ref: nextRef,
        });

        const finalReferencePath =
          (referenceKey ? tx.nodes.path(referenceKey) : undefined) ??
          referencePath;
        const reference =
          finalReferencePath && tx.nodes.get(finalReferencePath)?.[0];

        if (
          shouldFocusDefinition ||
          !finalReferencePath ||
          !ElementApi.isElement(reference) ||
          reference.type !== type
        ) {
          return;
        }

        selectAfterInline(tx, finalReferencePath);
      };

      const renumber = (options?: RenumberFootnotesOptions): boolean => {
        if (!options?.allowSynced && getCompiledPlatePlugin(editor, 'sync')) {
          return false;
        }

        const authored = readAuthoredView(updateEditor);

        if (
          isProposeOnlyView(updateEditor) ||
          (authored !== undefined &&
            ('preview' in authored || authored.intent === 'propose'))
        ) {
          return false;
        }

        const root = tx.view.root() ?? MAIN_ROOT_KEY;
        const rootVetoes = getPluginContributions(editor, nonWritableRoot);

        if (rootVetoes.some((isLocked) => isLocked(root, editor))) {
          return false;
        }

        const live = tx.index(footnoteContentIndex);

        if (live.footnotes.length === 0) return false;

        const pinnedRefs = new Set<string>();
        const takenRefs = new Set<string>();
        const livePaths = new Set(
          live.footnotes.map(([, path]) => path.join(','))
        );

        const markNonContentRefs = (children: readonly Descendant[]) => {
          const unfiltered = getFootnoteIndex(
            children,
            type,
            definitionType,
            root
          );

          for (const [node, path] of unfiltered.footnotes) {
            if (!node.ref) continue;
            if (!livePaths.has(path.join(','))) {
              pinnedRefs.add(node.ref);
              takenRefs.add(node.ref);
            }
          }
        };

        const currentChildren = tx.children();
        const storedChildren = getStoredRootChildren(editor, root);

        markNonContentRefs(currentChildren);
        if (storedChildren !== currentChildren) {
          markNonContentRefs(storedChildren);
        }

        if (options?.preserveNamed === true) {
          for (const ref of live.ordinalsByRef.keys()) {
            if (!NUMERIC_REF_REGEX.test(ref)) {
              pinnedRefs.add(ref);
              takenRefs.add(ref);
            }
          }
        }

        const writeVetoes = getPluginContributions(editor, nodeWriteVeto);
        const isWriteVetoed = (node: Element, path: Path) =>
          writeVetoes.length > 0 &&
          updateEditor.read((state) =>
            writeVetoes.some((veto) =>
              veto({ kind: 'wrap', node, path, root }, state)
            )
          );

        if (writeVetoes.length > 0) {
          for (const [node, path] of live.footnotes) {
            if (!node.ref || pinnedRefs.has(node.ref)) continue;
            if (isWriteVetoed(node, path)) {
              pinnedRefs.add(node.ref);
              takenRefs.add(node.ref);
            }
          }
        }

        const remap = new Map<string, string>();
        let nextNumeric = 1;

        for (const ref of live.ordinalsByRef.keys()) {
          if (pinnedRefs.has(ref)) continue;
          while (takenRefs.has(String(nextNumeric))) nextNumeric += 1;
          const nextRef = String(nextNumeric);

          takenRefs.add(nextRef);
          nextNumeric += 1;
          if (nextRef !== ref) {
            remap.set(ref, nextRef);
          }
        }

        let changed = false;

        if (remap.size > 0) {
          for (const [node, path] of live.footnotes) {
            const nextRef = remap.get(node.ref);

            if (nextRef !== undefined && nextRef !== node.ref) {
              tx.nodes.set({ ref: nextRef }, { at: path });
              changed = true;
            }
          }
        }

        if (options?.reorderDefinitions === true) {
          const rankByOrigRef = new Map<string, number>();
          let rank = 0;

          for (const ref of live.ordinalsByRef.keys()) {
            rankByOrigRef.set(ref, rank);
            rank += 1;
          }

          const refsWithNestedDef = new Set<string>();

          for (const [ref, entries] of live.definitionsByRef) {
            if (entries.some(([, path]) => path.length > 1)) {
              refsWithNestedDef.add(ref);
            }
          }

          const seenCanonicalRootRef = new Set<string>();
          const movableSlots: number[] = [];
          const movableEntries: Array<{
            isDuplicate: boolean;
            key: NodeKey;
            origIndex: number;
            rank: number;
          }> = [];

          for (const [node, path] of live.definitions) {
            if (path.length !== 1 || !node.ref) continue;
            const origIndex = path[0];
            const isDuplicate = seenCanonicalRootRef.has(node.ref);

            seenCanonicalRootRef.add(node.ref);
            if (refsWithNestedDef.has(node.ref)) continue;

            const isLocked = isWriteVetoed(node, path);

            if (isLocked) continue;

            const key = tx.key(path);

            if (!key) continue;

            movableSlots.push(origIndex);
            movableEntries.push({
              isDuplicate,
              key,
              origIndex,
              rank: rankByOrigRef.get(node.ref) ?? Number.MAX_SAFE_INTEGER,
            });
          }

          if (movableEntries.length > 1) {
            const sorted = movableEntries
              .slice()
              .sort(
                (left, right) =>
                  left.rank - right.rank ||
                  Number(left.isDuplicate) - Number(right.isDuplicate) ||
                  left.origIndex - right.origIndex
              );
            const alreadySorted = sorted.every(
              (entry, index) => entry.key === movableEntries[index].key
            );

            if (!alreadySorted) {
              for (let i = 0; i < movableSlots.length; i += 1) {
                const targetIndex = movableSlots[i];
                const desiredKey = sorted[i].key;
                const currentPath = tx.nodes.path(desiredKey);

                if (!currentPath || currentPath[0] === targetIndex) continue;

                const currentIndex = currentPath[0];

                tx.nodes.move({ at: [currentIndex], to: [targetIndex] });
                if (currentIndex > targetIndex + 1) {
                  tx.nodes.move({
                    at: [targetIndex + 1],
                    to: [currentIndex],
                  });
                }
                changed = true;
              }
            }
          }
        }

        return changed;
      };

      return {
        createDefinition: txLocate(false, createDefinition),
        insert: txLocate(locateAt(1), insert),
        normalizeDuplicateDefinition: txLocate(
          locateAt(0, 'path'),
          normalizeDuplicateDefinition
        ),
        renumber: txLocate(false, renumber),
        selectDefinition: txSelection(selectDefinition),
        selectReference: txSelection(selectReference),
      };
    },
  })),
  readFootnoteStaticReuseKey
);
