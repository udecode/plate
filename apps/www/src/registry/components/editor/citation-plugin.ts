import {
  type CodecEntry,
  type Editor,
  type NodeInsertOptions,
  type TextNode,
  defineIndex,
  definePlugin,
  docxRule,
  htmlRule,
  injectFacet,
  markdownRule,
  plainTextRule,
  property,
  provide,
  schema,
  schemaContribution,
  type Transaction,
  isTextNode,
  pathEquals,
  pathIsDescendant,
  pathNext,
  pathParent,
  indexGet,
  nodesBlock,
  nodesGet,
  nodesInsert,
  pointEquals,
  pointsAfter,
  pointsEnd,
  selectionSet,
  textInsert,
  valueGet,
} from 'platejs';
import { target } from 'platejs/core';
import {
  type CitationDocumentLike,
  type CitationForm,
  type CitationTarget,
  indexDocumentCitations,
  isCitationTarget,
  isValidCitationKey,
  isValidCitationKeys,
  isValidCitationTextProp,
} from 'platejs/labs/citations';

export const CITATION_TARGET_KEY = 'citationTarget' as const;
export const CITATION_TYPE = 'citation' as const;

const HTML_CITATION_TARGET_ATTR = 'data-editor-html-citation-target';
const HTML_CITATION_ATTR = 'data-editor-html-citation';
const HTML_CITATION_KEYS_ATTR = 'data-editor-html-citation-keys';
const HTML_CITATION_FORM_ATTR = 'data-editor-html-citation-form';
const HTML_CITATION_LOCATOR_ATTR = 'data-editor-html-citation-locator';
const HTML_CITATION_PREFIX_ATTR = 'data-editor-html-citation-prefix';
const HTML_CITATION_SUFFIX_ATTR = 'data-editor-html-citation-suffix';
const CITATION_URL_PREFIX = 'cite:';

export type CitationInsertInput = Readonly<{
  form?: CitationForm;
  keys: readonly string[];
  locator?: string;
  prefix?: string;
  suffix?: string;
}>;

export type CitationInsertOptions = NodeInsertOptions & {
  trailingSpace?: boolean;
};

const encodeUriComponentSafe = (value: string): string => {
  try {
    return encodeURIComponent(value)
      .replaceAll('(', '%28')
      .replaceAll(')', '%29');
  } catch {
    return encodeURIComponent(value.replace(/[\uD800-\uDFFF]/g, '\uFFFD'))
      .replaceAll('(', '%28')
      .replaceAll(')', '%29');
  }
};

const decodeUriComponentSafe = (value: string): string | null => {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
};

const isCitationForm = (value: unknown): value is CitationForm =>
  value === 'narrative' || value === 'parenthetical';

const getLeafMarkEntries = (leaf: TextNode) =>
  Object.entries(leaf).filter(
    ([key, value]) => key !== 'text' && value !== undefined
  );

const formatCitationFallbackLabel = (
  keys: readonly string[],
  locator?: string
): string => {
  const joined = keys.map((k) => `@${k}`).join('; ');
  return locator ? `[${joined}, ${locator}]` : `[${joined}]`;
};

const CITATION_TARGET_EXCLUDED_TYPES = new Set([
  'footnoteDefinition',
  'summary',
  'tableCell',
  'tableHeaderCell',
  'tableRow',
]);

const citationTargetsIndex = defineIndex('citation.targets', {
  compute: (ctx) =>
    indexDocumentCitations(valueGet(ctx) as CitationDocumentLike, []).targets,
});

/**
 * Server-safe copied plugin declaring the `citationTarget` block property
 * (`{ label: 'fig-...' | 'tbl-...' | 'eq-...' | 'sec-...', caption?: string }`)
 * on non-inline blocks (skipping structural table/summary/footnote wrappers
 * during anchor injection).
 *
 * Uses `copy: 'drop'` and `split: 'drop'` so duplicating or splitting a block
 * never clones a unique cross-reference label, and declares
 * `render: { readsDocument: true }` so `EditorStatic` invalidates derived counters.
 */
export const BaseCitationTargetPlugin = definePlugin({
  key: CITATION_TARGET_KEY,
  options: {
    render: {
      readsDocument: true,
    },
  },
  build() {
    return [
      provide(injectFacet, {
        inject: {
          isBlock: true,
          nodeProps: {
            nodeKey: CITATION_TARGET_KEY,
            transformProps: ({
              editor,
              element,
              nodeValue,
            }: {
              editor?: Editor;
              element?: { type: string };
              nodeValue?: unknown;
            }) => {
              if (
                !element ||
                CITATION_TARGET_EXCLUDED_TYPES.has(element.type) ||
                !isCitationTarget(nodeValue)
              ) {
                return {};
              }

              const resolved = editor
                ? indexGet(editor, citationTargetsIndex).get(nodeValue.label)
                : undefined;

              return {
                ...(resolved?.kind === 'eq'
                  ? { 'data-citation-eq-number': `(${resolved.number})` }
                  : {}),
                ...(resolved &&
                (resolved.kind === 'tbl' || resolved.kind === 'fig')
                  ? {
                      'data-citation-caption': resolved.caption
                        ? `${resolved.displayLabel}. ${resolved.caption}`
                        : resolved.displayLabel,
                    }
                  : {}),
                'data-citation-target': nodeValue.label,
                id: nodeValue.label,
              };
            },
          },
        },
        pluginKey: CITATION_TARGET_KEY,
      }),
      schemaContribution(
        {
          properties: {
            citationTarget: schema.elementProperty(
              property.json({
                validate: (value): value is CitationTarget =>
                  isCitationTarget(value),
                validationVersion: 1,
              }),
              {
                copy: 'drop',
                split: 'drop',
                target: target.group('core:block-content'),
                typeChange: 'preserve-if-allowed',
              }
            ),
          },
        },
        CITATION_TARGET_KEY
      ),
      docxRule(CITATION_TARGET_KEY, {
        dropped:
          'Cross-reference target labels require OOXML SEQ/REF compilation for Word export.',
      } as unknown as CodecEntry),
      htmlRule(CITATION_TARGET_KEY, {
        decode: ({ element, preserve }: { element: any; preserve: any }) => {
          const raw = element.getAttribute(HTML_CITATION_TARGET_ATTR);
          if (!raw) return undefined;
          try {
            const parsed: unknown = JSON.parse(raw);
            if (!isCitationTarget(parsed)) return undefined;
            preserve(HTML_CITATION_TARGET_ATTR);
            return parsed;
          } catch {
            return undefined;
          }
        },
        encode: ({ value }: { value: unknown }) =>
          isCitationTarget(value)
            ? {
                attributes: {
                  [HTML_CITATION_TARGET_ATTR]: JSON.stringify(value),
                },
              }
            : null,
        match: [{ attributes: { [HTML_CITATION_TARGET_ATTR]: true } }],
      } as unknown as CodecEntry),
    ];
  },
});

/**
 * Server-safe copied inline markable-void plugin for `@fig-`/`@tbl-`/`@eq-`/`@sec-`
 * cross-references and BibTeX/CSL bibliography citations.
 *
 * - Markdown codec runs at `priority: 12` (above `BaseReferencePlugin` at 11 and
 *   `BaseMentionPlugin` at 10) using RFC 3986 `cite:` links with visible `[@key]`
 *   fallback labels.
 * - HTML codec runs at `priority: 13` (distinct from `BaseInlineEquationPlugin` at 11,
 *   `BaseEquationPlugin` at 12, and `BaseReferencePlugin` at 15).
 * - Declares `render: { readsDocument: true }` so `EditorStatic` re-renders derived
 *   numbers and bibliography labels when targets shift.
 */
/** Inserts an inline citation node inside `tx`. */
export function insertCitation(
  tx: Transaction,
  input: CitationInsertInput,
  options: CitationInsertOptions = {},
  type: string = CITATION_TYPE
): void {
  if (!isValidCitationKeys(input.keys)) {
    throw new Error('Citation requires 1 to 16 valid unique keys.');
  }
  const { trailingSpace, ...insertOptions } = options;
  const node = {
    children: [{ text: '' }],
    ...(input.form ? { form: input.form } : {}),
    keys: [...input.keys],
    ...(input.locator && isValidCitationTextProp(input.locator)
      ? { locator: input.locator }
      : {}),
    ...(input.prefix && isValidCitationTextProp(input.prefix)
      ? { prefix: input.prefix }
      : {}),
    ...(input.suffix && isValidCitationTextProp(input.suffix)
      ? { suffix: input.suffix }
      : {}),
    type,
  };
  nodesInsert(tx, node, insertOptions);

  if (insertOptions.at !== undefined || insertOptions.select !== undefined) {
    return;
  }

  const caret = tx.selection();
  if (!caret?.anchor) return;
  const inlinePath = pathParent(caret.anchor.path);
  const inlineNode = nodesGet(tx, inlinePath)?.[0] as
    | { type?: unknown }
    | undefined;
  if (inlineNode?.type !== type) return;

  const blockPath = nodesBlock(tx, { at: inlinePath })?.[1];
  const after = pointsAfter(tx, inlinePath);
  const blockEnd = blockPath ? pointsEnd(tx, blockPath) : null;
  const isAtBlockEnd =
    Boolean(trailingSpace) &&
    blockPath !== undefined &&
    (!after ||
      !pathIsDescendant(after.path, blockPath) ||
      Boolean(blockEnd && pointEquals(after, blockEnd)));

  if (after && pathEquals(pathParent(after.path), pathParent(inlinePath))) {
    selectionSet(tx, { anchor: after, focus: after });
  } else {
    const point = { offset: 0, path: pathNext(inlinePath) };
    nodesInsert(tx, { text: '' }, { at: point.path });
    selectionSet(tx, { anchor: point, focus: point });
  }

  if (isAtBlockEnd) {
    textInsert(tx, ' ');
  }
}

export const BaseCitationPlugin = definePlugin({
  key: CITATION_TYPE,
  options: {
    render: {
      readsDocument: true,
    },
  },
  build() {
    return [
      schemaContribution(
        {
          element: {
            properties: {
              form: property.string({
                validate: isCitationForm,
                validationVersion: 1,
              }),
              keys: property.json({
                required: true,
                validate: (value): value is readonly string[] =>
                  isValidCitationKeys(value),
                validationVersion: 1,
              }),
              locator: property.string({
                validate: isValidCitationTextProp,
                validationVersion: 1,
              }),
              prefix: property.string({
                validate: isValidCitationTextProp,
                validationVersion: 1,
              }),
              suffix: property.string({
                validate: isValidCitationTextProp,
                validationVersion: 1,
              }),
            },
            type: CITATION_TYPE,
            void: 'markable-inline',
          },
        },
        CITATION_TYPE
      ),
      docxRule(CITATION_TYPE, {
        encode: ({ node }: { node: any }) => ({
          kind: 'text' as const,
          text: formatCitationFallbackLabel(
            isValidCitationKeys(node.keys) ? node.keys : [],
            isValidCitationTextProp(node.locator) ? node.locator : undefined
          ),
        }),
      } as unknown as CodecEntry),
      htmlRule(CITATION_TYPE, {
        decode: ({ element, preserve }: { element: any; preserve: any }) => {
          const rawKeys = element.getAttribute(HTML_CITATION_KEYS_ATTR);
          if (!rawKeys) return undefined;
          let parsedKeys: unknown;
          try {
            parsedKeys = JSON.parse(rawKeys);
          } catch {
            return undefined;
          }
          if (!isValidCitationKeys(parsedKeys)) return undefined;

          preserve(HTML_CITATION_ATTR);
          preserve(HTML_CITATION_KEYS_ATTR);

          const rawForm = element.getAttribute(HTML_CITATION_FORM_ATTR);
          const form = isCitationForm(rawForm) ? rawForm : undefined;
          if (form) preserve(HTML_CITATION_FORM_ATTR);

          const rawLocator = element.getAttribute(HTML_CITATION_LOCATOR_ATTR);
          const locator = isValidCitationTextProp(rawLocator)
            ? rawLocator
            : undefined;
          if (locator) preserve(HTML_CITATION_LOCATOR_ATTR);

          const rawPrefix = element.getAttribute(HTML_CITATION_PREFIX_ATTR);
          const prefix = isValidCitationTextProp(rawPrefix)
            ? rawPrefix
            : undefined;
          if (prefix) preserve(HTML_CITATION_PREFIX_ATTR);

          const rawSuffix = element.getAttribute(HTML_CITATION_SUFFIX_ATTR);
          const suffix = isValidCitationTextProp(rawSuffix)
            ? rawSuffix
            : undefined;
          if (suffix) preserve(HTML_CITATION_SUFFIX_ATTR);

          return {
            children: [{ text: '' }],
            ...(form ? { form } : {}),
            keys: parsedKeys,
            ...(locator ? { locator } : {}),
            ...(prefix ? { prefix } : {}),
            ...(suffix ? { suffix } : {}),
          };
        },
        encode: ({
          content,
          node,
          preserve,
        }: {
          content: any;
          node: any;
          preserve: any;
        }) => {
          const keys = isValidCitationKeys(node.keys) ? node.keys : [];
          const form = isCitationForm(node.form) ? node.form : undefined;
          const locator = isValidCitationTextProp(node.locator)
            ? node.locator
            : undefined;
          const prefix = isValidCitationTextProp(node.prefix)
            ? node.prefix
            : undefined;
          const suffix = isValidCitationTextProp(node.suffix)
            ? node.suffix
            : undefined;

          preserve('keys');
          if (form) preserve('form');
          if (locator) preserve('locator');
          if (prefix) preserve('prefix');
          if (suffix) preserve('suffix');

          return {
            attributes: {
              [HTML_CITATION_ATTR]: '',
              ...(form ? { [HTML_CITATION_FORM_ATTR]: form } : {}),
              [HTML_CITATION_KEYS_ATTR]: JSON.stringify(keys),
              ...(locator ? { [HTML_CITATION_LOCATOR_ATTR]: locator } : {}),
              ...(prefix ? { [HTML_CITATION_PREFIX_ATTR]: prefix } : {}),
              ...(suffix ? { [HTML_CITATION_SUFFIX_ATTR]: suffix } : {}),
            },
            children: [
              content,
              { text: formatCitationFallbackLabel(keys, locator) },
            ],
            tag: 'span',
          };
        },
        match: [{ attributes: { [HTML_CITATION_ATTR]: true }, tag: 'span' }],
        priority: 13,
      } as unknown as CodecEntry),
      markdownRule(CITATION_TYPE, {
        decode: ({
          decode,
          marks,
          node,
        }: {
          decode: any;
          marks: any;
          node: any;
        }) => {
          if (!node.url.startsWith(CITATION_URL_PREFIX)) return undefined;
          const rest = node.url.slice(CITATION_URL_PREFIX.length);
          const qIdx = rest.indexOf('?');
          const rawKeySegment = qIdx === -1 ? rest : rest.slice(0, qIdx);
          const rawQuery = qIdx === -1 ? '' : rest.slice(qIdx + 1);

          const keys: string[] = [];
          for (const part of rawKeySegment.split(',')) {
            if (!part) continue;
            const decoded = decodeUriComponentSafe(part);
            if (!decoded || !isValidCitationKey(decoded)) return undefined;
            keys.push(decoded);
          }
          if (!isValidCitationKeys(keys)) return undefined;

          let form: CitationForm | undefined;
          let locator: string | undefined;
          let prefix: string | undefined;
          let suffix: string | undefined;

          if (rawQuery.length > 0) {
            for (const pair of rawQuery.split('&')) {
              const eqIdx = pair.indexOf('=');
              if (eqIdx === -1) continue;
              const k = pair.slice(0, eqIdx);
              const v = decodeUriComponentSafe(pair.slice(eqIdx + 1));
              if (v === null) return undefined;
              if (k === 'form' && isCitationForm(v)) form = v;
              else if (k === 'locator' && isValidCitationTextProp(v)) {
                locator = v;
              } else if (k === 'prefix' && isValidCitationTextProp(v)) {
                prefix = v;
              } else if (k === 'suffix' && isValidCitationTextProp(v)) {
                suffix = v;
              }
            }
          }

          let resolvedMarks: Record<string, unknown> = { ...marks };
          if (node.children.length > 0) {
            const decodedChildren = decode(node.children, marks);
            const leaves: TextNode[] = [];
            for (const child of decodedChildren) {
              if (isTextNode(child) && child.text.length > 0) {
                leaves.push(child);
              }
            }
            const firstLeaf = leaves[0];
            if (firstLeaf) {
              const shared: Record<string, unknown> = {};
              for (const [k, v] of getLeafMarkEntries(firstLeaf)) {
                if (
                  leaves.every(
                    (leaf) =>
                      Object.hasOwn(leaf, k) &&
                      Object.is((leaf as Record<string, unknown>)[k], v)
                  )
                ) {
                  shared[k] = v;
                }
              }
              resolvedMarks = shared;
            }
          }

          return {
            children: [{ ...resolvedMarks, text: '' }],
            ...(form ? { form } : {}),
            keys,
            ...(locator ? { locator } : {}),
            ...(prefix ? { prefix } : {}),
            ...(suffix ? { suffix } : {}),
            type: CITATION_TYPE,
          };
        },
        encode: ({
          encodePhrasing,
          node,
          preserve,
        }: {
          encodePhrasing: any;
          node: any;
          preserve: any;
        }) => {
          const keys = isValidCitationKeys(node.keys) ? node.keys : [];
          const form = isCitationForm(node.form) ? node.form : undefined;
          const locator = isValidCitationTextProp(node.locator)
            ? node.locator
            : undefined;
          const prefix = isValidCitationTextProp(node.prefix)
            ? node.prefix
            : undefined;
          const suffix = isValidCitationTextProp(node.suffix)
            ? node.suffix
            : undefined;

          preserve('keys');
          if (form) preserve('form');
          if (locator) preserve('locator');
          if (prefix) preserve('prefix');
          if (suffix) preserve('suffix');

          const encodedKeys = keys.map(encodeUriComponentSafe).join(',');
          const params: string[] = [];
          if (form) params.push(`form=${encodeUriComponentSafe(form)}`);
          if (locator) {
            params.push(`locator=${encodeUriComponentSafe(locator)}`);
          }
          if (prefix) params.push(`prefix=${encodeUriComponentSafe(prefix)}`);
          if (suffix) params.push(`suffix=${encodeUriComponentSafe(suffix)}`);

          const url = `${CITATION_URL_PREFIX}${encodedKeys}${params.length > 0 ? `?${params.join('&')}` : ''}`;
          const label = formatCitationFallbackLabel(keys, locator);

          const firstChild = node.children?.[0];
          const leaf =
            firstChild && isTextNode(firstChild)
              ? { ...firstChild, text: label }
              : { text: label };

          return {
            children: encodePhrasing([leaf]),
            type: 'link' as const,
            url,
          };
        },
        node: 'link',
        priority: 12,
      } as unknown as CodecEntry),
      plainTextRule(CITATION_TYPE, {
        encode: ({ node }: { node: any }) =>
          formatCitationFallbackLabel(
            isValidCitationKeys(node.keys) ? node.keys : [],
            isValidCitationTextProp(node.locator) ? node.locator : undefined
          ),
      } as unknown as CodecEntry),
    ];
  },
});
