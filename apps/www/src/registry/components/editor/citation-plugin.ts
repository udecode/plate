import {
  blockOf,
  definePlugin,
  docxRule,
  htmlRule,
  inject,
  insertSlice,
  insertText,
  isTextNode,
  markdownRule,
  plainTextRule,
  rangeOf,
  schemaContribution,
  selectionOf,
  sliceOf,
  type Span,
  type TextNode,
  type Transaction,
} from 'platejs';
import {
  type CitationForm,
  type CitationTarget,
  type GroundingFinding,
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

export type CitationInsertOptions = Readonly<{
  at?: Span;
  select?: boolean;
  trailingSpace?: boolean;
}>;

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

export const BaseCitationTargetPlugin = definePlugin({
  key: CITATION_TARGET_KEY,
  options: {
    render: {
      readsDocument: true,
    },
  },
  build() {
    return [
      inject((node) => {
        if (
          CITATION_TARGET_EXCLUDED_TYPES.has(node.type) ||
          !isCitationTarget(node.citationTarget)
        ) {
          return null;
        }
        return {
          attrs: {
            'data-citation-target': node.citationTarget.label,
            id: node.citationTarget.label,
          },
        };
      }),
      schemaContribution(
        {
          properties: {
            citationTarget: {
              exclude: ['summary', 'tableCell', 'tableHeaderCell', 'tableRow'],
              kind: 'json',
              validate: (value: unknown): value is CitationTarget =>
                isCitationTarget(value),
            },
          },
        },
        CITATION_TARGET_KEY
      ),
      docxRule(CITATION_TARGET_KEY, {
        dropped:
          'Cross-reference target labels require OOXML SEQ/REF compilation for Word export.',
      }),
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
      }),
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
  insertSlice(tx, sliceOf([node]), insertOptions.at);

  if (insertOptions.at !== undefined || insertOptions.select !== undefined) {
    return;
  }

  if (trailingSpace) {
    const caret = rangeOf(selectionOf(tx));
    const blk = blockOf(tx);
    if (caret && blk && caret.focus.pos >= blk.end) {
      insertText(tx, ' ');
    }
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
              form: { kind: 'string', validate: isCitationForm },
              keys: {
                kind: 'json',
                required: true,
                validate: (value): value is readonly string[] =>
                  isValidCitationKeys(value),
              },
              locator: { kind: 'string', validate: isValidCitationTextProp },
              prefix: { kind: 'string', validate: isValidCitationTextProp },
              suffix: { kind: 'string', validate: isValidCitationTextProp },
            },
            type: CITATION_TYPE,
            inline: true,
            void: true,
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
      }),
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
      }),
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
      }),
      plainTextRule(CITATION_TYPE, {
        encode: ({ node }: { node: any }) =>
          formatCitationFallbackLabel(
            isValidCitationKeys(node.keys) ? node.keys : [],
            isValidCitationTextProp(node.locator) ? node.locator : undefined
          ),
      }),
    ];
  },
});

const GROUNDING_FINDING_FIELDS = [
  'kind',
  'root',
  'sourceBlockId',
  'inDiligenceTable',
  'targetRef',
  'targetRoot',
  'blockId',
  'pinnedRevision',
  'pinnedQuote',
  'claimText',
] as const;

export function matchLiveGroundingFinding(
  findings: readonly GroundingFinding[],
  preview: GroundingFinding
): GroundingFinding | undefined {
  const matches = findings.filter((item) =>
    GROUNDING_FINDING_FIELDS.every((field) => item[field] === preview[field])
  );
  if (matches.length === 1) return matches[0];
  return matches.find((item) => item.path.join('.') === preview.path.join('.'));
}
