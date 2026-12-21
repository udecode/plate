import { getEditorPluginRuntime } from '../../../core/editor-plugins';
import { isUnsafeStyleAttr } from '../../../html/core-html';
import {
  encodeParagraphStyle,
  decodeParagraphStyle,
  parseInlineStyleDecls,
} from '../../../html/paragraph-style';
import { decideInterchangeUrl, isScriptUrl } from '../../../interchange';
import {
  encodeReferenceComponent,
  decodeReferenceComponent,
} from '../../../interchange/reference-uri';
import type {
  Blockquote,
  Paragraph,
  PhrasingContent,
  TableCell,
  TableRow,
} from '../mdast';
import {
  type Descendant,
  type ElementNode,
  ElementApi,
  NodeApi,
  PLUGINS,
  type TextNode,
  TextApi,
} from './coreCompat';
import { decodeListMarkdown } from './listHelpers';
import { hasEscapedTextInRange, markGfmAlertText } from './markdownEscapes';
import type {
  MarkdownMappingContribution,
  MarkdownNodeMapping,
} from './markdownNodeMapping';
import {
  getMarkdownParagraphType,
  groupMarkdownInlineRuns,
} from './markdownParagraph';
import { withPreservedMarkdownProperties } from './markdownPreservedProperties';
import type { CompiledMarkdownHost } from './vnextRuntimeAdapter';

const GFM_ALERT_VARIANTS = new Set([
  'caution',
  'important',
  'note',
  'tip',
  'warning',
]);
const CALLOUT_GFM_ALLOWED_KEYS = new Set(['children', 'id', 'type', 'variant']);
const GFM_ALERT_EXACT_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i;
const GFM_ALERT_MARKER_RE =
  /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]*\n|$)/i;

const isHeadingLevel = (value: unknown): value is 1 | 2 | 3 | 4 | 5 | 6 =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 1 &&
  value <= 6;

const isNonBlankString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const isValidReferenceString = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  !value.includes('\u0000');

const normalizeReferenceQuote = (value: string): string =>
  value.replace(/\r\n?/g, '\n');

const decodeUriComponentSafe = (raw: string): string | null => {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
};

const getLeafMarkEntries = (leaf: TextNode): Array<[string, unknown]> =>
  Object.entries(leaf).filter(([key]) => key !== 'text');

const isPlainEmptyParagraph = (
  node: Descendant | undefined,
  paragraphType: string
): boolean => {
  if (!ElementApi.isElement(node) || node.type !== paragraphType) return false;
  for (const key of Object.keys(node)) {
    if (key !== 'children' && key !== 'id' && key !== 'type') return false;
  }
  return (
    node.children.length === 1 &&
    TextApi.isText(node.children[0]) &&
    node.children[0].text === '' &&
    Object.keys(node.children[0]).length === 1
  );
};

const extractGfmAlert = (
  blockquote: Blockquote
): Readonly<{
  remaining: Blockquote['children'];
  variant: string;
}> | null => {
  const first = blockquote.children[0];

  if (!first || first.type !== 'paragraph') return null;

  const firstChild = first.children[0];

  if (!firstChild || firstChild.type !== 'text') return null;

  const exactMatch = GFM_ALERT_EXACT_RE.exec(firstChild.value);

  if (exactMatch && first.children[1]?.type === 'break') {
    const markerEnd = firstChild.value.indexOf(']') + 1;

    if (hasEscapedTextInRange(firstChild, 0, markerEnd)) return null;

    const restInline = first.children.slice(2);

    return {
      remaining:
        restInline.length > 0
          ? [
              { ...first, children: restInline },
              ...blockquote.children.slice(1),
            ]
          : blockquote.children.slice(1),
      variant: exactMatch[1].toLowerCase(),
    };
  }

  const match = GFM_ALERT_MARKER_RE.exec(firstChild.value);

  if (!match) return null;
  if (!match[0].includes('\n') && first.children.length > 1) return null;

  const markerEnd = match[0].indexOf(']') + 1;

  if (hasEscapedTextInRange(firstChild, 0, markerEnd)) return null;

  const remainder = firstChild.value.slice(match[0].length);
  const restInline: PhrasingContent[] =
    remainder.length > 0
      ? [{ ...firstChild, value: remainder }, ...first.children.slice(1)]
      : first.children.slice(1);

  return {
    remaining:
      restInline.length > 0
        ? [{ ...first, children: restInline }, ...blockquote.children.slice(1)]
        : blockquote.children.slice(1),
    variant: match[1].toLowerCase(),
  };
};

const CANONICAL_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DATE_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const TO_DATE_STRING_RE =
  /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{2}) (\d{4})$/;

const isCanonicalDateValue = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  const match = CANONICAL_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
};

const parseLegacyDateValue = (text: string): string | undefined => {
  const match = TO_DATE_STRING_RE.exec(text.trim());
  if (!match) return undefined;
  const [, weekday, monthName, dayText, yearText] = match;
  const year = Number(yearText);
  const month = DATE_MONTHS.indexOf(monthName);
  const day = Number(dayText);
  const date = new Date(Date.UTC(year, month, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month ||
    date.getUTCDate() !== day ||
    DATE_WEEKDAYS[date.getUTCDay()] !== weekday
  ) {
    return undefined;
  }
  return `${yearText}-${String(month + 1).padStart(2, '0')}-${dayText}`;
};

const readDateText = (raw: string): string => {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (isCanonicalDateValue(trimmed)) return trimmed;
  return parseLegacyDateValue(trimmed) ?? trimmed;
};

const opensTagOrBreaks = (value: string): boolean => /[\n\r<]/.test(value);

const breaksHeadedLine = (nodes: readonly PhrasingContent[]): boolean =>
  nodes.some((node) => {
    if (node.type === 'break') return true;
    if (node.type === 'html') return node.value.includes('\n');
    if ('value' in node && typeof node.value === 'string') {
      return opensTagOrBreaks(node.value);
    }
    if (
      (node.type === 'link' || node.type === 'image') &&
      (!node.url ||
        /[\0- \u007F]/.test(node.url) ||
        [
          node.url,
          node.title ?? '',
          node.type === 'image' ? (node.alt ?? '') : '',
        ].some(opensTagOrBreaks) ||
        (node.type === 'link' &&
          node.children.length === 1 &&
          node.children[0]?.type === 'text' &&
          [node.url, node.url.replace(/^mailto:/i, '')].includes(
            node.children[0].value
          )))
    ) {
      return true;
    }

    return (
      'children' in node &&
      Array.isArray(node.children) &&
      breaksHeadedLine(node.children)
    );
  });

const flattenSummaryChildren = (
  nodes: readonly Descendant[],
  isInline: (node: Descendant) => boolean,
  isVoidOrObject: (node: ElementNode) => boolean
): Readonly<{
  children: Descendant[];
  droppedVoid: boolean;
  keptFallback: boolean;
}> => {
  const out: Descendant[] = [];
  let droppedVoid = false;
  let keptFallback = false;

  const pushBreak = () => {
    if (out.length === 0) return;
    const prev = out.at(-1);
    if (TextApi.isText(prev)) {
      out[out.length - 1] = { ...prev, text: `${prev.text}\n` };
    } else {
      out.push({ text: '\n' });
    }
  };

  const walk = (list: readonly Descendant[]) => {
    for (const child of list) {
      if (TextApi.isText(child)) {
        out.push(child);
        continue;
      }
      if (!ElementApi.isElement(child)) continue;
      if (isInline(child)) {
        out.push(child);
        continue;
      }
      if (isVoidOrObject(child)) {
        droppedVoid = true;
        const alt =
          typeof child.alt === 'string' && child.alt.trim().length > 0
            ? child.alt.trim()
            : typeof child.url === 'string' && child.url.trim().length > 0
              ? child.url.trim()
              : '';
        if (alt) {
          if (out.length > 0) pushBreak();
          out.push({ text: alt });
          keptFallback = true;
        }
        continue;
      }
      if (out.length > 0) pushBreak();
      walk(child.children);
    }
  };

  walk(nodes);
  return {
    children: out.length > 0 ? out : [{ text: '' }],
    droppedVoid,
    keptFallback,
  };
};

const MAX_MERGED_EMPTY_CELLS = 500;

const getSpanInt = (node: ElementNode, key: 'colSpan' | 'rowSpan'): number => {
  const raw = (node as Record<string, unknown>)[key];
  return typeof raw === 'number' && Number.isInteger(raw) && raw > 1 ? raw : 1;
};

type TableGridSlot = Readonly<{
  cellIndex: number;
  col: number;
  row: number;
}>;

const compileDetachedTableGrid = (
  table: ElementNode,
  maxEmptyCells: number
):
  | Readonly<{ kind: 'plain' }>
  | Readonly<{
      grid: Readonly<{
        slots: Array<Array<TableGridSlot | undefined>>;
        width: number;
      }>;
      kind: 'merged';
    }>
  | Readonly<{ kind: 'too-large' }> => {
  const rows = table.children.filter((c): c is ElementNode =>
    ElementApi.isElement(c)
  );
  let hasMerged = false;
  for (const row of rows) {
    for (const cell of row.children) {
      if (
        ElementApi.isElement(cell) &&
        (getSpanInt(cell, 'colSpan') > 1 || getSpanInt(cell, 'rowSpan') > 1)
      ) {
        hasMerged = true;
        break;
      }
    }
    if (hasMerged) break;
  }
  if (!hasMerged) return { kind: 'plain' };

  const slots: Array<Array<TableGridSlot | undefined>> = rows.map(() => []);
  let width = 0;
  let emptyCells = 0;

  for (let r = 0; r < rows.length; r += 1) {
    const row = rows[r];
    let col = 0;
    for (let cellIndex = 0; cellIndex < row.children.length; cellIndex += 1) {
      const cell = row.children[cellIndex];
      if (!ElementApi.isElement(cell)) continue;
      while (slots[r][col] !== undefined) col += 1;
      const colSpan = getSpanInt(cell, 'colSpan');
      const rowSpan = getSpanInt(cell, 'rowSpan');
      const anchor: TableGridSlot = { cellIndex, col, row: r };
      for (let dr = 0; dr < rowSpan; dr += 1) {
        const targetRow = r + dr;
        if (targetRow >= rows.length) break;
        for (let dc = 0; dc < colSpan; dc += 1) {
          if (dr !== 0 || dc !== 0) {
            emptyCells += 1;
            if (emptyCells > maxEmptyCells) return { kind: 'too-large' };
          }
          slots[targetRow][col + dc] = anchor;
        }
      }
      if (col + colSpan > width) width = col + colSpan;
      col += colSpan;
    }
  }
  for (let r = 0; r < rows.length; r += 1) {
    for (let c = 0; c < width; c += 1) {
      if (slots[r][c] === undefined) {
        emptyCells += 1;
        if (emptyCells > maxEmptyCells) return { kind: 'too-large' };
      }
    }
  }
  return { grid: { slots, width }, kind: 'merged' };
};

const MENTION_URL_PREFIX = 'mention:';
const REFERENCE_URL_PREFIX = 'ref:';

const encodeRefComponent = (value: string): string => encodeURIComponent(value);

const resolveFormatTargetPluginKey = (target: unknown): string | undefined => {
  if (typeof target === 'string') return target;
  if (!target || typeof target !== 'object') return undefined;
  const rec = target as {
    readonly handle?: { readonly key?: unknown; readonly name?: unknown };
    readonly key?: unknown;
    readonly name?: unknown;
  };
  if (typeof rec.key === 'string' && rec.key.length > 0) return rec.key;
  if (typeof rec.name === 'string' && rec.name.length > 0) return rec.name;
  if (typeof rec.handle?.key === 'string' && rec.handle.key.length > 0) {
    return rec.handle.key;
  }
  if (typeof rec.handle?.name === 'string' && rec.handle.name.length > 0) {
    return rec.handle.name;
  }
  return undefined;
};

const collectCustomPluginMappings = (
  host: CompiledMarkdownHost,
  builtinOwners: ReadonlySet<string>
): MarkdownMappingContribution[] => {
  const out: MarkdownMappingContribution[] = [];

  for (const [key, rawEntry] of host.pluginsByKey) {
    if (builtinOwners.has(key)) continue;
    const entry = rawEntry as {
      readonly handle?: {
        readonly spec?: {
          readonly formats?: unknown;
          readonly markdown?: unknown;
          readonly node?: { readonly type?: string };
          readonly schema?: unknown;
        };
      };
      readonly spec?: {
        readonly formats?: unknown;
        readonly markdown?: unknown;
        readonly node?: { readonly type?: string };
        readonly schema?: unknown;
      };
    };
    const spec = entry?.spec ?? entry?.handle?.spec;
    const ownTargetType = host.registry.type(key) ?? spec?.node?.type ?? null;
    let rawFormats = spec?.formats;
    if (typeof rawFormats === 'function') {
      try {
        rawFormats = (
          rawFormats as (ctx: {
            defineFormats: (first: unknown, second?: unknown) => unknown;
            schema: { type: string };
          }) => unknown
        )({
          defineFormats: (first, second) =>
            second !== undefined
              ? { __targetPlugin: first, formats: second }
              : { formats: first },
          schema: { type: ownTargetType ?? key },
        });
      } catch {
        rawFormats = undefined;
      }
    }

    const formatEntries: Array<
      Readonly<{ formats: unknown; targetPluginKey?: string }>
    > = [];
    if (spec?.markdown && typeof spec.markdown === 'object') {
      formatEntries.push({ formats: { markdown: spec.markdown } });
    }
    const pushRawFormatEntry = (item: unknown): void => {
      if (!item || typeof item !== 'object') return;
      if (Array.isArray(item)) {
        for (const nested of item) pushRawFormatEntry(nested);
        return;
      }
      const rec = item as Record<string, unknown>;
      if ('__targetPlugin' in rec && 'formats' in rec) {
        formatEntries.push({
          formats: rec.formats,
          targetPluginKey: resolveFormatTargetPluginKey(rec.__targetPlugin),
        });
      } else if ('__targetPluginKey' in rec && 'formats' in rec) {
        formatEntries.push({
          formats: rec.formats,
          targetPluginKey:
            typeof rec.__targetPluginKey === 'string'
              ? rec.__targetPluginKey
              : undefined,
        });
      } else if ('formats' in rec && !('markdown' in rec)) {
        formatEntries.push({ formats: rec.formats });
      } else {
        formatEntries.push({ formats: rec });
      }
    };
    const handle = host.kit.pluginsByKey.get(key)?.handle;
    if (host.editor && handle) {
      pushRawFormatEntry(
        getEditorPluginRuntime(host.editor)?.extensionFormats(handle)
      );
    }
    pushRawFormatEntry(rawFormats);

    for (const fmtEntry of formatEntries) {
      const rawMd =
        fmtEntry.formats && typeof fmtEntry.formats === 'object'
          ? (fmtEntry.formats as Record<string, unknown>).markdown
          : undefined;
      if (!rawMd || typeof rawMd !== 'object') continue;
      // Skip vNext simple { deserialize, serialize } format objects (not node mappings)
      if (
        !Array.isArray(rawMd) &&
        ('deserialize' in rawMd || 'serialize' in rawMd) &&
        !('decode' in rawMd) &&
        !('encode' in rawMd) &&
        !('node' in rawMd) &&
        !('tag' in rawMd) &&
        !('wrap' in rawMd)
      ) {
        continue;
      }

      const targetPlugin = fmtEntry.targetPluginKey ?? key;
      const targetEntry = host.pluginsByKey.get(targetPlugin) as
        | {
            readonly handle?: {
              readonly spec?: {
                readonly node?: { readonly type?: string };
                readonly schema?: unknown;
              };
            };
            readonly spec?: {
              readonly node?: { readonly type?: string };
              readonly schema?: unknown;
            };
          }
        | undefined;
      const targetSpec = targetEntry?.spec ?? targetEntry?.handle?.spec;
      const resolvedTargetType =
        fmtEntry.targetPluginKey !== undefined
          ? (host.registry.type(targetPlugin) ?? targetSpec?.node?.type ?? null)
          : ownTargetType;
      const rawSchemaProps = (
        (targetSpec ?? spec)?.schema as
          | {
              readonly element?: {
                readonly properties?: Record<string, unknown>;
              };
            }
          | undefined
      )?.element?.properties;
      const ownedPropertyKeys = Object.keys({
        ...host.kit.pluginsByKey.get(targetPlugin)?.handle.spec.node
          ?.properties,
        ...rawSchemaProps,
      });
      const list = Array.isArray(rawMd) ? rawMd : [rawMd];
      const targetKind: 'element' | 'mark' = resolvedTargetType
        ? 'element'
        : 'mark';
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        out.push({
          declaration: item as MarkdownNodeMapping,
          ownedPropertyKeys,
          owner: key,
          ownerPlugin: key,
          targetKey: targetKind === 'mark' ? targetPlugin : null,
          targetKind,
          targetPlugin,
          targetType: resolvedTargetType,
        });
      }
    }
  }
  return out;
};

/**
 * Synthesize the complete set of Plate Markdown node/mark mappings for all
 * plugins installed in `host`.
 */
export const collectPlateMarkdownMappings = (
  host: CompiledMarkdownHost
): MarkdownMappingContribution[] => {
  const contributions: MarkdownMappingContribution[] = [];
  const has = (key: string) => host.pluginsByKey.has(key);
  const typeOf = (key: string) => host.registry.type(key);

  const pushElement = (
    pluginKey: string,
    targetType: string,
    ownedPropertyKeys: readonly string[],
    mapping: MarkdownNodeMapping | readonly MarkdownNodeMapping[]
  ) => {
    const list = Array.isArray(mapping) ? mapping : [mapping];
    for (const m of list) {
      contributions.push({
        declaration: m,
        ownedPropertyKeys,
        owner: pluginKey,
        ownerPlugin: pluginKey,
        targetKey: null,
        targetKind: 'element',
        targetPlugin: pluginKey,
        targetType,
      });
    }
  };

  const pushMark = (
    pluginKey: string,
    markKey: string,
    mapping: MarkdownNodeMapping | readonly MarkdownNodeMapping[]
  ) => {
    const list = Array.isArray(mapping) ? mapping : [mapping];
    for (const m of list) {
      contributions.push({
        declaration: m,
        ownedPropertyKeys: [markKey],
        owner: pluginKey,
        ownerPlugin: pluginKey,
        targetKey: markKey,
        targetKind: 'mark',
        targetPlugin: pluginKey,
        targetType: null,
      });
    }
  };

  if (has('paragraphBorder') || has('paragraphShading')) {
    const type = typeOf(PLUGINS.paragraph) ?? 'paragraph';
    const owner = has('paragraphBorder')
      ? 'paragraphBorder'
      : 'paragraphShading';
    pushElement(owner, type, ['paragraphBorder', 'paragraphShading'], {
      tag: 'p',
      priority: 20,
      decode: ({ node, readTagAttributes, report, decode, caption }) => {
        const { attributes, properties } = readTagAttributes();
        const raw =
          typeof attributes.style === 'string' ? attributes.style : undefined;
        const between = attributes['data-border-between'] === 'true';
        const stroke = attributes['data-paragraph-border'];
        if (!raw && !between && !stroke) return undefined;
        if (raw && isUnsafeStyleAttr(raw)) {
          report({
            key: 'paragraphShading',
            message: 'Unsafe paragraph style was omitted.',
            reason: 'invalid',
          });
        }
        const style = decodeParagraphStyle(
          parseInlineStyleDecls(raw),
          host.pluginsByKey,
          between,
          typeof stroke === 'string' ? stroke : undefined
        );
        const children = caption(decode(node.children));
        if (!children) return undefined;
        return {
          ...properties,
          ...style,
          type,
          children: children.length ? [...children] : [{ text: '' }],
        };
      },
      encode: ({ node, encodePhrasing, preserve }) => {
        const { declarations, between, stroke } = encodeParagraphStyle(
          node,
          host.pluginsByKey
        );
        if (!declarations.length && !between) return undefined;
        const attributes = [];
        if (declarations.length) {
          attributes.push({
            type: 'mdxJsxAttribute' as const,
            name: 'style',
            value: declarations.join('; '),
          });
        }
        if (between) {
          attributes.push({
            type: 'mdxJsxAttribute' as const,
            name: 'data-border-between',
            value: 'true',
          });
          if (stroke && !declarations.some((d) => d.startsWith('border-'))) {
            attributes.push({
              type: 'mdxJsxAttribute' as const,
              name: 'data-paragraph-border',
              value: stroke,
            });
          }
        }
        if (has('paragraphBorder')) preserve('paragraphBorder');
        if (has('paragraphShading')) preserve('paragraphShading');
        const children = encodePhrasing(node.children);
        return {
          type: 'mdxJsxFlowElement',
          name: 'p',
          attributes,
          children: children.length ? [{ type: 'paragraph', children }] : [],
        };
      },
    });
  }

  if (has(PLUGINS.heading)) {
    const type = typeOf(PLUGINS.heading) ?? 'heading';
    pushElement(PLUGINS.heading, type, ['level'], {
      decode: ({ decode, marks, node, schema: formatSchema }) => {
        if (!isHeadingLevel(node.depth)) return undefined;

        const children = decode(node.children, marks);
        const isDisallowedBlock = (child: Descendant) =>
          ElementApi.isElement(child) &&
          !formatSchema.element(child.type)?.behavior?.inline;

        if (!children.some(isDisallowedBlock)) {
          return {
            children,
            level: node.depth,
            type,
          };
        }

        const nodes: Descendant[] = [];
        let run: Descendant[] = [];
        const flush = () => {
          if (
            run.some(
              (child) => !TextApi.isText(child) || child.text.trim() !== ''
            )
          ) {
            nodes.push({
              children: run,
              level: node.depth,
              type,
            });
          }
          run = [];
        };

        for (const child of children) {
          if (isDisallowedBlock(child)) {
            flush();
            nodes.push(child);
          } else {
            run.push(child);
          }
        }
        flush();

        return nodes;
      },
      encode: ({ encodePhrasing, node, preserve }: any) => {
        const depth = isHeadingLevel(node.level) ? node.level : 1;
        preserve('level');
        return {
          children: encodePhrasing(node.children),
          depth,
          type: 'heading',
        };
      },
      node: 'heading',
    });
  }

  if (has(PLUGINS.blockquote)) {
    const type = typeOf(PLUGINS.blockquote) ?? 'blockquote';
    pushElement(PLUGINS.blockquote, type, [], {
      decode: ({ decode, isBlock, isInline, marks, node, registry }) => ({
        children: groupMarkdownInlineRuns(
          node.children.length === 0 ? [] : decode(node.children, marks),
          {
            defaultEmpty: true,
            isBlock: (child) => !isInline(child) && isBlock(child),
            paragraphType: getMarkdownParagraphType(registry),
          }
        ),
        type,
      }),
      encode: ({ encodeFlow, isBlock, isInline, node, registry }: any) => ({
        children: encodeFlow(
          groupMarkdownInlineRuns(node.children, {
            defaultEmpty: true,
            isBlock: (child) => !isInline(child) && isBlock(child),
            paragraphType: getMarkdownParagraphType(registry),
          })
        ),
        type: 'blockquote',
      }),
      node: 'blockquote',
    });
  }

  if (has(PLUGINS.horizontalRule)) {
    const type = typeOf(PLUGINS.horizontalRule) ?? 'horizontalRule';
    pushElement(PLUGINS.horizontalRule, type, [], {
      decode: () => ({
        children: [{ text: '' }],
        type,
      }),
      encode: () => ({ type: 'thematicBreak' as const }),
      node: 'thematicBreak',
    });
  }

  if (has(PLUGINS.codeBlock)) {
    const type = typeOf(PLUGINS.codeBlock) ?? 'codeBlock';
    pushElement(PLUGINS.codeBlock, type, ['language', 'meta'], {
      decode: ({ node }) => ({
        ...(node.lang ? { language: node.lang } : {}),
        ...(node.meta ? { meta: node.meta } : {}),
        children: [{ text: node.value || '' }],
        type,
      }),
      encode: ({ node, preserve }: any) => {
        const lang =
          typeof node.language === 'string'
            ? node.language
            : typeof node.lang === 'string'
              ? node.lang
              : undefined;
        preserve('language');
        if (lang) preserve('meta');
        const value = node.children.some(ElementApi.isElement)
          ? node.children.map((c: Descendant) => NodeApi.string(c)).join('\n')
          : NodeApi.string(node);
        return {
          ...(lang ? { lang } : {}),
          ...(lang && typeof node.meta === 'string' && node.meta
            ? { meta: node.meta }
            : {}),
          type: 'code',
          value,
        };
      },
      node: 'code',
    });
  }

  if (has(PLUGINS.bold)) pushMark(PLUGINS.bold, 'bold', { node: 'strong' });
  if (has(PLUGINS.italic)) {
    pushMark(PLUGINS.italic, 'italic', { node: 'emphasis' });
  }
  if (has(PLUGINS.code)) pushMark(PLUGINS.code, 'code', { node: 'inlineCode' });
  if (has(PLUGINS.strikethrough)) {
    pushMark(PLUGINS.strikethrough, 'strikethrough', [
      { node: 'delete' },
      { tag: 'del' },
    ]);
  }
  if (has(PLUGINS.underline)) {
    pushMark(PLUGINS.underline, 'underline', { tag: 'u' });
  }
  if (has(PLUGINS.highlight)) {
    pushMark(PLUGINS.highlight, 'highlight', { tag: 'mark' });
  }
  if (has(PLUGINS.kbd)) pushMark(PLUGINS.kbd, 'kbd', { tag: 'kbd' });
  if (has(PLUGINS.script)) {
    pushMark(PLUGINS.script, 'script', [
      { tag: 'sub', value: 'sub' },
      { tag: 'sup', value: 'sup' },
    ]);
  }
  if (has(PLUGINS.backgroundColor)) {
    pushMark(PLUGINS.backgroundColor, 'backgroundColor', {
      style: 'background-color',
      tag: 'span',
    });
  }
  if (has(PLUGINS.color)) {
    pushMark(PLUGINS.color, 'color', { style: 'color', tag: 'span' });
  }
  if (has(PLUGINS.fontFamily)) {
    pushMark(PLUGINS.fontFamily, 'fontFamily', {
      style: 'font-family',
      tag: 'span',
    });
  }
  if (has(PLUGINS.fontSize)) {
    pushMark(PLUGINS.fontSize, 'fontSize', {
      style: 'font-size',
      tag: 'span',
    });
  }

  if (has(PLUGINS.link)) {
    const type = typeOf(PLUGINS.link) ?? 'link';
    pushElement(PLUGINS.link, type, ['url', 'target'], {
      decode: ({
        decode,
        marks,
        node,
        pluginState,
        report,
        schema: formatSchema,
      }) => {
        const children = decode(node.children, marks);
        const allowedSchemes = (
          pluginState as
            | { readonly allowedSchemes?: readonly string[] }
            | undefined
        )?.allowedSchemes;

        if (node.url !== '' && Array.isArray(allowedSchemes)) {
          const decision = decideInterchangeUrl('navigation', node.url, {
            allowedSchemes,
          });
          if (!decision.ok) {
            report({
              action: 'unwrapped',
              kind: 'property' as 'element',
              message: `Markdown link destination "${node.url}" is not allowed by allowedSchemes.`,
              nodeType: 'link',
            });
            return children;
          }
        }

        const allows = (
          formatSchema as unknown as {
            allowsElementType?: (p: string, c: string) => boolean;
          }
        ).allowsElementType;
        const isAllowedChild = (child: Descendant) =>
          TextApi.isText(child) ||
          (ElementApi.isElement(child) &&
            Boolean(formatSchema.element(child.type)?.behavior?.inline) &&
            child.type !== type &&
            (allows ? allows(type, child.type) : true));

        if (children.every(isAllowedChild)) {
          return {
            children,
            type,
            url: node.url,
          };
        }

        const nodes: Descendant[] = [];
        let run: Descendant[] = [];
        let liftedBlock = false;
        let firstDisallowedType: string | undefined;

        const flush = () => {
          if (run.length === 0) return;

          if (
            run.some(
              (child) => !TextApi.isText(child) || child.text.trim() !== ''
            )
          ) {
            nodes.push({ children: run, type, url: node.url });
          } else if (!liftedBlock) {
            nodes.push(...run);
          }
          run = [];
        };

        for (const child of children) {
          if (isAllowedChild(child)) {
            run.push(child);
            continue;
          }
          if (ElementApi.isElement(child)) {
            firstDisallowedType ??= child.type;
            if (!formatSchema.element(child.type)?.behavior?.inline) {
              liftedBlock = true;
            }
          }
          flush();
          nodes.push(child);
        }
        flush();

        report({
          action: 'unwrapped',
          kind: 'property' as 'element',
          message: `Markdown link cannot wrap "${firstDisallowedType ?? 'content'}"; its link destination was omitted for that content.`,
          nodeType: 'link',
        });

        return nodes;
      },
      encode: ({ encodePhrasing, node, preserve }: any) => {
        const children = encodePhrasing(node.children);
        preserve('url');
        return {
          children,
          type: 'link',
          url: typeof node.url === 'string' ? node.url : '',
        };
      },
      node: 'link',
    });
  }

  if (has(PLUGINS.list) && has(PLUGINS.paragraph)) {
    const paragraphType = typeOf(PLUGINS.paragraph) ?? 'paragraph';
    pushElement(
      PLUGINS.list,
      paragraphType,
      [
        'listType',
        'listId',
        'listStart',
        'listRestart',
        'listStyle',
        'checked',
        'indent',
      ],
      {
        decode: (context) =>
          decodeListMarkdown(context as any, {
            checked: 'list:element:checked',
            listId: 'list:element:listId',
            listStart: 'list:element:listStart',
            listType: 'list:element:listType',
          }),
        node: 'list',
        priority: 40,
      }
    );
  }

  if (has(PLUGINS.callout)) {
    const type = typeOf(PLUGINS.callout) ?? 'callout';
    pushElement(
      PLUGINS.callout,
      type,
      ['variant', 'icon', 'backgroundColor', 'actions'],
      [
        {
          decode: ({ decode, isBlock, isInline, marks, node, registry }) => {
            const alert = extractGfmAlert(node);
            if (!alert) return undefined;

            const children = groupMarkdownInlineRuns(
              alert.remaining.length === 0
                ? []
                : decode(alert.remaining, marks),
              {
                defaultEmpty: true,
                isBlock: (child) => !isInline(child) && isBlock(child),
                paragraphType: getMarkdownParagraphType(registry),
              }
            );

            return {
              children,
              type,
              variant: alert.variant,
            };
          },
          encode: ({ encodeFlow, node, preserve, registry }: any) => {
            const { variant } = node;
            if (
              typeof variant !== 'string' ||
              !GFM_ALERT_VARIANTS.has(variant)
            ) {
              return undefined;
            }
            for (const key of Object.keys(node)) {
              if (
                !CALLOUT_GFM_ALLOWED_KEYS.has(key) &&
                (node as Record<string, unknown>)[key] !== undefined
              ) {
                return undefined;
              }
            }

            const paragraphType = getMarkdownParagraphType(registry);
            const firstIsEmpty = isPlainEmptyParagraph(
              node.children[0],
              paragraphType
            );
            if (node.children.length > 1 && firstIsEmpty) return undefined;

            const marker = `[!${variant.toUpperCase()}]`;
            if (node.children.length === 1 && firstIsEmpty) {
              preserve('variant');
              return {
                children: [
                  {
                    children: [
                      markGfmAlertText({ type: 'text', value: marker }),
                    ],
                    type: 'paragraph',
                  },
                ],
                type: 'blockquote',
              };
            }

            const blocks = encodeFlow(node.children);
            const firstBlock = blocks[0];
            preserve('variant');

            if (
              firstBlock?.type === 'paragraph' &&
              firstBlock.children.length > 0 &&
              firstBlock.children[0]?.type !== 'html' &&
              firstBlock.children[0]?.type !== 'break'
            ) {
              const mergedFirst: Paragraph = {
                ...firstBlock,
                children: [
                  markGfmAlertText({ type: 'text', value: `${marker}\n` }),
                  ...firstBlock.children,
                ],
              };
              return {
                children: [mergedFirst, ...blocks.slice(1)],
                type: 'blockquote',
              };
            }

            return {
              children: [
                {
                  children: [markGfmAlertText({ type: 'text', value: marker })],
                  type: 'paragraph',
                },
                ...blocks,
              ],
              type: 'blockquote',
            };
          },
          node: 'blockquote',
          priority: 5,
        },
        {
          decode: ({
            decode,
            isBlock,
            isInline,
            marks,
            node,
            readTagAttributes,
            registry,
          }: any) => {
            const { properties } = readTagAttributes();
            const children = groupMarkdownInlineRuns(
              decode(node.children, marks),
              {
                defaultEmpty: true,
                isBlock: (child) => !isInline(child) && isBlock(child),
                paragraphType: getMarkdownParagraphType(registry),
              }
            );
            return {
              ...properties,
              children,
              type,
            };
          },
          encode: ({ encodeFlow, encodeNodeAttributes, node }: any) => ({
            attributes: encodeNodeAttributes(),
            children: encodeFlow(node.children),
            name: type,
            type: 'mdxJsxFlowElement',
          }),
          priority: 0,
          tag: type,
        },
      ]
    );
  }

  if (has(PLUGINS.column)) {
    const type = typeOf(PLUGINS.column) ?? 'column';
    pushElement(PLUGINS.column, type, ['width'], {
      tag: type,
      encode: ({ encodeFlow, encodeNodeAttributes, node }) => ({
        attributes: encodeNodeAttributes(),
        children: encodeFlow(node.children),
        name: type,
        type: 'mdxJsxFlowElement',
      }),
      decode: ({
        decode,
        isBlock,
        isInline,
        marks,
        node,
        readTagAttributes,
        registry,
      }) => ({
        ...readTagAttributes().properties,
        children: groupMarkdownInlineRuns(decode(node.children, marks), {
          defaultEmpty: true,
          isBlock: (child) => !isInline(child) && isBlock(child),
          paragraphType: getMarkdownParagraphType(registry),
        }),
        type,
      }),
    });
  }
  if (has(PLUGINS.columnGroup)) {
    const type = typeOf(PLUGINS.columnGroup) ?? 'columnGroup';
    pushElement(PLUGINS.columnGroup, type, [], { tag: type });
  }

  if (has(PLUGINS.date)) {
    const type = typeOf(PLUGINS.date) ?? 'date';
    pushElement(PLUGINS.date, type, ['value'], {
      decode: ({ node, readTagAttributes }: any) => {
        const { attributes, properties } = readTagAttributes();
        const firstChild = node.children[0];
        const value =
          typeof attributes.text === 'string'
            ? attributes.text
            : readDateText(
                typeof properties.value === 'string'
                  ? properties.value
                  : firstChild?.type === 'text'
                    ? firstChild.value
                    : ''
              );

        if (!value.trim()) return undefined;
        return {
          children: [{ text: '' }],
          type,
          value,
        };
      },
      encode: ({ encodeAttributes, node, preserve }: any) => {
        const { value } = node;
        if (isCanonicalDateValue(value)) {
          return {
            attributes: encodeAttributes({ value }),
            children: [],
            name: type,
            type: 'mdxJsxTextElement',
          };
        }
        preserve('value');
        return {
          attributes: [{ name: 'text', type: 'mdxJsxAttribute', value }],
          children: [],
          name: type,
          type: 'mdxJsxTextElement',
        };
      },
      tag: type,
    });
  }

  if (has(PLUGINS.detailsSummary)) {
    const type = typeOf(PLUGINS.detailsSummary) ?? 'summary';
    pushElement(PLUGINS.detailsSummary, type, ['level'], {
      decode: ({
        caption,
        decode,
        isInline,
        node,
        readTagAttributes,
        report,
        schema: formatSchema,
      }: any) => {
        const [paragraph, ...rest] = node.children;
        const phrasing =
          paragraph?.type === 'paragraph' && rest.length === 0
            ? paragraph.children
            : [];
        const open = phrasing[0];
        const close = phrasing.at(-1);
        const level =
          phrasing.length > 1 && open?.type === 'html'
            ? Number(/^<h([1-6])>$/i.exec(open.value)?.[1])
            : undefined;
        const heading =
          isHeadingLevel(level) &&
          close?.type === 'html' &&
          close.value.toLowerCase() === `</h${level}>`;
        const { properties } = readTagAttributes();
        const decoded = decode(
          heading
            ? [{ children: phrasing.slice(1, -1), type: 'paragraph' }]
            : node.children
        );
        let children = caption(decoded);
        if (!children) {
          const {
            children: flattenedChildren,
            droppedVoid,
            keptFallback,
          } = flattenSummaryChildren(decoded, isInline, (element) => {
            const behavior = formatSchema.element(element.type)?.behavior;
            return Boolean(behavior?.void || behavior?.object);
          });
          if (droppedVoid) {
            report({
              action: keptFallback ? 'replaced' : 'dropped',
              kind: 'element',
              message: `<${type}> cannot contain block media or void elements.`,
              nodeType: type,
            });
          } else {
            report({
              action: 'unwrapped',
              kind: 'property',
              message: `<${type}> block boundaries were flattened into line breaks.`,
              nodeType: type,
            });
          }
          children = flattenedChildren;
        }
        const titleLevel = heading ? level : properties.level;
        return {
          ...(isHeadingLevel(titleLevel) ? { level: titleLevel } : {}),
          children: [...children],
          type,
        };
      },
      encode: ({
        encodeNodeAttributes,
        encodePhrasing,
        node,
        preserve,
        readPlainInline,
      }: any) => {
        const content =
          readPlainInline(node.children) === ''
            ? []
            : encodePhrasing(node.children);
        const headed = Boolean(node.level) && !breaksHeadedLine(content);
        const phrasing = headed
          ? [
              { type: 'html' as const, value: `<h${node.level}>` },
              ...content,
              { type: 'html' as const, value: `</h${node.level}>` },
            ]
          : content;
        if (node.level) preserve('level');
        return {
          attributes: encodeNodeAttributes().filter(
            (attribute: any) =>
              !headed || !('name' in attribute && attribute.name === 'level')
          ),
          children:
            phrasing.length > 0
              ? [{ children: phrasing, type: 'paragraph' }]
              : [],
          name: type,
          type: 'mdxJsxFlowElement',
        };
      },
      tag: type,
    });
  }

  if (has(PLUGINS.details)) {
    const type = typeOf(PLUGINS.details) ?? 'details';
    pushElement(PLUGINS.details, type, [], {
      decode: ({
        decode,
        isInline,
        node,
        readTagAttributes,
        registry,
        report,
      }: any) => {
        const summaryType = registry.type(PLUGINS.detailsSummary) ?? 'summary';
        const paragraphType = registry.type(PLUGINS.paragraph) ?? 'paragraph';
        const { properties } = readTagAttributes();
        const decoded = groupMarkdownInlineRuns(decode(node.children), {
          isBlock: (child) => !isInline(child),
          paragraphType,
        });
        let summary: Descendant | undefined;
        const body: Descendant[] = [];

        for (const child of decoded) {
          if (ElementApi.isElement(child) && child.type === summaryType) {
            if (!summary) {
              summary = child;
            } else {
              report({
                action: 'replaced',
                kind: 'property',
                message: `Extra <${summaryType}> inside <${type}> was converted to a paragraph.`,
                nodeType: summaryType,
              });
              body.push({
                children: child.children,
                type: paragraphType,
              });
            }
          } else {
            body.push(child);
          }
        }

        return {
          ...properties,
          children: [
            summary ?? { children: [{ text: '' }], type: summaryType },
            ...(body.length > 0
              ? body
              : [{ children: [{ text: '' }], type: paragraphType }]),
          ],
          type,
        };
      },
      encode: ({ encodeFlow, encodeNodeAttributes, node }: any) => ({
        attributes: encodeNodeAttributes(),
        children: encodeFlow(node.children),
        name: type,
        type: 'mdxJsxFlowElement',
      }),
      tag: type,
    });
  }

  if (has(PLUGINS.footnoteDefinition)) {
    const type = typeOf(PLUGINS.footnoteDefinition) ?? 'footnoteDefinition';
    pushElement(PLUGINS.footnoteDefinition, type, ['ref'], {
      decode: ({ decode, isInline, marks, node, registry }) => {
        const ref = node.label ?? node.identifier;
        if (!isNonBlankString(ref)) return undefined;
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
      encode: ({ encodeFlow, node, preserve }: any) => {
        preserve('ref');
        return {
          children: encodeFlow(node.children),
          identifier: node.ref,
          type: 'footnoteDefinition',
        };
      },
      node: 'footnoteDefinition',
    });
  }

  if (has(PLUGINS.footnote)) {
    const type = typeOf(PLUGINS.footnote) ?? 'footnoteReference';
    pushElement(PLUGINS.footnote, type, ['ref'], {
      decode: ({ node }) => {
        const ref = node.label ?? node.identifier;
        return isNonBlankString(ref)
          ? { children: [{ text: '' }], ref, type }
          : undefined;
      },
      encode: ({ node, preserve }: any) => {
        preserve('ref');
        return { identifier: node.ref, type: 'footnoteReference' };
      },
      node: 'footnoteReference',
    });
  }

  if (has(PLUGINS.image)) {
    const type = typeOf(PLUGINS.image) ?? 'image';
    const imageAttributes = { naturalHeight: 'height', url: 'src' };
    pushElement(
      PLUGINS.image,
      type,
      [
        'url',
        'width',
        'alt',
        'naturalHeight',
        'title',
        'align',
        'caption',
        'crop',
        'wrap',
        'wrapMargin',
      ],
      [
        {
          decode: ({ node }) => ({
            ...(node.alt === null || node.alt === undefined
              ? {}
              : { alt: node.alt }),
            ...(node.title ? { title: node.title } : {}),
            children: [{ text: '' }],
            type,
            url: node.url,
          }),
          node: 'image',
        },
        {
          attributes: imageAttributes,
          decode: ({
            caption,
            decode,
            node,
            readTagAttributes,
            refuse,
            registry,
            report,
          }: any) => {
            const { attributes, properties } = readTagAttributes();
            const captionChildren =
              node.children.length > 0
                ? caption(decode(node.children))
                : [{ text: '' }];
            if (!captionChildren) {
              return refuse(
                'Media captions must contain one Markdown paragraph.'
              );
            }
            if (
              typeof attributes.src === 'string' &&
              typeof properties.url !== 'string'
            ) {
              if (!isScriptUrl(attributes.src)) {
                report({
                  action: 'unwrapped',
                  kind: 'element',
                  message: `Markdown <img> destination "${attributes.src}" is not allowed.`,
                  nodeType: 'img',
                });
              }
              const paraType = getMarkdownParagraphType(registry);
              const altText =
                typeof properties.alt === 'string' && properties.alt.length > 0
                  ? properties.alt
                  : '';
              const fallbackText = captionChildren.some(
                (c: Descendant) => !TextApi.isText(c) || c.text.length > 0
              )
                ? captionChildren
                : altText
                  ? [{ text: altText }]
                  : [];
              if (fallbackText.length === 0) return [];
              return { children: fallbackText, type: paraType };
            }
            return {
              ...properties,
              children: captionChildren,
              type,
              url: typeof properties.url === 'string' ? properties.url : '',
            };
          },
          encode: ({
            encodeNodeAttributes,
            encodePhrasing,
            node,
            readPlainInline,
          }: any) => {
            const { alt, children, title, url } = node;
            const plainCaption = readPlainInline(children);
            const attributes = encodeNodeAttributes();
            const needsTag = attributes.some(
              ({ name }: { name: string }) =>
                name !== 'alt' && name !== 'src' && name !== 'title'
            );

            if (plainCaption !== '') {
              const serializedChildren =
                plainCaption === null
                  ? encodePhrasing(children)
                  : [{ type: 'text' as const, value: plainCaption }];

              return {
                attributes: [],
                children: [
                  {
                    attributes,
                    children: [],
                    name: 'img',
                    type: 'mdxJsxFlowElement',
                  },
                  {
                    attributes: [],
                    children: [
                      { children: serializedChildren, type: 'paragraph' },
                    ],
                    name: 'figcaption',
                    type: 'mdxJsxFlowElement',
                  },
                ],
                name: 'figure',
                type: 'mdxJsxFlowElement',
              };
            }

            if (needsTag) {
              return {
                attributes,
                children: [],
                name: 'img',
                type: 'mdxJsxFlowElement',
              };
            }

            return {
              children: [
                {
                  alt: alt ?? '',
                  title,
                  type: 'image',
                  url: typeof url === 'string' ? url : '',
                },
              ],
              type: 'paragraph',
            };
          },
          tag: 'img',
        },
        {
          attributes: imageAttributes,
          decode: ({
            caption,
            decode,
            node,
            readTagAttributes,
            refuse,
            registry,
            report,
          }: any) => {
            const [image, figcaption] = node.children;
            if (
              node.children.length > 2 ||
              image?.type !== 'mdxJsxFlowElement' ||
              image.name !== 'img' ||
              image.children.length > 0 ||
              (figcaption &&
                (figcaption.type !== 'mdxJsxFlowElement' ||
                  figcaption.name !== 'figcaption'))
            ) {
              return undefined;
            }
            const captionChildren =
              figcaption && figcaption.children.length > 0
                ? caption(decode(figcaption.children))
                : [{ text: '' }];
            if (!captionChildren) {
              return refuse(
                'Media captions must contain one Markdown paragraph.'
              );
            }
            const aliasedProps = new Set<string>(Object.keys(imageAttributes));
            const aliasByAttribute = new Map<string, string>(
              Object.entries(imageAttributes).map(([prop, attr]) => [
                attr,
                prop,
              ])
            );
            const reportIgnoredWrapperAttributes = (
              target: { readonly name?: string | null },
              decoded: {
                readonly attributes: Readonly<Record<string, string | true>>;
                readonly properties: Readonly<Record<string, unknown>>;
              }
            ) => {
              for (const [k, v] of Object.entries(decoded.attributes)) {
                if (aliasedProps.has(k) && !aliasByAttribute.has(k)) {
                  continue;
                }
                const ownedKey = aliasByAttribute.get(k) ?? k;
                if (
                  k === 'src' &&
                  typeof decoded.properties.url !== 'string' &&
                  !(typeof v === 'string' && isScriptUrl(v))
                ) {
                  report({
                    key: 'src',
                    message: `Markdown attribute "src" on <${target.name}> is not supported and was omitted.`,
                  });
                  continue;
                }
                if (Object.hasOwn(decoded.properties, ownedKey)) {
                  report({
                    key: k,
                    message: `Markdown attribute "${k}" on <${target.name}> is not supported and was omitted.`,
                  });
                }
              }
            };
            reportIgnoredWrapperAttributes(node, readTagAttributes());
            if (figcaption) {
              reportIgnoredWrapperAttributes(
                figcaption,
                readTagAttributes(figcaption)
              );
            }
            const { attributes, properties } = readTagAttributes(image);
            if (
              typeof attributes.src === 'string' &&
              typeof properties.url !== 'string'
            ) {
              if (!isScriptUrl(attributes.src)) {
                report({
                  action: 'unwrapped',
                  kind: 'element',
                  message: `Markdown <figure> <img> destination "${attributes.src}" is not allowed.`,
                  nodeType: 'figure',
                });
              }
              const paraType = getMarkdownParagraphType(registry);
              const altText =
                typeof properties.alt === 'string' && properties.alt.length > 0
                  ? properties.alt
                  : '';
              const fallbackText = captionChildren.some(
                (c: Descendant) => !TextApi.isText(c) || c.text.length > 0
              )
                ? captionChildren
                : altText
                  ? [{ text: altText }]
                  : [];
              return fallbackText.length > 0
                ? { children: fallbackText, type: paraType }
                : [];
            }
            return {
              ...properties,
              children: captionChildren,
              type,
              url: typeof properties.url === 'string' ? properties.url : '',
            };
          },
          nestedTags: ['figcaption'],
          tag: 'figure',
        },
      ]
    );
  }

  for (const mediaKey of [
    PLUGINS.video,
    PLUGINS.audio,
    PLUGINS.file,
    PLUGINS.mediaEmbed,
  ] as const) {
    if (has(mediaKey)) {
      const type = typeOf(mediaKey) ?? mediaKey;
      pushElement(
        mediaKey,
        type,
        ['url', 'width', 'align', 'name', 'provider', 'sourceUrl'],
        {
          attributes: { url: 'src' },
          tag: type,
        }
      );
    }
  }

  if (has(PLUGINS.mention)) {
    const type = typeOf(PLUGINS.mention) ?? 'mention';
    pushElement(PLUGINS.mention, type, ['ref', 'label'], {
      decode: ({ decode, marks, node, report }) => {
        if (!node.url.startsWith(MENTION_URL_PREFIX)) return undefined;
        const ref = decodeUriComponentSafe(
          node.url.slice(MENTION_URL_PREFIX.length)
        );
        if (!isNonBlankString(ref)) return undefined;

        if (node.children.length === 0) {
          return {
            children: [{ ...marks, text: '' }],
            ref,
            type,
          };
        }

        const decoded = decode(node.children, marks);
        const leaves: TextNode[] = [];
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
              'Markdown mention link cannot contain non-text inline elements.',
            nodeType: 'link',
          });
        }

        const rawLabel = leaves.map((leaf) => leaf.text).join('');
        const nonEmptyLeaves = leaves.filter((leaf) => leaf.text.length > 0);
        let resolvedMarks: Record<string, unknown>;

        if (nonEmptyLeaves.length === 0) {
          resolvedMarks = { ...marks };
        } else {
          const firstEntries = getLeafMarkEntries(nonEmptyLeaves[0]);
          const shared: Record<string, unknown> = {};

          for (const [k, v] of firstEntries) {
            if (
              nonEmptyLeaves.every(
                (leaf) => Object.hasOwn(leaf, k) && Object.is(leaf[k], v)
              )
            ) {
              shared[k] = v;
            }
          }

          const hasPartialMarks = nonEmptyLeaves.some((leaf) =>
            getLeafMarkEntries(leaf).some(
              ([k, v]) => !Object.hasOwn(shared, k) || !Object.is(shared[k], v)
            )
          );

          if (hasPartialMarks) {
            report({
              action: 'dropped',
              kind: 'property' as 'element',
              message:
                'Markdown mention link cannot preserve partial formatting across its label.',
              nodeType: 'link',
            });
          }

          resolvedMarks = shared;
        }

        return {
          ...(isNonBlankString(rawLabel) && rawLabel !== ref
            ? { label: rawLabel }
            : {}),
          children: [{ ...resolvedMarks, text: '' }],
          ref,
          type,
        };
      },
      encode: ({ encodePhrasing, node, preserve }: any) => {
        const ref = typeof node.ref === 'string' ? node.ref : '';
        const label =
          typeof node.label === 'string' && node.label.trim().length > 0
            ? node.label
            : ref;
        const firstLeaf = TextApi.isText(node.children[0])
          ? node.children[0]
          : { text: '' };
        preserve('ref');
        preserve('label');
        return {
          children: encodePhrasing([{ ...firstLeaf, text: label }]),
          type: 'link',
          url: `${MENTION_URL_PREFIX}${encodeRefComponent(ref)}`,
        };
      },
      node: 'link',
      priority: 10,
    });
  }

  if (has(PLUGINS.reference)) {
    const type = typeOf(PLUGINS.reference) ?? 'reference';
    pushElement(
      PLUGINS.reference,
      type,
      [
        'ref',
        'alias',
        'blockId',
        'embed',
        'heading',
        'label',
        'quote',
        'revision',
        'root',
      ],
      [
        {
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
                const k = decodeReferenceComponent(rawKey);
                const v = decodeReferenceComponent(rawVal);
                if (k === null || v === null) return undefined;
                switch (k) {
                  case 'root': {
                    if (isValidReferenceString(v)) root = v;
                    break;
                  }
                  case 'rev': {
                    if (isValidReferenceString(v)) revision = v;
                    break;
                  }
                  case 'label': {
                    if (isValidReferenceString(v)) queryLabel = v;
                    break;
                  }
                  case 'alias': {
                    if (v === '1') hasAliasFlag = true;
                    break;
                  }
                  case 'embed': {
                    if (v === '1' || v === 'true') embed = true;
                    break;
                  }
                  case 'heading': {
                    if (isValidReferenceString(v)) heading = v;
                    break;
                  }
                  case 'quote': {
                    const normalized = normalizeReferenceQuote(v);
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

            const buildNode = (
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
              type,
            });

            if (node.children.length === 0) {
              return buildNode(marks, undefined, queryLabel);
            }

            const decoded = decode(node.children, marks);
            const leaves: TextNode[] = [];
            let hasNonText = false;
            for (const child of decoded) {
              if (TextApi.isText(child)) leaves.push(child);
              else hasNonText = true;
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
            let resolvedMarks: Record<string, unknown> = { ...marks };
            if (nonEmptyLeaves.length > 0) {
              const firstEntries = getLeafMarkEntries(nonEmptyLeaves[0]);
              const shared: Record<string, unknown> = {};
              for (const [k, v] of firstEntries) {
                if (
                  nonEmptyLeaves.every(
                    (leaf) => Object.hasOwn(leaf, k) && Object.is(leaf[k], v)
                  )
                ) {
                  shared[k] = v;
                }
              }
              const hasPartial = nonEmptyLeaves.some((leaf) =>
                getLeafMarkEntries(leaf).some(
                  ([k, v]) =>
                    !Object.hasOwn(shared, k) || !Object.is(shared[k], v)
                )
              );
              if (hasPartial) {
                report({
                  action: 'dropped',
                  kind: 'property' as 'element',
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
              if (isValidReferenceString(rawDisplay)) alias = rawDisplay;
              label = queryLabel;
            } else {
              label =
                queryLabel ??
                (isValidReferenceString(rawDisplay) && rawDisplay !== ref
                  ? rawDisplay
                  : undefined);
            }
            return buildNode(resolvedMarks, alias, label);
          },
          encode: ({ encodePhrasing, node, pluginState, preserve }: any) => {
            const markdownFormat = (
              pluginState as { readonly markdownFormat?: string } | undefined
            )?.markdownFormat;
            const leaf = TextApi.isText(node.children[0])
              ? node.children[0]
              : { text: '' };
            const hasMarks = getLeafMarkEntries(leaf).length > 0;
            const canUseWikilink =
              markdownFormat === 'wikilink' &&
              !hasMarks &&
              !node.root &&
              !node.revision &&
              !node.label &&
              !node.quote &&
              !(node.heading && node.blockId) &&
              typeof node.ref === 'string' &&
              !/[\n\r|\]#[\\]/.test(node.ref) &&
              (!node.heading || !/[\n\r|\][#\\]/.test(node.heading)) &&
              (!node.blockId || !/[\n\r|\][#^\\]/.test(node.blockId)) &&
              (!node.alias || !/[\n\r|\][\\]/.test(node.alias));

            if (canUseWikilink) {
              preserve('ref');
              if (node.alias) preserve('alias');
              if (node.blockId) preserve('blockId');
              if (node.embed) preserve('embed');
              if (node.heading) preserve('heading');
              return {
                ...(node.alias ? { alias: node.alias } : {}),
                ...(node.blockId ? { blockId: node.blockId } : {}),
                ...(node.embed ? { embed: true } : {}),
                ...(node.heading ? { heading: node.heading } : {}),
                target: node.ref,
                type: 'wikilink',
              };
            }

            preserve('ref');
            const params: string[] = [];
            if (node.root) {
              preserve('root');
              params.push(`root=${encodeReferenceComponent(node.root)}`);
            }
            if (node.revision) {
              preserve('revision');
              params.push(`rev=${encodeReferenceComponent(node.revision)}`);
            }
            if (node.heading) {
              preserve('heading');
              params.push(`heading=${encodeReferenceComponent(node.heading)}`);
            }
            if (node.embed) {
              preserve('embed');
              params.push('embed=1');
            }
            if (node.alias) {
              preserve('alias');
              params.push('alias=1');
              if (node.label) {
                preserve('label');
                params.push(`label=${encodeReferenceComponent(node.label)}`);
              }
            } else if (node.label) {
              preserve('label');
              if (node.label === node.ref) {
                params.push(`label=${encodeReferenceComponent(node.label)}`);
              }
            }
            let title: string | undefined;
            if (node.quote) {
              preserve('quote');
              const quote = normalizeReferenceQuote(node.quote);
              if (quote.includes('\n')) {
                params.push(`quote=${encodeReferenceComponent(quote)}`);
              } else title = quote;
            }
            const encodedRef = encodeReferenceComponent(node.ref);
            const query = params.length > 0 ? `?${params.join('&')}` : '';
            const fragment = node.blockId
              ? `#${encodeReferenceComponent(node.blockId)}`
              : '';
            if (node.blockId) preserve('blockId');
            const text = node.alias ?? node.label ?? node.ref;
            const children = encodePhrasing([{ ...leaf, text }]);
            const url = `${REFERENCE_URL_PREFIX}${encodedRef}${query}${fragment}`;
            return {
              children,
              ...(title !== undefined ? { title } : {}),
              type: 'link',
              url,
            };
          },
          node: 'link',
          priority: 11,
        },
        {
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
          node: 'wikilink',
          priority: 11,
        },
      ]
    );
  }

  if (has(PLUGINS.equation)) {
    const type = typeOf(PLUGINS.equation) ?? 'equation';
    pushElement(PLUGINS.equation, type, ['latex'], {
      decode: ({ node }) => ({
        children: [{ text: '' }],
        latex: node.value,
        type,
      }),
      encode: ({ node, preserve }: any) => {
        preserve('latex');
        const value =
          typeof node.latex === 'string'
            ? node.latex
            : typeof node.texExpression === 'string'
              ? node.texExpression
              : typeof node.tex === 'string'
                ? node.tex
                : '';
        return { type: 'math', value };
      },
      node: 'math',
    });
  } else if (host.fallbackMath) {
    pushElement(PLUGINS.equation, 'equation', ['latex', 'tex'], {
      decode: ({ node }) => ({
        children: [{ text: '' }],
        latex: node.value,
        tex: node.value,
        type: 'equation',
      }),
      node: 'math',
    });
  }

  if (has(PLUGINS.inlineEquation)) {
    const type = typeOf(PLUGINS.inlineEquation) ?? 'inlineEquation';
    pushElement(PLUGINS.inlineEquation, type, ['latex'], {
      decode: ({ node }) => ({
        children: [{ text: '' }],
        latex: node.value,
        type,
      }),
      encode: ({ node, preserve }: any) => {
        preserve('latex');
        const value =
          typeof node.latex === 'string'
            ? node.latex
            : typeof node.texExpression === 'string'
              ? node.texExpression
              : typeof node.tex === 'string'
                ? node.tex
                : '';
        return { type: 'inlineMath', value };
      },
      node: 'inlineMath',
    });
  } else if (host.fallbackMath) {
    pushElement(PLUGINS.inlineEquation, 'inlineEquation', ['latex', 'tex'], {
      decode: ({ node }) => ({
        children: [{ text: '' }],
        latex: node.value,
        tex: node.value,
        type: 'inlineEquation',
      }),
      node: 'inlineMath',
    });
  }

  if (has(PLUGINS.tableCell)) {
    const type = typeOf(PLUGINS.tableCell) ?? 'tableCell';
    pushElement(
      PLUGINS.tableCell,
      type,
      ['header', 'colSpan', 'rowSpan', 'background'],
      {
        encode: ({ encodeLine, node, path, preserve }: any) => {
          if (getSpanInt(node, 'colSpan') === 1) preserve('colSpan');
          if (getSpanInt(node, 'rowSpan') === 1) preserve('rowSpan');
          if ((path.at(-2) === 0) === (node.header === true)) {
            preserve('header');
          }
          return { children: encodeLine(node.children), type: 'tableCell' };
        },
      }
    );
  }

  if (has(PLUGINS.tableRow)) {
    const type = typeOf(PLUGINS.tableRow) ?? 'tableRow';
    pushElement(PLUGINS.tableRow, type, ['height'], {
      encode: ({ encode, node, refuse }: any) => {
        const children = encode(node.children);
        if (!children.every((child: any) => child.type === 'tableCell')) {
          throw new Error('Markdown table rows can only contain table cells.');
        }
        if (children.length !== node.children.length) {
          return refuse(
            'Markdown table row contains a cell it cannot represent.'
          );
        }
        return { children, type: 'tableRow' };
      },
    });
  }

  if (has(PLUGINS.table)) {
    const type = typeOf(PLUGINS.table) ?? 'table';
    pushElement(PLUGINS.table, type, ['colSizes'], {
      decode: ({
        decodeLine,
        marks,
        node,
        registry,
        report,
        schema: formatSchema,
      }: any) => {
        const cellType = registry.type(PLUGINS.tableCell);
        const paragraphType = registry.type(PLUGINS.paragraph);
        const rowType = registry.type(PLUGINS.tableRow);

        if (!cellType || !paragraphType || !rowType) {
          throw new Error(
            'Table Markdown decoding requires table cells, table rows, and paragraphs.'
          );
        }
        const columnAligns = node.align ?? [];
        let omittedAlign = false;
        const applyColumnAlign = (
          blocks: readonly Descendant[],
          colIndex: number
        ): Descendant[] => {
          const align = columnAligns[colIndex];
          if (align !== 'left' && align !== 'center' && align !== 'right') {
            return [...blocks];
          }
          return blocks.map((block) => {
            if (!ElementApi.isElement(block)) return block;
            const prop = formatSchema.property({
              key: 'textAlign',
              placement: 'element',
              type: block.type,
            });
            if (!prop) {
              omittedAlign = true;
              return block;
            }
            return Reflect.get(block, 'textAlign') === undefined
              ? { ...block, textAlign: align }
              : block;
          });
        };

        const width = Math.max(
          0,
          ...node.children.map((row: TableRow) => row.children.length)
        );
        const emptyCell = (rowIndex: number, colIndex: number) => ({
          children: applyColumnAlign(
            [{ children: [{ text: '' }], type: paragraphType }],
            colIndex
          ),
          ...(rowIndex === 0 ? { header: true } : {}),
          type: cellType,
        });
        const rows = node.children.map((row: TableRow, rowIndex: number) => ({
          children: [
            ...row.children.map((cell: TableCell, colIndex: number) => {
              const children = decodeLine(cell.children, marks);
              return children.length > 0
                ? {
                    children: applyColumnAlign(children, colIndex),
                    ...(rowIndex === 0 ? { header: true } : {}),
                    type: cellType,
                  }
                : emptyCell(rowIndex, colIndex);
            }),
            ...Array.from(
              { length: width - row.children.length },
              (_, offset) => emptyCell(rowIndex, row.children.length + offset)
            ),
          ],
          type: rowType,
        }));

        if (omittedAlign) {
          report({
            key: 'align',
            message:
              'Markdown table column alignment was omitted because the installed schema does not support textAlign on all column blocks.',
          });
        }

        return { children: rows, type };
      },
      encode: ({ encode, node, refuse }: any) => {
        const layout = compileDetachedTableGrid(node, MAX_MERGED_EMPTY_CELLS);
        if (layout.kind === 'too-large') {
          return refuse(
            `Markdown table would need more than ${MAX_MERGED_EMPTY_CELLS} empty cells to write its merged cells.`
          );
        }

        const rows = node.children.filter(
          (child: Descendant): child is ElementNode =>
            ElementApi.isElement(child)
        );
        const colCount =
          layout.kind === 'merged'
            ? layout.grid.width
            : Math.max(
                0,
                ...rows.map((row: ElementNode) => row.children.length)
              );
        const columnAlign: Array<'center' | 'left' | 'right' | null> =
          Array.from({ length: colCount }, () => null);
        const preservedAlignBlocks: ElementNode[] = [];

        for (let col = 0; col < colCount; col += 1) {
          let uniform: 'center' | 'left' | 'right' | null | undefined;
          const blocksToPreserve: ElementNode[] = [];
          let eligible = true;

          for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
            const row = rows[rowIndex];
            let candidate: Descendant | undefined;
            if (layout.kind === 'merged') {
              const anchor = layout.grid.slots[rowIndex]?.[col];
              if (!anchor || anchor.row !== rowIndex || anchor.col !== col) {
                continue;
              }
              candidate = row.children[anchor.cellIndex];
              if (!ElementApi.isElement(candidate)) {
                eligible = false;
                break;
              }
            } else {
              candidate = row.children[col];
              if (!ElementApi.isElement(candidate)) continue;
            }
            const cell = candidate;
            for (const child of cell.children) {
              if (!ElementApi.isElement(child)) continue;
              const align = Reflect.get(child, 'textAlign');
              if (align !== 'left' && align !== 'center' && align !== 'right') {
                eligible = false;
                break;
              }
              if (uniform === undefined) uniform = align;
              else if (uniform !== align) {
                eligible = false;
                break;
              }
              blocksToPreserve.push(child);
            }
            if (!eligible) break;
          }

          if (eligible && uniform && blocksToPreserve.length > 0) {
            columnAlign[col] = uniform;
            preservedAlignBlocks.push(...blocksToPreserve);
          }
        }

        const children = withPreservedMarkdownProperties(
          preservedAlignBlocks,
          'textAlign',
          () => encode(node.children)
        );
        if (!children.every((child: any) => child.type === 'tableRow')) {
          throw new Error('Markdown tables can only contain table rows.');
        }
        if (children.length !== node.children.length) {
          return refuse('Markdown table contains a row it cannot represent.');
        }

        return {
          ...(columnAlign.some(Boolean) ? { align: columnAlign } : {}),
          children:
            layout.kind === 'merged'
              ? children.map((row: any, rowIndex: number) => ({
                  ...row,
                  children: layout.grid.slots[rowIndex].map((anchor, col) =>
                    anchor?.row === rowIndex && anchor.col === col
                      ? row.children[anchor.cellIndex]
                      : { children: [], type: 'tableCell' as const }
                  ),
                }))
              : children,
          type: 'table',
        };
      },
      node: 'table',
    });
  }

  if (has(PLUGINS.toc)) {
    const type = typeOf(PLUGINS.toc) ?? 'toc';
    pushElement(PLUGINS.toc, type, [], { tag: type });
  }

  const builtinOwners = new Set(contributions.map((c) => c.owner));
  contributions.push(...collectCustomPluginMappings(host, builtinOwners));

  return contributions;
};
