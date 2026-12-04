import {
  type DefinitionOf,
  type Descendant,
  type EditorDocumentValue,
  type Element,
  type ElementOf,
  type NodeInsertOptions,
  type Path,
  type Text,
  definePlugin,
  ElementApi,
  locateAt,
  PathApi,
  PLUGINS,
  property,
  TextApi,
  txLocate,
} from '../../../core';
import {
  getCaretInline,
  selectAfterInline,
} from '../../../internal/plugin/inlineInsertion';

const REFERENCE_URL_PREFIX = 'ref:';
const MAIN_ROOT_KEY = 'main';
const AUTHORED_MARKS_KEY = 'authored';

const isValidReferenceString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && !value.includes('\0');

const normalizeReferenceQuote = (value: string): string =>
  value.replace(/\r\n?/g, '\n');

const normalizeWhitespace = (value: string): string =>
  value.replace(/\s+/g, ' ').trim();

const encodeUriComponentSafe = (value: string): string => {
  let encoded = '';

  for (const character of value) {
    const code = character.charCodeAt(0);

    if (character.length === 1 && code >= 0xd8_00 && code <= 0xdf_ff) {
      encoded += [
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      ]
        .map((byte) => `%${byte.toString(16).toUpperCase()}`)
        .join('');
    } else {
      encoded += encodeURIComponent(character)
        .replace(/\(/g, '%28')
        .replace(/\)/g, '%29');
    }
  }

  return encoded;
};

const HEX_PAIR = /^[0-9A-Fa-f]{2}$/;

const decodeUriComponentSafe = (value: string): string | null => {
  const bytes: number[] = [];

  for (let index = 0; index < value.length; index += 1) {
    const ch = value[index];

    if (ch === '%') {
      const hex = value.slice(index + 1, index + 3);
      if (!HEX_PAIR.test(hex)) return null;
      bytes.push(Number.parseInt(hex, 16));
      index += 2;
      continue;
    }

    const code = value.charCodeAt(index);
    if (code <= 0x7f) {
      bytes.push(code);
    } else if (code >= 0xd8_00 && code <= 0xdb_ff && index + 1 < value.length) {
      const low = value.charCodeAt(index + 1);
      if (low >= 0xdc_00 && low <= 0xdf_ff) {
        const cp = ((code - 0xd8_00) << 10) + (low - 0xdc_00) + 0x1_00_00;
        bytes.push(
          0xf0 | (cp >> 18),
          0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f),
          0x80 | (cp & 0x3f)
        );
        index += 1;
      } else {
        bytes.push(
          0xe0 | (code >> 12),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f)
        );
      }
    } else if (code <= 0x7_ff) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    }
  }

  let out = '';
  let i = 0;

  while (i < bytes.length) {
    const b0 = bytes[i];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i += 1;
    } else if ((b0 & 0xe0) === 0xc0 && i + 1 < bytes.length) {
      const b1 = bytes[i + 1];
      if ((b1 & 0xc0) !== 0x80) return null;
      const cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
      if (cp < 0x80) return null;
      out += String.fromCharCode(cp);
      i += 2;
    } else if ((b0 & 0xf0) === 0xe0 && i + 2 < bytes.length) {
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) return null;
      const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
      if (cp < 0x8_00) return null;
      out += String.fromCharCode(cp);
      i += 3;
    } else if ((b0 & 0xf8) === 0xf0 && i + 3 < bytes.length) {
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const b3 = bytes[i + 3];
      if (
        (b1 & 0xc0) !== 0x80 ||
        (b2 & 0xc0) !== 0x80 ||
        (b3 & 0xc0) !== 0x80
      ) {
        return null;
      }
      const cp =
        ((b0 & 0x07) << 18) |
        ((b1 & 0x3f) << 12) |
        ((b2 & 0x3f) << 6) |
        (b3 & 0x3f);
      if (cp < 0x1_00_00 || cp > 0x10_ff_ff) return null;
      out += String.fromCodePoint(cp);
      i += 4;
    } else {
      return null;
    }
  }

  return out;
};

const getLeafMarkEntries = (leaf: Text) =>
  Object.entries(leaf).filter(
    ([key, value]) => key !== 'text' && value !== undefined
  );

/** Markdown output dialect for `BaseReferencePlugin` (`'ref'` links or native `[[wikilink]]`/`![[embed]]`). */
export type ReferenceMarkdownFormat = 'ref' | 'wikilink';

/** Plugin configuration state for `BaseReferencePlugin`. */
export type ReferencePluginState = Readonly<{
  /** Serialization syntax for Markdown export (`'ref'` default, or `'wikilink'`). Parse always accepts both. */
  markdownFormat: ReferenceMarkdownFormat;
}>;

/** Input payload for inserting an inline cross-document reference or citation. */
export type ReferenceInsertInput = Readonly<{
  /** Explicit display override that remains stable when the target document is renamed. */
  alias?: string;
  /** Optional target block or clause element ID inside the target document. */
  blockId?: string;
  /** True when the reference represents an inline/block transclusion embed (`![[...]]`). */
  embed?: boolean;
  /** Optional target heading anchor inside the target document (`[[Note#Heading]]`). */
  heading?: string;
  /** Offline and export fallback title snapshot; yields to live target title on rename. */
  label?: string;
  /** Optional pinned verbatim quote used for citation drift detection. */
  quote?: string;
  /** Stable target document or source identifier. */
  ref: string;
  /** Optional opaque app or content revision token pinned alongside the citation. */
  revision?: string;
  /** Optional target named root for whole-tab references. */
  root?: string;
}>;

/** Options for inserting a reference node through `BaseReferencePlugin`. */
export type ReferenceInsertOptions = NodeInsertOptions & {
  /**
   * Insert a trailing space when inserting at the current selection at the end
   * of a block.
   */
  trailingSpace?: boolean;
};

/** Extracted outgoing reference occurrence from a detached `EditorDocumentValue`. */
export type ExtractedDocumentReference = Readonly<{
  /** Explicit display override when authored on the node. */
  alias?: string;
  /** Target block element ID when pinned to a specific block or clause. */
  blockId?: string;
  /** True when this reference is a transclusion embed (`![[...]]`). */
  embed?: boolean;
  /** Target heading anchor when authored on the node (`[[Note#Heading]]`). */
  heading?: string;
  /** Fallback display title snapshot stored on the node. */
  label?: string;
  /** Path of the reference node within `sourceRoot`. */
  path: Path;
  /** Pinned verbatim quote when present on the node. */
  quote?: string;
  /** Stable target document or source identifier. */
  ref: string;
  /** Opaque pinned revision token when present on the node. */
  revision?: string;
  /** Target named root when addressing a whole tab. */
  root?: string;
  /** Persisted ID of the enclosing block containing this reference, if present. */
  sourceBlockId?: string;
  /** Root name (`'main'` or named root) where this reference occurs. */
  sourceRoot: string;
}>;

/** Options for `extractDocumentReferences`. */
export type ExtractDocumentReferencesOptions = Readonly<{
  /** Include references inside authored-deleted nodes when `true`. Defaults to `false`. */
  includeDeleted?: boolean;
  /** Additional custom inline element types to treat as inline when resolving enclosing blocks. */
  inlineTypes?: Iterable<string>;
  /** Custom persisted element type name when `BaseReferencePlugin` was configured with a different type. */
  type?: string;
}>;

/** Resolved target document or text input passed to `evaluateReferenceDrift`. */
export type ReferenceDriftTarget = Readonly<{
  /** Target document value (accepted or viewer-redacted). */
  document?: EditorDocumentValue;
  /** Additional custom inline element types to treat as inline when extracting target block text. */
  inlineTypes?: Iterable<string>;
  /** Pre-extracted visible target text; overrides text extraction from `document` when provided. */
  liveText?: string;
  /** Set `true` when redaction hid part of the target so drift cannot be truthfully asserted. */
  partialVisibility?: boolean;
  /** Current opaque app or content revision token of the target. */
  revision?: string;
}>;

/** Discriminated drift evaluation result returned by `evaluateReferenceDrift`. */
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

/**
 * Stateless inline markable-void primitive unifying rename-safe wikilinks,
 * block references, hover-transclusion anchors, and version-pinned citations.
 */
export const BaseReferencePlugin = definePlugin(PLUGINS.reference, {
  initialState: {
    markdownFormat: 'ref',
  },
  schema: {
    element: {
      properties: {
        alias: property.string({
          validate: isValidReferenceString,
          validationVersion: 1,
        }),
        // External target document block ID: intentionally omits intra-doc
        // `references: { key: 'id' }` so local paste ID renewal preserves it.
        blockId: property.string({
          validate: isValidReferenceString,
          validationVersion: 1,
        }),
        embed: property.boolean(),
        heading: property.string({
          validate: isValidReferenceString,
          validationVersion: 1,
        }),
        label: property.string({
          validate: isValidReferenceString,
          validationVersion: 1,
        }),
        quote: property.string({
          validate: isValidReferenceString,
          validationVersion: 1,
        }),
        ref: property.string({
          required: true,
          validate: isValidReferenceString,
          validationVersion: 1,
        }),
        revision: property.string({
          validate: isValidReferenceString,
          validationVersion: 1,
        }),
        root: property.string({
          validate: isValidReferenceString,
          validationVersion: 1,
        }),
      },
      void: 'markable-inline',
    },
  },
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        encode: ({ node }) => ({
          kind: 'text',
          text: node.alias ?? node.label ?? node.ref,
        }),
      },
      plainText: {
        encode: ({ node }) => node.alias ?? node.label ?? node.ref,
      },
      html: {
        decode: ({ element, preserve }) => {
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
          const label = element.getAttribute(
            'data-editor-html-reference-label'
          );
          const alias = element.getAttribute(
            'data-editor-html-reference-alias'
          );
          const revision = element.getAttribute(
            'data-editor-html-reference-revision'
          );
          const rawQuote = element.getAttribute(
            'data-editor-html-reference-quote'
          );
          const quote =
            rawQuote === null ? null : normalizeReferenceQuote(rawQuote);

          preserve(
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

          const decodedNode: {
            alias?: string;
            blockId?: string;
            children: [{ text: string }];
            embed?: boolean;
            heading?: string;
            label?: string;
            quote?: string;
            ref: string;
            revision?: string;
            root?: string;
          } = {
            children: [{ text: '' }],
            ref,
          };

          if (isValidReferenceString(alias)) decodedNode.alias = alias;
          if (isValidReferenceString(blockId)) decodedNode.blockId = blockId;
          if (embedAttr === 'true' || embedAttr === '1') {
            decodedNode.embed = true;
          }
          if (isValidReferenceString(heading)) decodedNode.heading = heading;
          if (isValidReferenceString(label)) decodedNode.label = label;
          if (isValidReferenceString(quote)) decodedNode.quote = quote;
          if (isValidReferenceString(revision)) decodedNode.revision = revision;
          if (isValidReferenceString(root)) decodedNode.root = root;

          return decodedNode;
        },
        encode: ({ content, node, preserve }) => {
          preserve(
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
            attributes: {
              'data-editor-html-reference': true,
              'data-editor-html-reference-alias': node.alias,
              'data-editor-html-reference-block-id': node.blockId,
              'data-editor-html-reference-embed': node.embed
                ? 'true'
                : undefined,
              'data-editor-html-reference-heading': node.heading,
              'data-editor-html-reference-label': node.label,
              'data-editor-html-reference-quote':
                node.quote === undefined
                  ? undefined
                  : normalizeReferenceQuote(node.quote),
              'data-editor-html-reference-ref': node.ref,
              'data-editor-html-reference-revision': node.revision,
              'data-editor-html-reference-root': node.root,
            },
            children: [content, { text: display }],
            tag: 'span',
          };
        },
        match: [
          { attributes: { 'data-editor-html-reference': true }, tag: 'span' },
        ],
        // Priority 15 stays distinct from BaseInlineEquationPlugin (11), BaseEquationPlugin (12), and copied inline codecs.
        priority: 15,
      },
      markdown: [
        {
          // Priority 11 stays distinct from BaseMentionPlugin (10) and BaseLinkPlugin (0).
          node: 'link',
          priority: 11,
          decode: ({ decode, marks, node, report }) => {
            if (!node.url.startsWith(REFERENCE_URL_PREFIX)) return undefined;

            const rest = node.url.slice(REFERENCE_URL_PREFIX.length);
            const hashIndex = rest.indexOf('#');
            const beforeHash =
              hashIndex === -1 ? rest : rest.slice(0, hashIndex);
            const rawFragment =
              hashIndex === -1 ? undefined : rest.slice(hashIndex + 1);
            const queryIndex = beforeHash.indexOf('?');
            const rawRef =
              queryIndex === -1 ? beforeHash : beforeHash.slice(0, queryIndex);
            const rawQuery =
              queryIndex === -1 ? undefined : beforeHash.slice(queryIndex + 1);

            const ref = decodeUriComponentSafe(rawRef);
            if (ref === null || !isValidReferenceString(ref)) return undefined;

            let blockId: string | undefined;
            if (rawFragment !== undefined && rawFragment.length > 0) {
              const decodedFragment = decodeUriComponentSafe(rawFragment);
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
                const key = decodeUriComponentSafe(rawKey);
                const val = decodeUriComponentSafe(rawVal);

                if (key === null || val === null) return undefined;

                switch (key) {
                  case 'root': {
                    if (isValidReferenceString(val)) root = val;
                    break;
                  }
                  case 'rev': {
                    if (isValidReferenceString(val)) revision = val;
                    break;
                  }
                  case 'label': {
                    if (isValidReferenceString(val)) queryLabel = val;
                    break;
                  }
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
                  case 'quote': {
                    const normalized = normalizeReferenceQuote(val);
                    if (isValidReferenceString(normalized)) {
                      queryQuote = normalized;
                    }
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
            ) => {
              const result: {
                alias?: string;
                blockId?: string;
                children: [Text];
                embed?: boolean;
                heading?: string;
                label?: string;
                quote?: string;
                ref: string;
                revision?: string;
                root?: string;
                type: typeof type;
              } = {
                children: [{ ...leaf, text: '' }],
                ref,
                type,
              };

              if (resolvedAlias) result.alias = resolvedAlias;
              if (blockId) result.blockId = blockId;
              if (embed) result.embed = true;
              if (heading) result.heading = heading;
              if (resolvedLabel) result.label = resolvedLabel;
              if (quote) result.quote = quote;
              if (revision) result.revision = revision;
              if (root) result.root = root;

              return result;
            };

            if (node.children.length === 0) {
              return buildDecodedMarkdownNode(marks, undefined, queryLabel);
            }

            const decoded = decode(node.children, marks);
            const leaves: Text[] = [];
            let hasNonText = false;

            for (const child of decoded) {
              if (TextApi.isText(child)) {
                leaves.push(child);
              } else {
                hasNonText = true;
              }
            }

            if (hasNonText) {
              report({
                action: 'dropped',
                kind: 'element',
                message:
                  'Markdown reference link cannot contain non-text inline elements.',
                nodeType: 'link',
              });
            }

            const rawDisplay = leaves.map((leaf) => leaf.text).join('');
            const nonEmptyLeaves = leaves.filter(
              (leaf) => leaf.text.length > 0
            );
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
                      Object.hasOwn(leaf, key) && Object.is(leaf[key], value)
                  )
                ) {
                  shared[key] = value;
                }
              }

              const hasPartialMarks = nonEmptyLeaves.some((leaf) =>
                getLeafMarkEntries(leaf).some(
                  ([key, value]) =>
                    !Object.hasOwn(shared, key) ||
                    !Object.is(shared[key], value)
                )
              );

              if (hasPartialMarks) {
                report({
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
          encode: ({ encodePhrasing, node, pluginState, preserve }) => {
            preserve(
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
              TextApi.isText(leaf) && getLeafMarkEntries(leaf).length > 0;
            const canEmitWikilink =
              pluginState.markdownFormat === 'wikilink' &&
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
                ...(node.blockId !== undefined
                  ? { blockId: node.blockId }
                  : {}),
                ...(node.embed ? { embed: true } : {}),
                ...(node.heading !== undefined
                  ? { heading: node.heading }
                  : {}),
                target: node.ref,
                type: 'wikilink' as const,
              };
            }

            const params: string[] = [];

            if (node.root !== undefined) {
              params.push(`root=${encodeUriComponentSafe(node.root)}`);
            }
            if (node.revision !== undefined) {
              params.push(`rev=${encodeUriComponentSafe(node.revision)}`);
            }
            if (node.embed) {
              params.push('embed=1');
            }
            if (node.heading !== undefined) {
              params.push(`heading=${encodeUriComponentSafe(node.heading)}`);
            }
            if (node.alias !== undefined) {
              if (node.label !== undefined) {
                params.push(`label=${encodeUriComponentSafe(node.label)}`);
              }
              params.push('alias=1');
            } else if (node.label !== undefined && node.label === node.ref) {
              params.push(`label=${encodeUriComponentSafe(node.label)}`);
            }

            let title: string | undefined;
            if (node.quote !== undefined) {
              const normalizedQuote = normalizeReferenceQuote(node.quote);
              if (normalizedQuote.includes('\n')) {
                params.push(`quote=${encodeUriComponentSafe(normalizedQuote)}`);
              } else {
                title = normalizedQuote;
              }
            }

            const encodedRef = encodeUriComponentSafe(node.ref);
            const query = params.length > 0 ? `?${params.join('&')}` : '';
            const fragment =
              node.blockId === undefined
                ? ''
                : `#${encodeUriComponentSafe(node.blockId)}`;
            const text = node.alias ?? node.label ?? node.ref;

            const children = encodePhrasing([{ ...leaf, text }]);
            const url = `${REFERENCE_URL_PREFIX}${encodedRef}${query}${fragment}`;

            if (title !== undefined) {
              return {
                children,
                title,
                type: 'link' as const,
                url,
              };
            }

            return {
              children,
              type: 'link' as const,
              url,
            };
          },
        },
        {
          // Decode-only wikilink/embed mapping (`[[target#heading|alias]]`, `[[target#^id]]`, `![[...]]`).
          node: 'wikilink',
          priority: 11,
          decode: ({ marks, node }) => {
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
              type,
            };
          },
        },
      ],
    }),
  update: ({ tx, schema: { type } }) => ({
    insert: txLocate(
      locateAt(1),
      (input: ReferenceInsertInput, options: ReferenceInsertOptions = {}) => {
        if (!isValidReferenceString(input.ref)) {
          throw new TypeError(
            'Reference ref must be a non-empty string without NUL bytes.'
          );
        }

        const { trailingSpace, ...insertOptions } = options;
        const normalizedQuote =
          input.quote === undefined
            ? undefined
            : normalizeReferenceQuote(input.quote);
        const reference = {
          ...(isValidReferenceString(input.alias)
            ? { alias: input.alias }
            : {}),
          ...(isValidReferenceString(input.blockId)
            ? { blockId: input.blockId }
            : {}),
          children: [{ text: '' }],
          ...(input.embed ? { embed: true } : {}),
          ...(isValidReferenceString(input.heading)
            ? { heading: input.heading }
            : {}),
          ...(isValidReferenceString(input.label)
            ? { label: input.label }
            : {}),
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

        tx.nodes.insert(reference, insertOptions);

        if (
          insertOptions.at !== undefined ||
          insertOptions.select !== undefined
        ) {
          return;
        }

        const inline = getCaretInline(tx, type);

        if (!inline) return;

        const blockPath = tx.nodes.block({ at: inline })?.[1];
        const after = tx.points.after(inline);
        const isAtBlockEnd =
          Boolean(trailingSpace) &&
          blockPath !== undefined &&
          (!after ||
            !PathApi.isDescendant(after.path, blockPath) ||
            tx.points.isEnd(after, blockPath));

        selectAfterInline(tx, inline);

        if (isAtBlockEnd) {
          tx.text.insert(' ');
        }
      }
    ),
  }),
});

/** Inferred definition type of `BaseReferencePlugin`. */
export type ReferenceDefinition = DefinitionOf<typeof BaseReferencePlugin>;

/** Inferred element node type produced by `BaseReferencePlugin`. */
export type ReferenceElement = ElementOf<typeof BaseReferencePlugin>;

const hasAuthoredDeleteMark = (node: unknown): boolean => {
  if (typeof node !== 'object' || node === null) return false;
  const record = node as Record<string, unknown>;
  const authored = record[AUTHORED_MARKS_KEY];

  if (Array.isArray(authored)) {
    if (
      authored.some(
        (entry) =>
          typeof entry === 'object' &&
          entry !== null &&
          (entry as Record<string, unknown>).kind === 'delete'
      )
    ) {
      return true;
    }
  } else if (typeof authored === 'object' && authored !== null) {
    for (const entry of Object.values(authored as Record<string, unknown>)) {
      if (
        typeof entry === 'object' &&
        entry !== null &&
        (entry as Record<string, unknown>).kind === 'delete'
      ) {
        return true;
      }
    }
  }

  for (const [key, value] of Object.entries(record)) {
    if (
      key.startsWith('suggestion_') &&
      typeof value === 'object' &&
      value !== null &&
      (value as Record<string, unknown>).type === 'remove'
    ) {
      return true;
    }
  }

  return false;
};

const readOptionalValidString = (value: unknown): string | undefined =>
  isValidReferenceString(value) ? value : undefined;

const KNOWN_INLINE_TYPES = new Set([
  'a',
  'date',
  'field',
  'footnoteReference',
  'inlineEquation',
  'kbd',
  'link',
  'mention',
  'reference',
]);

const buildInlineTypeSet = (
  extraInlineTypes?: Iterable<string>
): ReadonlySet<string> => {
  if (!extraInlineTypes) return KNOWN_INLINE_TYPES;
  const merged = new Set(KNOWN_INLINE_TYPES);
  for (const type of extraInlineTypes) {
    if (typeof type === 'string' && type.length > 0) {
      merged.add(type);
    }
  }
  return merged;
};

const isKnownInlineElement = (
  node: Element,
  referenceType: string,
  inlineTypes: ReadonlySet<string> = KNOWN_INLINE_TYPES
): boolean => node.type === referenceType || inlineTypes.has(node.type);

const isBlockLikeNode = (
  node: Element,
  referenceType: string,
  inlineTypes: ReadonlySet<string> = KNOWN_INLINE_TYPES
): boolean => {
  if (isKnownInlineElement(node, referenceType, inlineTypes)) return false;
  if (!Array.isArray(node.children) || node.children.length === 0) return false;

  return node.children.every(
    (child) =>
      TextApi.isText(child) ||
      (ElementApi.isElement(child) &&
        isKnownInlineElement(child, referenceType, inlineTypes))
  );
};

/**
 * Extract all outgoing reference occurrences across `main` and all named `roots`
 * of a detached `EditorDocumentValue` without constructing an editor.
 */
export function extractDocumentReferences(
  document: EditorDocumentValue,
  options: ExtractDocumentReferencesOptions = {}
): readonly ExtractedDocumentReference[] {
  const referenceType = options.type ?? PLUGINS.reference;
  const includeDeleted = options.includeDeleted === true;
  const inlineTypes = buildInlineTypeSet(options.inlineTypes);
  const results: ExtractedDocumentReference[] = [];

  const walk = (
    nodes: readonly Descendant[],
    sourceRoot: string,
    parentPath: Path,
    enclosingBlockId?: string,
    inLeafBlock = false
  ) => {
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index];
      if (!ElementApi.isElement(node)) continue;
      if (!includeDeleted && hasAuthoredDeleteMark(node)) continue;

      const path = [...parentPath, index];
      const record = node as Record<string, unknown>;
      const ownId = readOptionalValidString(record.id);

      if (node.type === referenceType) {
        const ref = readOptionalValidString(record.ref);
        if (ref !== undefined) {
          const alias = readOptionalValidString(record.alias);
          const blockId = readOptionalValidString(record.blockId);
          const embed = record.embed === true;
          const heading = readOptionalValidString(record.heading);
          const label = readOptionalValidString(record.label);
          const quote = readOptionalValidString(record.quote);
          const revision = readOptionalValidString(record.revision);
          const root = readOptionalValidString(record.root);

          results.push({
            ...(alias ? { alias } : {}),
            ...(blockId ? { blockId } : {}),
            ...(embed ? { embed: true } : {}),
            ...(heading ? { heading } : {}),
            ...(label ? { label } : {}),
            path,
            ...(quote ? { quote } : {}),
            ref,
            ...(revision ? { revision } : {}),
            ...(root ? { root } : {}),
            ...(enclosingBlockId ? { sourceBlockId: enclosingBlockId } : {}),
            sourceRoot,
          });
        }
        continue;
      }

      const isLeafBlock =
        !inLeafBlock && isBlockLikeNode(node, referenceType, inlineTypes);
      const nextBlockId =
        !inLeafBlock &&
        ownId !== undefined &&
        !isKnownInlineElement(node, referenceType, inlineTypes) &&
        (enclosingBlockId === undefined || isLeafBlock)
          ? ownId
          : enclosingBlockId;

      if (Array.isArray(node.children)) {
        walk(
          node.children,
          sourceRoot,
          path,
          nextBlockId,
          inLeafBlock || isLeafBlock
        );
      }
    }
  };

  walk(document.children, MAIN_ROOT_KEY, []);

  if (document.roots) {
    for (const [rootName, rootNodes] of Object.entries(document.roots)) {
      if (Array.isArray(rootNodes)) {
        walk(rootNodes, rootName, []);
      }
    }
  }

  return results;
}

const isBlockContainerChildren = (
  children: readonly unknown[],
  inlineTypes: ReadonlySet<string> = KNOWN_INLINE_TYPES
): boolean =>
  children.some(
    (child) =>
      ElementApi.isElement(child) &&
      !isKnownInlineElement(child, PLUGINS.reference, inlineTypes)
  );

const extractNodePlainText = (
  node: unknown,
  inlineTypes: ReadonlySet<string> = KNOWN_INLINE_TYPES
): string => {
  if (typeof node !== 'object' || node === null) return '';
  if (hasAuthoredDeleteMark(node)) return '';
  const record = node as Record<string, unknown>;

  if (typeof record.text === 'string') {
    return record.text;
  }

  if (record.type === PLUGINS.reference) {
    const alias = readOptionalValidString(record.alias);
    const label = readOptionalValidString(record.label);
    const ref = readOptionalValidString(record.ref);
    return alias ?? label ?? ref ?? '';
  }

  if (record.type === PLUGINS.mention) {
    const label = readOptionalValidString(record.label);
    const ref = readOptionalValidString(record.ref);
    return `@${label ?? ref ?? ''}`;
  }

  if (Array.isArray(record.children)) {
    const separator = isBlockContainerChildren(record.children, inlineTypes)
      ? '\n'
      : '';
    const parts: string[] = [];
    for (const child of record.children) {
      const text = extractNodePlainText(child, inlineTypes);
      if (text.length > 0) parts.push(text);
    }
    return parts.join(separator);
  }

  return '';
};

const extractTreePlainText = (
  nodes: readonly Descendant[],
  inlineTypes: ReadonlySet<string> = KNOWN_INLINE_TYPES
): string =>
  nodes
    .map((node) => extractNodePlainText(node, inlineTypes))
    .filter((text) => text.length > 0)
    .join('\n');

const findElementByIdAcrossRoots = (
  document: EditorDocumentValue,
  blockId: string
): Element | null => {
  const search = (nodes: readonly Descendant[]): Element | null => {
    for (const node of nodes) {
      if (!ElementApi.isElement(node)) continue;
      if (hasAuthoredDeleteMark(node)) continue;
      if ((node as Record<string, unknown>).id === blockId) {
        return node;
      }
      if (Array.isArray(node.children)) {
        const nested = search(node.children);
        if (nested) return nested;
      }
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
};

const findUniqueQuoteBlockId = (
  document: EditorDocumentValue,
  normalizedQuote: string,
  inlineTypes: ReadonlySet<string> = KNOWN_INLINE_TYPES
): string | undefined => {
  if (normalizedQuote.length === 0) return undefined;
  const matchedBlockIds = new Set<string>();

  const scan = (nodes: readonly Descendant[]): boolean => {
    let anyChildMatched = false;

    for (const node of nodes) {
      if (!ElementApi.isElement(node)) continue;
      if (hasAuthoredDeleteMark(node)) continue;
      if (isKnownInlineElement(node, PLUGINS.reference, inlineTypes)) continue;
      const childMatched = Array.isArray(node.children)
        ? scan(node.children)
        : false;
      if (childMatched) {
        anyChildMatched = true;
        continue;
      }

      const id = readOptionalValidString((node as Record<string, unknown>).id);
      if (id === undefined) continue;
      const text = normalizeWhitespace(extractNodePlainText(node, inlineTypes));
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

  if (matchedBlockIds.size === 1) {
    return matchedBlockIds.values().next().value;
  }

  return undefined;
};

/**
 * Evaluate whether a pinned reference or citation has drifted from its target.
 *
 * When `quote` is present, quote matching always runs even if `revision` equals
 * `target.revision`, preventing silent drift or spoofed revision tokens.
 */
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
  let liveText: string | undefined =
    target.liveText === undefined ? undefined : target.liveText;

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
      liveText = extractNodePlainText(found, inlineTypes);
    } else if (root !== undefined && root !== MAIN_ROOT_KEY) {
      const { roots } = target.document;
      const rootNodes = roots
        ? Object.entries(roots).find(([key]) => key === root)?.[1]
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
      liveText = extractTreePlainText(rootNodes, inlineTypes);
    } else {
      liveText = extractTreePlainText(target.document.children, inlineTypes);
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
