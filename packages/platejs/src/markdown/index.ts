import { projectAuthoredDocument } from '../authored/projection';
import {
  decodeHtmlEntities,
  definePlugin,
  type Descendant,
  type DocumentValue,
  type EditorDocumentRecords,
  type ElementNode,
  isElementNode,
  isTextNode,
  sameValue,
} from '../core';
import { decideInterchangeUrl, sanitizeInterchangeUrl } from '../interchange';

type MarkdownInlineMathConfig = Readonly<{
  readonly singleDollar: boolean;
}>;

type MarkdownInternalParseContext = Readonly<{
  readonly allowedSchemes?: readonly string[];
  readonly math?: MarkdownInlineMathConfig;
}>;

function sanitizeMarkdownLinkUrl(
  raw: string,
  allowedSchemes?: readonly string[]
): string | null {
  if (!allowedSchemes) return sanitizeInterchangeUrl(raw);
  const decision = decideInterchangeUrl('navigation', raw, { allowedSchemes });
  return decision.ok ? decision.url : null;
}

const remarkMathPluginCache = new WeakMap<
  (...args: unknown[]) => unknown,
  boolean
>();

function hasMathFromMarkdownExtension(value: unknown): boolean {
  if (!value) return false;
  if (Array.isArray(value)) {
    return value.some(hasMathFromMarkdownExtension);
  }
  if (typeof value !== 'object') return false;
  const ext = value as Readonly<{
    readonly enter?: Readonly<Record<string, unknown>>;
    readonly exit?: Readonly<Record<string, unknown>>;
  }>;
  return (
    typeof ext.enter?.mathFlow === 'function' ||
    typeof ext.enter?.mathText === 'function' ||
    typeof ext.exit?.mathFlow === 'function' ||
    typeof ext.exit?.mathText === 'function'
  );
}

function hasMathToMarkdownExtension(value: unknown): boolean {
  if (!value) return false;
  if (Array.isArray(value)) {
    return value.some(hasMathToMarkdownExtension);
  }
  if (typeof value !== 'object') return false;
  const ext = value as Readonly<{
    readonly extensions?: readonly unknown[];
    readonly handlers?: Readonly<Record<string, unknown>>;
  }>;
  if (
    typeof ext.handlers?.math === 'function' ||
    typeof ext.handlers?.inlineMath === 'function'
  ) {
    return true;
  }
  return Array.isArray(ext.extensions)
    ? ext.extensions.some(hasMathToMarkdownExtension)
    : false;
}

function isRemarkMathPlugin(fn: (...args: unknown[]) => unknown): boolean {
  if (fn.name === 'remarkMath') return true;
  const cached = remarkMathPluginCache.get(fn);
  if (cached !== undefined) return cached;
  const data: Record<string, unknown> = {};
  const probe = {
    data: (...args: unknown[]) => {
      if (args.length === 0) return data;
      const key = args[0];
      if (typeof key === 'string') {
        if (args.length > 1) {
          data[key] = args[1];
          return probe;
        }
        return data[key];
      }
      return data;
    },
  };
  let detected = false;
  try {
    fn.call(probe);
    detected =
      hasMathFromMarkdownExtension(data.fromMarkdownExtensions) ||
      hasMathToMarkdownExtension(data.toMarkdownExtensions);
  } catch {
    detected = false;
  }
  remarkMathPluginCache.set(fn, detected);
  return detected;
}

function hasSingleDollarMathOption(opts: unknown): boolean {
  return (
    Boolean(opts) &&
    typeof opts === 'object' &&
    typeof (opts as { readonly singleDollarTextMath?: unknown })
      .singleDollarTextMath === 'boolean'
  );
}

function readRemarkMathConfig(
  remarkPlugins: unknown
): MarkdownInlineMathConfig | undefined {
  if (!Array.isArray(remarkPlugins)) return undefined;
  let config: MarkdownInlineMathConfig | undefined;
  for (const entry of remarkPlugins) {
    let fn: unknown;
    let opts: unknown;
    if (typeof entry === 'function') {
      fn = entry;
    } else if (Array.isArray(entry)) {
      fn = entry[0];
      opts = entry[1];
    } else if (entry && typeof entry === 'object' && 'plugin' in entry) {
      const desc = entry as Readonly<{
        readonly options?: unknown;
        readonly plugin?: unknown;
      }>;
      if (Array.isArray(desc.plugin)) {
        fn = desc.plugin[0];
        opts = desc.plugin[1] ?? desc.options;
      } else {
        fn = desc.plugin;
        opts = desc.options;
      }
    }
    if (typeof fn !== 'function') continue;
    const pluginFn = fn as (...args: unknown[]) => unknown;
    if (isRemarkMathPlugin(pluginFn) || hasSingleDollarMathOption(opts)) {
      const mathOpts =
        opts && typeof opts === 'object'
          ? (opts as Readonly<{ readonly singleDollarTextMath?: boolean }>)
          : undefined;
      config = { singleDollar: mathOpts?.singleDollarTextMath !== false };
    }
  }
  return config;
}

function sanitizeMarkdownImageUrl(raw: string): string | null {
  const decision = decideInterchangeUrl('image', raw);
  return decision.ok ? decision.url : null;
}

function escapeMarkdownText(raw: string): string {
  return raw
    .replaceAll('\\', '\\\\')
    .replaceAll('`', '\\`')
    .replaceAll('<', '\\<')
    .replaceAll('>', '\\>')
    .replace(/\[(?=[^\]]*\]\(|[^\]]*\]\[|[^\]]*\]:|\^)/g, '\\[');
}

function escapeHtmlAttr(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

const unescapeMarkdownText = (raw: string): string =>
  raw.replace(/\\([\s\S])/g, '$1');

const escapeMarkdownLinkUrl = (raw: string): string =>
  raw.replace(
    /[\\()[\]<> ]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );

function sanitizeCodeFenceLang(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_+#.-]/g, '').slice(0, 32);
}

function maxBacktickRun(body: string): number {
  let maxRun = 0;
  let cur = 0;
  for (let i = 0; i < body.length; i += 1) {
    if (body.charCodeAt(i) === 96) {
      cur += 1;
      if (cur > maxRun) maxRun = cur;
    } else {
      cur = 0;
    }
  }
  return maxRun;
}

function extractRawCodeText(nodes: readonly Descendant[]): string {
  const parts: string[] = [];
  for (const node of nodes) {
    if (isTextNode(node)) {
      parts.push(node.text);
    } else if (isElementNode(node)) {
      parts.push(extractRawCodeText(node.children));
    }
  }
  const hasBlockElements = nodes.some(isElementNode);
  return hasBlockElements ? parts.join('\n') : parts.join('');
}

type MarkdownPluginNodeEncoder = (
  ctx: Readonly<{
    encodeAttributes: (
      attrs: Readonly<Record<string, unknown>>
    ) => readonly MarkdownJsxAttribute[];
    encodeNodeAttributes: () => readonly MarkdownJsxAttribute[];
    node: ElementNode;
  }>
) => unknown;

interface MarkdownJsxAttribute {
  readonly name: string;
  readonly type: 'mdxJsxAttribute';
  readonly value:
    | string
    | null
    | Readonly<{
        readonly type: 'mdxJsxAttributeValueExpression';
        readonly value: string;
      }>;
}

const SKIP_JSX_NODE_PROPS = new Set(['authored', 'children', 'id', 'type']);

function encodeMarkdownJsxAttrs(
  record: Readonly<Record<string, unknown>>,
  sortKeys = false
): MarkdownJsxAttribute[] {
  const keys = Object.keys(record);
  if (sortKeys) keys.sort();
  const out: MarkdownJsxAttribute[] = [];
  for (const key of keys) {
    if (SKIP_JSX_NODE_PROPS.has(key)) continue;
    const val = record[key];
    if (val === undefined) continue;
    out.push({
      name: key,
      type: 'mdxJsxAttribute',
      value:
        typeof val === 'string'
          ? val
          : {
              type: 'mdxJsxAttributeValueExpression',
              value: JSON.stringify(val),
            },
    });
  }
  return out;
}

function formatMarkdownJsxAttributes(attrs: readonly unknown[]): string {
  const deduped: Array<Readonly<{ name: string; value: unknown }>> = [];
  const indexByName = new Map<string, number>();
  for (const raw of attrs) {
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as { readonly name?: unknown; readonly value?: unknown };
    if (typeof rec.name !== 'string' || rec.name.length === 0) continue;
    const existingIdx = indexByName.get(rec.name);
    if (existingIdx !== undefined) {
      deduped.splice(existingIdx, 1);
      for (const [k, idx] of indexByName) {
        if (idx > existingIdx) indexByName.set(k, idx - 1);
      }
    }
    indexByName.set(rec.name, deduped.length);
    deduped.push({ name: rec.name, value: rec.value });
  }
  const parts: string[] = [];
  for (const attr of deduped) {
    if (typeof attr.value === 'string') {
      parts.push(`${attr.name}="${escapeHtmlAttr(attr.value)}"`);
    } else if (
      attr.value &&
      typeof attr.value === 'object' &&
      typeof (attr.value as { readonly value?: unknown }).value === 'string'
    ) {
      parts.push(
        `${attr.name}={${(attr.value as { readonly value: string }).value}}`
      );
    } else if (attr.value === null || attr.value === undefined) {
      parts.push(attr.name);
    }
  }
  return parts.length > 0 ? ` ${parts.join(' ')}` : '';
}

function formatEncodedMarkdownInline(encoded: unknown): string | null {
  if (typeof encoded === 'string') return encoded;
  if (!encoded || typeof encoded !== 'object') return null;
  const rec = encoded as Record<string, unknown>;
  if (
    (rec.type === 'mdxJsxTextElement' || rec.type === 'mdxJsxFlowElement') &&
    typeof rec.name === 'string' &&
    rec.name.length > 0
  ) {
    const attrs = Array.isArray(rec.attributes)
      ? formatMarkdownJsxAttributes(rec.attributes)
      : '';
    const children = Array.isArray(rec.children)
      ? (rec.children as readonly unknown[])
      : [];
    if (children.length === 0) {
      return `<${rec.name}${attrs} />`;
    }
    const inner = children
      .map((child) => formatEncodedMarkdownInline(child) ?? '')
      .join('');
    return `<${rec.name}${attrs}>${inner}</${rec.name}>`;
  }
  if (rec.type === 'link' && typeof rec.url === 'string') {
    const label = Array.isArray(rec.children)
      ? (rec.children as readonly unknown[])
          .map((child) => formatEncodedMarkdownInline(child) ?? '')
          .join('')
      : '';
    return `[${label}](${escapeMarkdownLinkUrl(rec.url)})`;
  }
  if (rec.type === 'text' && typeof rec.value === 'string') {
    return escapeMarkdownText(rec.value);
  }
  return null;
}

function formatEncodedMarkdownBlock(encoded: unknown): string | null {
  if (encoded === null || encoded === undefined) return null;
  if (typeof encoded === 'string') return encoded;
  if (Array.isArray(encoded)) {
    const parts = encoded
      .map((item) => formatEncodedMarkdownBlock(item))
      .filter((s): s is string => s !== null && s.length > 0);
    return parts.length > 0 ? parts.join('\n\n') : null;
  }
  if (typeof encoded !== 'object') return null;
  const rec = encoded as Record<string, unknown>;
  const renderMdastChildren = (children: unknown): string => {
    if (!Array.isArray(children)) return '';
    return children
      .map((child) => {
        if (!child || typeof child !== 'object') return '';
        const c = child as Record<string, unknown>;
        if (c.type === 'text' && typeof c.value === 'string') return c.value;
        if (c.type === 'strong') {
          return `**${renderMdastChildren(c.children)}**`;
        }
        if (c.type === 'emphasis') {
          return `*${renderMdastChildren(c.children)}*`;
        }
        if (c.type === 'inlineCode' && typeof c.value === 'string') {
          return `\`${c.value}\``;
        }
        if (c.type === 'link' && typeof c.url === 'string') {
          return `[${renderMdastChildren(c.children)}](${c.url})`;
        }
        return formatEncodedMarkdownInline(c) ?? '';
      })
      .join('');
  };
  if (rec.type === 'heading') {
    const depth =
      typeof rec.depth === 'number'
        ? Math.max(1, Math.min(6, Math.floor(rec.depth)))
        : 1;
    return `${'#'.repeat(depth)} ${renderMdastChildren(rec.children)}`;
  }
  if (rec.type === 'paragraph') {
    return renderMdastChildren(rec.children);
  }
  if (rec.type === 'table' && Array.isArray(rec.children)) {
    const rows = rec.children.map((row) => {
      const cells =
        row &&
        typeof row === 'object' &&
        Array.isArray((row as { children?: unknown }).children)
          ? (row as { children: unknown[] }).children.map((cell) =>
              cell && typeof cell === 'object'
                ? renderMdastChildren(
                    (cell as { children?: unknown }).children
                  ).replaceAll('|', '\\|')
                : ''
            )
          : [];
      return cells;
    });
    if (rows.length === 0) return '';
    const colCount = Math.max(1, ...rows.map((r) => r.length));
    const fmt = (cells: readonly string[]) =>
      `| ${Array.from({ length: colCount }, (_, idx) => cells[idx] ?? '').join(' | ')} |`;
    const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
    return [fmt(rows[0]), sep, ...rows.slice(1).map(fmt)].join('\n');
  }
  return formatEncodedMarkdownInline(encoded);
}

function resolvePluginMarkdownEncoders(
  kitOrPlugins: unknown,
  editor?: unknown
): Map<string, MarkdownPluginNodeEncoder> | null {
  if (!kitOrPlugins || typeof kitOrPlugins !== 'object') return null;
  const rawList: unknown[] = [];
  const kitObj = kitOrPlugins as {
    readonly pluginsOrdered?: readonly unknown[];
  };
  if (Array.isArray(kitObj.pluginsOrdered)) {
    for (const entry of kitObj.pluginsOrdered) {
      if (entry && typeof entry === 'object' && 'handle' in entry) {
        rawList.push((entry as { readonly handle: unknown }).handle);
      } else {
        rawList.push(entry);
      }
    }
  } else if (Array.isArray(kitOrPlugins)) {
    rawList.push(...kitOrPlugins);
  }
  if (rawList.length === 0) return null;
  const map = new Map<string, MarkdownPluginNodeEncoder>();
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const handle =
      'handle' in item && item.handle && typeof item.handle === 'object'
        ? (item.handle as Record<string, unknown>)
        : (item as Record<string, unknown>);
    const spec =
      handle.spec && typeof handle.spec === 'object'
        ? (handle.spec as Record<string, unknown>)
        : undefined;
    if (!spec) continue;
    const nodeType =
      (typeof (spec.node as { readonly type?: unknown } | undefined)?.type ===
      'string'
        ? (spec.node as { readonly type: string }).type
        : undefined) ??
      (typeof (
        spec.schema as
          | { readonly element?: { readonly type?: unknown } }
          | undefined
      )?.element?.type === 'string'
        ? (spec.schema as { readonly element: { readonly type: string } })
            .element.type
        : undefined) ??
      (typeof handle.key === 'string' ? handle.key : undefined);
    if (!nodeType) continue;
    let resolvedFormats: unknown = spec.formats;
    if (typeof resolvedFormats === 'function') {
      try {
        resolvedFormats = (
          resolvedFormats as (ctx: Record<string, unknown>) => unknown
        )({
          defineFormats: <T>(x: T) => x,
          schema: { type: nodeType },
        });
      } catch {
        resolvedFormats = undefined;
      }
    }
    if (!resolvedFormats || typeof resolvedFormats !== 'object') {
      continue;
    }
    const mdFormat = (resolvedFormats as Record<string, unknown>).markdown;
    const candidates: Array<{
      readonly encode: (...args: any[]) => unknown;
      readonly priority: number;
    }> = [];
    if (Array.isArray(mdFormat)) {
      for (const entry of mdFormat) {
        if (
          entry &&
          typeof entry === 'object' &&
          typeof (entry as { encode?: unknown }).encode === 'function'
        ) {
          const prio =
            typeof (entry as { priority?: unknown }).priority === 'number'
              ? (entry as { priority: number }).priority
              : 0;
          candidates.push({
            encode: (entry as { encode: (...args: any[]) => unknown }).encode,
            priority: prio,
          });
        }
      }
    } else if (
      mdFormat &&
      typeof mdFormat === 'object' &&
      typeof (mdFormat as { encode?: unknown }).encode === 'function'
    ) {
      candidates.push({
        encode: (mdFormat as { encode: (...args: any[]) => unknown }).encode,
        priority: 0,
      });
    }
    if (candidates.length === 0) continue;
    candidates.sort((a, b) => b.priority - a.priority);
    const readPluginState = (): Record<string, unknown> => {
      if (!editor || typeof editor !== 'object') return {};
      try {
        const ed = editor as {
          readonly plugin?: (h: unknown) => {
            readonly installed?: boolean;
            readonly store?: { readonly get?: () => unknown };
          };
        };
        const inst = ed.plugin?.(handle);
        const st = inst?.installed ? inst.store?.get?.() : undefined;
        return st && typeof st === 'object'
          ? (st as Record<string, unknown>)
          : {};
      } catch {
        return {};
      }
    };
    const wrapped: MarkdownPluginNodeEncoder = (encCtx) => {
      const pluginState = readPluginState();
      const preserved = new Set<string>();
      const preserve = (key: string) => {
        preserved.add(key);
      };
      for (const candidate of candidates) {
        const res = candidate.encode({
          ...encCtx,
          pluginState,
          preserve,
        });
        if (res !== undefined) return res;
      }
      return undefined;
    };
    map.set(nodeType, wrapped);
  }
  return map.size > 0 ? map : null;
}

function serializeInline(
  nodes: readonly Descendant[],
  ctx?: MarkdownSerializeContext
): string {
  let out = '';
  for (const node of nodes) {
    if (isTextNode(node)) {
      let s: string;
      if (node.code) {
        if (node.text.length === 0) {
          s = '';
        } else {
          const fence = '`'.repeat(maxBacktickRun(node.text) + 1);
          const needsPad =
            node.text.startsWith('`') ||
            node.text.endsWith('`') ||
            (node.text.startsWith(' ') &&
              node.text.endsWith(' ') &&
              /[^ ]/.test(node.text));
          const pad = needsPad ? ' ' : '';
          s = `${fence}${pad}${node.text}${pad}${fence}`;
        }
      } else {
        s = escapeMarkdownText(node.text);
      }
      if (s.length > 0) {
        if (node.bold) s = `**${s}**`;
        if (node.italic) s = `*${s}*`;
        if (node.strikethrough) s = `~~${s}~~`;
      }
      out += s;
    } else if (isElementNode(node)) {
      if (node.type === 'reference' && typeof node.ref === 'string') {
        const prefix = node.embed ? '!' : '';
        const blockPart =
          typeof node.blockId === 'string' && node.blockId.length > 0
            ? `#^${node.blockId}`
            : '';
        const aliasPart =
          typeof node.alias === 'string' && node.alias.length > 0
            ? `|${node.alias}`
            : '';
        out += `${prefix}[[${node.ref}${blockPart}${aliasPart}]]`;
        continue;
      }
      const encoder = ctx?.markdownEncoders?.get(node.type);
      if (encoder) {
        try {
          const encoded = encoder({
            encodeAttributes: (attrs) => encodeMarkdownJsxAttrs(attrs, false),
            encodeNodeAttributes: () => encodeMarkdownJsxAttrs(node, true),
            node,
          });
          const formatted = formatEncodedMarkdownInline(encoded);
          if (formatted !== null) {
            out += formatted;
            continue;
          }
        } catch {
          // Fall through to built-in serialization if custom encoder fails
        }
      }
      if (node.type === 'link' || node.type === 'a') {
        const href =
          typeof node.url === 'string'
            ? sanitizeMarkdownLinkUrl(node.url, ctx?.allowedSchemes)
            : null;
        const label = serializeInline(node.children, ctx);
        out += href ? `[${label}](${escapeMarkdownLinkUrl(href)})` : label;
      } else if (
        node.type === 'inlineEquation' ||
        node.type === 'inline_equation'
      ) {
        const tex =
          typeof node.latex === 'string'
            ? node.latex
            : typeof node.tex === 'string'
              ? node.tex
              : '';
        out += tex.includes('$') ? `$$${tex}$$` : `$${tex}$`;
      } else if (node.type === 'img' || node.type === 'image') {
        const src =
          typeof node.url === 'string'
            ? sanitizeMarkdownImageUrl(node.url)
            : null;
        const alt =
          typeof node.alt === 'string'
            ? escapeMarkdownText(node.alt).replaceAll(']', '\\]')
            : '';
        if (src) out += `![${alt}](${escapeMarkdownLinkUrl(src)})`;
      } else if (node.type === 'mention') {
        const ref =
          typeof node.ref === 'string' && node.ref.length > 0
            ? node.ref
            : typeof node.key === 'string' && node.key.length > 0
              ? node.key
              : typeof node.value === 'string' && node.value.length > 0
                ? node.value
                : '';
        const rawLabel =
          typeof node.label === 'string' && node.label.length > 0
            ? node.label
            : typeof node.value === 'string' && node.value.length > 0
              ? node.value
              : ref;
        const escapedLabel = escapeMarkdownText(rawLabel).replaceAll(
          ']',
          '\\]'
        );
        out += ref
          ? `[${escapedLabel}](mention:${escapeMarkdownLinkUrl(ref)})`
          : escapedLabel;
      } else if (node.type === 'date') {
        const val = typeof node.value === 'string' ? node.value : '';
        out +=
          val.length > 0
            ? `<date value="${escapeHtmlAttr(val)}" />`
            : '<date />';
      } else if (node.type === 'field') {
        const nodeAttrs = encodeMarkdownJsxAttrs(node, true);
        const fieldIdAttrs =
          typeof node.fieldId === 'string'
            ? encodeMarkdownJsxAttrs({ fieldId: node.fieldId }, false)
            : [];
        const attrStr = formatMarkdownJsxAttributes([
          ...nodeAttrs,
          ...fieldIdAttrs,
        ]);
        out += `<field${attrStr} />`;
      } else {
        out += serializeInline(node.children, ctx);
      }
    }
  }
  return out;
}

function escapeLeadingParagraphSyntax(line: string): string {
  if (/^#{1,6}\s/.test(line)) return `\\${line}`;
  if (/^---+$/.test(line.trim())) return `\\${line}`;
  if (/^[-*]\s+/.test(line)) return `\\${line}`;
  if (/^\d+\.\s+/.test(line)) return line.replace(/^(\d+)\./, '$1\\.');
  return line;
}

function projectMarkdownSource(
  source: DocumentValue | readonly Descendant[],
  projection?: string
): DocumentValue | readonly Descendant[] {
  const normalized =
    projection === 'rejected'
      ? 'accepted'
      : projection === 'accepted' || projection === 'proposed'
        ? projection
        : null;
  if (!normalized) return source;
  const doc: DocumentValue = Array.isArray(source)
    ? { children: source }
    : (source as DocumentValue);
  return projectAuthoredDocument(doc, { projection: normalized }).document;
}

function frontmatterContainsClosingFence(fm: MarkdownFrontmatter): boolean {
  const fence = fm.format === 'toml' ? '+++' : '---';
  const lines = fm.value.replace(/\r\n?/g, '\n').split('\n');
  for (const line of lines) {
    if (line.replace(/[ \t]+$/, '') === fence) return true;
  }
  return false;
}

function serializeFrontmatterBlock(
  fm: MarkdownFrontmatter,
  eol = '\n'
): { readonly ok: true; readonly text: string } | { readonly ok: false } {
  if (frontmatterContainsClosingFence(fm)) {
    return { ok: false };
  }
  const fence = fm.format === 'toml' ? '+++' : '---';
  const value = fm.value.replace(/\r\n?/g, eol);
  const text =
    value.length === 0
      ? `${fence}${eol}${fence}${eol}`
      : `${fence}${eol}${value}${eol}${fence}${eol}`;
  return { ok: true, text };
}

function collectTableRows(table: ElementNode): ElementNode[] {
  const rows: ElementNode[] = [];
  for (const child of table.children) {
    if (!isElementNode(child)) continue;
    if (
      child.type === 'tr' ||
      child.type === 'tableRow' ||
      child.type === 'table-row'
    ) {
      rows.push(child);
    } else if (
      child.type === 'thead' ||
      child.type === 'tbody' ||
      child.type === 'tfoot'
    ) {
      for (const sub of child.children) if (isElementNode(sub)) rows.push(sub);
    }
  }
  return rows;
}

function resolveHeadingLevel(el: ElementNode): number | null {
  if (/^h[1-6]$/.test(el.type)) return Number(el.type.slice(1));
  if (el.type === 'heading') {
    const raw = Number(el.level);
    return Number.isFinite(raw) ? Math.min(6, Math.max(1, Math.floor(raw))) : 1;
  }
  return null;
}

function serializeTableMarkdown(
  table: ElementNode,
  ctx?: MarkdownSerializeContext
): string {
  const rows = collectTableRows(table);
  if (rows.length === 0) {
    return escapeLeadingParagraphSyntax(serializeInline(table.children, ctx));
  }
  const rowCells = rows.map((row) =>
    row.children
      .filter(isElementNode)
      .map((cell) => serializeInline(cell.children, ctx).replaceAll('|', '\\|'))
  );
  const colCount = Math.max(1, ...rowCells.map((r) => r.length));
  const formatRow = (cells: readonly string[]) =>
    `| ${Array.from({ length: colCount }, (_, idx) => cells[idx] ?? '').join(' | ')} |`;
  const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
  return [
    formatRow(rowCells[0]),
    sep,
    ...rowCells.slice(1).map(formatRow),
  ].join('\n');
}

interface MarkdownSerializeContext {
  readonly allowedSchemes?: readonly string[];
  readonly databaseSnapshots?: Readonly<Record<string, unknown>> | null;
  readonly editor?: unknown;
  readonly kit?: unknown;
  readonly markdownEncoders?: ReadonlyMap<
    string,
    MarkdownPluginNodeEncoder
  > | null;
}

function formatDatabaseSnapshotMarkdown(snapshot: unknown): string | null {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const snap = snapshot as {
    readonly properties?: ReadonlyArray<{
      readonly id?: string;
      readonly name?: string;
      readonly options?: ReadonlyArray<{
        readonly id?: string;
        readonly name?: string;
      }>;
      readonly type?: string;
    }>;
    readonly rows?: ReadonlyArray<{
      readonly cells?: Readonly<Record<string, unknown>>;
      readonly title?: string | null;
    }>;
    readonly title?: string | null;
  };
  type SnapshotProperty = NonNullable<typeof snap.properties>[number];
  const props: readonly SnapshotProperty[] = Array.isArray(snap.properties)
    ? snap.properties
    : [];
  const rows = Array.isArray(snap.rows) ? snap.rows : [];
  const propList = props.filter(
    (
      p
    ): p is SnapshotProperty & {
      readonly id: string;
    } => Boolean(p && typeof p.id === 'string' && p.type !== 'title')
  );
  const headers = [
    'Title',
    ...propList.map((p) =>
      typeof p.name === 'string' && p.name ? p.name : p.id
    ),
  ];
  const formatCell = (
    raw: unknown,
    prop?: (typeof propList)[number]
  ): string => {
    if (raw === null || raw === undefined) return '';
    if (typeof raw === 'string') {
      const opt = prop?.options?.find(
        (o: { readonly id?: string; readonly name?: string }) => o.id === raw
      );
      return (opt?.name ?? raw).replaceAll('|', '\\|');
    }
    if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw);
    if (Array.isArray(raw)) {
      return raw.map((item) => formatCell(item, prop)).join(', ');
    }
    if (
      typeof raw === 'object' &&
      'label' in raw &&
      typeof (raw as { label?: unknown }).label === 'string'
    ) {
      return (raw as { label: string }).label.replaceAll('|', '\\|');
    }
    return JSON.stringify(raw).replaceAll('|', '\\|');
  };
  const headerLine = `| ${headers.map((h) => h.replaceAll('|', '\\|')).join(' | ')} |`;
  const sepLine = `| ${headers.map(() => '---').join(' | ')} |`;
  const bodyLines = rows.map((row) => {
    const titleVal = (row.title ?? '').replaceAll('|', '\\|');
    const cells = propList.map((prop) =>
      formatCell(row.cells?.[prop.id], prop)
    );
    return `| ${[titleVal, ...cells].join(' | ')} |`;
  });
  return [headerLine, sepLine, ...bodyLines].join('\n');
}

function serializeSingleBlock(
  block: Descendant,
  ctx?: MarkdownSerializeContext
): string {
  if (isTextNode(block)) {
    return serializeInline([block], ctx);
  }
  const el = block;
  if (el.type === 'link' || el.type === 'a') {
    return serializeInline([el], ctx);
  }
  const hLvl = resolveHeadingLevel(el);
  if (hLvl !== null) {
    return `${'#'.repeat(hLvl)} ${serializeInline(el.children, ctx)}`;
  }
  if (el.type === 'blockquote') return `> ${serializeInline(el.children, ctx)}`;
  if (
    el.type === 'code-block' ||
    el.type === 'code_block' ||
    el.type === 'codeBlock'
  ) {
    const rawLang =
      typeof el.language === 'string' && el.language.length > 0
        ? el.language
        : typeof el.lang === 'string'
          ? el.lang
          : '';
    const lang = rawLang ? sanitizeCodeFenceLang(rawLang) : '';
    const body = extractRawCodeText(el.children);
    const fence = '`'.repeat(Math.max(3, maxBacktickRun(body) + 1));
    return `${fence}${lang}\n${body}\n${fence}`;
  }
  if (el.type === 'hr' || el.type === 'horizontalRule') return '---';
  if (el.type === 'table') return serializeTableMarkdown(el, ctx);
  if (el.type === 'callout') {
    const attrParts: string[] = [];
    for (const attr of ['icon', 'variant', 'backgroundColor'] as const) {
      const val = el[attr];
      if (typeof val === 'string' && val.length > 0) {
        attrParts.push(`${attr}="${escapeHtmlAttr(val)}"`);
      }
    }
    const attrs = attrParts.length > 0 ? ` ${attrParts.join(' ')}` : '';
    const innerBlocks = el.children
      .map((child) => serializeSingleBlock(child, ctx))
      .filter((s) => s.trim().length > 0)
      .join('\n\n');
    return innerBlocks.length > 0
      ? `<callout${attrs}>\n\n${innerBlocks}\n\n</callout>`
      : `<callout${attrs} />`;
  }
  if (el.type === 'ai_block') {
    const attrParts: string[] = [];
    for (const attr of ['blockId', 'contextScope', 'prompt'] as const) {
      const val = el[attr];
      if (typeof val === 'string' && val.length > 0) {
        attrParts.push(`${attr}="${escapeHtmlAttr(val)}"`);
      }
    }
    const attrs = attrParts.length > 0 ? ` ${attrParts.join(' ')}` : '';
    const innerBlocks = el.children
      .map((child) => serializeSingleBlock(child, ctx))
      .filter((s) => s.trim().length > 0)
      .join('\n\n');
    return innerBlocks.length > 0
      ? `<ai_block${attrs}>\n\n${innerBlocks}\n\n</ai_block>`
      : `<ai_block${attrs} />`;
  }
  const blockEncoder = ctx?.markdownEncoders?.get(el.type);
  if (blockEncoder) {
    try {
      const encoded = blockEncoder({
        encodeAttributes: (attrs) => encodeMarkdownJsxAttrs(attrs, false),
        encodeNodeAttributes: () => encodeMarkdownJsxAttrs(el, true),
        node: el,
      });
      const formatted = formatEncodedMarkdownBlock(encoded);
      if (formatted !== null) return formatted;
    } catch {
      // Fall through to built-in block serialization.
    }
  }
  if (el.type === 'database') {
    const databaseId = typeof el.databaseId === 'string' ? el.databaseId : '';
    const viewId = typeof el.viewId === 'string' ? el.viewId : undefined;
    const snap =
      databaseId && ctx?.databaseSnapshots
        ? ctx.databaseSnapshots[databaseId]
        : undefined;
    const formatted = snap ? formatDatabaseSnapshotMarkdown(snap) : null;
    if (formatted) return formatted;
    return `<database databaseId="${escapeHtmlAttr(databaseId)}"${viewId ? ` viewId="${escapeHtmlAttr(viewId)}"` : ''} />`;
  }
  if (el.type === 'equation') {
    const tex =
      typeof el.latex === 'string'
        ? el.latex
        : typeof el.tex === 'string'
          ? el.tex
          : '';
    return `$$\n${tex}\n$$`;
  }
  if (el.type === 'upload') {
    return '';
  }
  if (typeof el.listType === 'string' && el.listType.length > 0) {
    const indent =
      typeof el.indent === 'number' && Number.isFinite(el.indent)
        ? Math.max(0, Math.floor(el.indent) - 1)
        : 0;
    const pad = '  '.repeat(indent);
    const prefix =
      el.listType === 'numbered' ||
      el.listType === 'decimal' ||
      el.listType === 'number' ||
      el.listType === 'ordered'
        ? '1. '
        : el.listType === 'task' ||
            el.listType === 'todo' ||
            typeof el.checked === 'boolean'
          ? el.checked === true
            ? '- [x] '
            : '- [ ] '
          : '- ';
    return `${pad}${prefix}${serializeInline(el.children, ctx)}`;
  }
  if (el.type === 'image' || el.type === 'img') {
    const src =
      typeof el.url === 'string' ? sanitizeMarkdownImageUrl(el.url) : null;
    const alt = typeof el.alt === 'string' ? el.alt : '';
    const caption = serializeInline(el.children, ctx);
    if (!src) return caption;
    const hasRichAttrs =
      typeof el.wrap === 'string' ||
      typeof el.wrapMargin === 'number' ||
      (el.crop !== undefined && el.crop !== null) ||
      typeof el.width === 'number' ||
      typeof el.width === 'string' ||
      typeof el.align === 'string';
    const imgOut = hasRichAttrs
      ? `<img src="${escapeHtmlAttr(src)}"${alt ? ` alt="${escapeHtmlAttr(alt)}"` : ''}${typeof el.wrap === 'string' ? ` wrap="${escapeHtmlAttr(el.wrap)}"` : ''}${typeof el.wrapMargin === 'number' ? ` wrapMargin="${el.wrapMargin}"` : ''}${typeof el.width === 'number' || typeof el.width === 'string' ? ` width="${escapeHtmlAttr(String(el.width))}"` : ''}${typeof el.align === 'string' ? ` align="${escapeHtmlAttr(el.align)}"` : ''} />`
      : `![${escapeMarkdownText(alt).replaceAll(']', '\\]')}](${escapeMarkdownLinkUrl(src)})`;
    return caption.length > 0 ? `${imgOut}\n\n${caption}` : imgOut;
  }
  if (el.type === 'bulleted-list' || el.type === 'ul') {
    const listLines = el.children.filter(isElementNode).map((item) => {
      const prefix =
        item.checked === true
          ? '- [x] '
          : item.checked === false
            ? '- [ ] '
            : '- ';
      return `${prefix}${serializeInline(item.children, ctx)}`;
    });
    return listLines.length > 0
      ? listLines.join('\n')
      : escapeLeadingParagraphSyntax(serializeInline(el.children, ctx));
  }
  if (el.type === 'numbered-list' || el.type === 'ol') {
    const listLines = el.children
      .filter(isElementNode)
      .map((item, idx) => `${idx + 1}. ${serializeInline(item.children, ctx)}`);
    return listLines.length > 0
      ? listLines.join('\n')
      : escapeLeadingParagraphSyntax(serializeInline(el.children, ctx));
  }
  return escapeLeadingParagraphSyntax(serializeInline(el.children, ctx));
}

function frontmatterOmittedDiag<S extends 'error' | 'warning'>(
  fm: MarkdownFrontmatter,
  severity: S
) {
  return {
    code: 'markdown-frontmatter-omitted' as const,
    impact: 'lossy' as const,
    message: `Frontmatter value contains a closing "${fm.format === 'toml' ? '+++' : '---'}" delimiter line and cannot be safely serialized.`,
    reason: 'unreadable' as const,
    severity,
  };
}

function serializeMarkdownWithDiagnostics(
  source: DocumentValue | readonly Descendant[],
  options?: Pick<
    MarkdownSerializeOptions,
    'lossPolicy' | 'plugins' | 'projection'
  > &
    Readonly<{ kit?: unknown }>,
  ctx?: MarkdownSerializeContext
): MarkdownSerializeResult {
  const encoders =
    ctx?.markdownEncoders ??
    resolvePluginMarkdownEncoders(
      ctx?.kit ?? options?.kit ?? options?.plugins,
      ctx?.editor
    );
  const resolvedCtx: MarkdownSerializeContext | undefined =
    encoders || ctx
      ? { ...ctx, ...(encoders ? { markdownEncoders: encoders } : {}) }
      : undefined;
  const projected = projectMarkdownSource(source, options?.projection);
  const frontmatter = !Array.isArray(projected)
    ? getMarkdownFrontmatter(projected as DocumentValue)
    : undefined;
  const blocks = Array.isArray(projected)
    ? projected
    : (projected as DocumentValue).children;
  const isTopLevelInline = (node: Descendant): boolean =>
    isTextNode(node) ||
    (isElementNode(node) && (node.type === 'link' || node.type === 'a'));
  const sections: string[] = [];

  for (let i = 0; i < blocks.length;) {
    if (isTopLevelInline(blocks[i])) {
      const inlineRun: Descendant[] = [];
      while (i < blocks.length && isTopLevelInline(blocks[i])) {
        inlineRun.push(blocks[i]);
        i += 1;
      }
      const serialized = serializeInline(inlineRun, resolvedCtx);
      if (serialized.length > 0) {
        sections.push(serialized);
      }
      continue;
    }
    const block = blocks[i];
    i += 1;
    const serialized = serializeSingleBlock(block, resolvedCtx);
    if (
      serialized.length > 0 ||
      (isElementNode(block) &&
        block.type !== 'upload' &&
        block.type !== 'bulleted-list' &&
        block.type !== 'ul' &&
        block.type !== 'numbered-list' &&
        block.type !== 'ol' &&
        block.type !== 'table')
    ) {
      sections.push(serialized);
    }
  }

  const body = sections.join('\n\n');
  if (!frontmatter) return { data: body, diagnostics: [], ok: true };
  const fmRes = serializeFrontmatterBlock(frontmatter);
  if (!fmRes.ok) {
    return (options?.lossPolicy ?? 'allow') === 'reject'
      ? {
          diagnostics: [frontmatterOmittedDiag(frontmatter, 'error')],
          ok: false,
        }
      : {
          data: body,
          diagnostics: [frontmatterOmittedDiag(frontmatter, 'warning')],
          ok: true,
        };
  }
  return {
    data: body.length > 0 ? `${fmRes.text}\n${body}` : fmRes.text,
    diagnostics: [],
    ok: true,
  };
}

function serializeMarkdownString(
  source: DocumentValue | readonly Descendant[],
  projection?: string,
  ctx?: MarkdownSerializeContext
): string {
  const res = serializeMarkdownWithDiagnostics(
    source,
    {
      lossPolicy: 'allow',
      projection,
    },
    ctx
  );
  return res.ok ? res.data : '';
}

/** Serializes a document value or node list into a Markdown string. */
export function serializeMarkdown(
  source: DocumentValue | readonly Descendant[]
): string;
/** Serializes a document value or node list to Markdown with structured diagnostics. */
export function serializeMarkdown(
  source: DocumentValue | readonly Descendant[],
  options: MarkdownSerializeOptions
): MarkdownSerializeResult;
export function serializeMarkdown(
  source: DocumentValue | readonly Descendant[],
  options?: MarkdownSerializeOptions
): string | MarkdownSerializeResult {
  if (options !== undefined) {
    return serializeMarkdownWithDiagnostics(source, options);
  }
  return serializeMarkdownString(source);
}

/**
 * Pre-indexes every unescaped backtick run by run length in O(n) so code-span matching
 * stays O(log n) per backtick run even on adversarial inputs.
 */
function buildBacktickRunsByLen(raw: string): Map<number, number[]> {
  const map = new Map<number, number[]>();
  const n = raw.length;
  let i = 0;
  while (i < n) {
    if (raw[i] === '`') {
      let end = i + 1;
      while (end < n && raw[end] === '`') end += 1;
      const len = end - i;
      let list = map.get(len);
      if (!list) {
        list = [];
        map.set(len, list);
      }
      list.push(i);
      i = end;
      continue;
    }
    i += 1;
  }
  return map;
}

/**
 * Pre-scans all unescaped `]` positions outside matched backtick code spans so `]`
 * inside inline code spans never closes a `[label](url)` link and bracket lookups
 * never degrade to O(n^2).
 */
function buildUnescapedCloseBrackets(
  raw: string,
  backtickRunsByLen: ReadonlyMap<number, readonly number[]>
): number[] {
  const positions: number[] = [];
  const n = raw.length;
  let i = 0;
  while (i < n) {
    const ch = raw[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '`') {
      let fenceEnd = i + 1;
      while (fenceEnd < n && raw[fenceEnd] === '`') fenceEnd += 1;
      const fenceLen = fenceEnd - i;
      const runs = backtickRunsByLen.get(fenceLen);
      const matchIdx = runs ? findNextFromSorted(runs, fenceEnd) : -1;
      if (matchIdx !== -1 && matchIdx > fenceEnd) {
        i = matchIdx + fenceLen;
        continue;
      }
      i = fenceEnd;
      continue;
    }
    if (ch === ']') positions.push(i);
    i += 1;
  }
  return positions;
}

function findNextFromSorted(
  sorted: readonly number[],
  afterIdx: number
): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < afterIdx) lo = mid + 1;
    else hi = mid;
  }
  return lo < sorted.length ? sorted[lo] : -1;
}

const MAX_LINK_PAREN_DEPTH = 32;

/**
 * Parses a CommonMark link/image destination starting at `openParenIdx` (`(`),
 * supporting balanced parentheses, `<angle>` URLs, and optional titles.
 */
function parseLinkDestination(
  raw: string,
  openParenIdx: number,
  lastCloseParen: number,
  lastGt: number
): readonly [closeParen: number, url: string] | null {
  if (openParenIdx >= lastCloseParen) return null;
  const n = raw.length;
  let i = openParenIdx + 1;
  const skipWs = () => {
    while (i < n && isInlineWs(raw[i])) i += 1;
  };
  skipWs();
  if (i >= lastCloseParen) return null;

  let url = '';
  if (raw[i] === '<') {
    if (i >= lastGt) return null;
    i += 1;
    const start = i;
    while (i < n && raw[i] !== '>') {
      if (raw[i] === '<' || raw[i] === '\n' || raw[i] === '\r') return null;
      i +=
        raw[i] === '\\' && i + 1 < n && isAsciiPunct(raw.charCodeAt(i + 1))
          ? 2
          : 1;
    }
    if (i >= n || raw[i] !== '>') return null;
    url = unescapeMarkdownText(raw.slice(start, i));
    i += 1;
  } else {
    const start = i;
    let parenDepth = 0;
    while (i < n) {
      const ch = raw[i];
      if (ch === '\\' && i + 1 < n && isAsciiPunct(raw.charCodeAt(i + 1))) {
        i += 2;
        continue;
      }
      if (ch === '\r') return null;
      if (ch === '(') {
        if ((parenDepth += 1) > MAX_LINK_PAREN_DEPTH) return null;
      } else if (ch === ')') {
        if (parenDepth === 0) break;
        parenDepth -= 1;
      } else if (isInlineWs(ch)) break;
      i += 1;
    }
    if (parenDepth !== 0 || i > lastCloseParen) return null;
    url = unescapeMarkdownText(raw.slice(start, i));
  }

  skipWs();
  if (i < n && (raw[i] === '"' || raw[i] === "'" || raw[i] === '(')) {
    const close = raw[i] === '(' ? ')' : raw[i];
    i += 1;
    while (i < lastCloseParen && raw[i] !== close) {
      if (close === ')' && raw[i] === '(') return null;
      i += raw[i] === '\\' && i + 1 < lastCloseParen ? 2 : 1;
    }
    if (i >= lastCloseParen || raw[i] !== close) return null;
    i += 1;
    skipWs();
  }

  return i < n && raw[i] === ')' && url.length > 0 ? [i, url] : null;
}

type PlaceholderMatch = readonly [start: number, end: number, ref: string];

const RAW_HTML_TAGS = new Set(['pre', 'script', 'style', 'textarea']);
const isAsciiPunct = (c: number) =>
  (c >= 0x21 && c <= 0x2f) ||
  (c >= 0x3a && c <= 0x40) ||
  (c >= 0x5b && c <= 0x60) ||
  (c >= 0x7b && c <= 0x7e);
const isInlineWs = (ch: string) => ch === ' ' || ch === '\t' || ch === '\n';

const INLINE_MARKS: ReadonlyArray<readonly [string, Record<string, true>]> = [
  ['***', { bold: true, italic: true }],
  ['**', { bold: true }],
  ['~~', { strikethrough: true }],
  ['*', { italic: true }],
];

// O(n log n) inline Markdown parser shared by AST parsing and placeholder extraction.
function parseInlineMarkdown(
  raw: string,
  allowLinks = true,
  phTag?: string,
  phBase = 0,
  phOut?: PlaceholderMatch[],
  parseCtx?: MarkdownInternalParseContext
): Descendant[] {
  const n = raw.length;
  const lastGt = raw.lastIndexOf('>');
  if (phTag && (lastGt === -1 || !raw.includes(`<${phTag}`))) return [];

  const out: Descendant[] = [];
  let textBuf = '';
  const flush = () => {
    if (textBuf.length > 0) {
      out.push({ text: textBuf });
      textBuf = '';
    }
  };

  const backtickRunsByLen = raw.includes('`')
    ? buildBacktickRunsByLen(raw)
    : null;
  const hasLinks = (allowLinks || raw.includes('![')) && raw.includes('](');
  const closeBrackets = hasLinks
    ? buildUnescapedCloseBrackets(raw, backtickRunsByLen ?? new Map())
    : null;
  const lastCloseParen = hasLinks ? raw.lastIndexOf(')') : -1;
  const linkDestCache = new Map<number, readonly [number, string] | null>();
  const getLinkDest = (openParenIdx: number) => {
    if (openParenIdx >= lastCloseParen) return null;
    let parsed = linkDestCache.get(openParenIdx);
    if (parsed === undefined) {
      parsed = parseLinkDestination(raw, openParenIdx, lastCloseParen, lastGt);
      linkDestCache.set(openParenIdx, parsed);
    }
    return parsed;
  };

  let i = 0;
  let lowerRaw: string | null = null;
  const noMore: Record<string, boolean> = {};

  while (i < n) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < n) {
      if (!phTag) {
        textBuf += raw[i + 1];
        i += 2;
      } else {
        i += isAsciiPunct(raw.charCodeAt(i + 1)) ? 2 : 1;
      }
      continue;
    }

    if (ch === '`' && backtickRunsByLen) {
      let fenceEnd = i + 1;
      while (fenceEnd < n && raw[fenceEnd] === '`') fenceEnd += 1;
      const fenceLen = fenceEnd - i;
      const runs = backtickRunsByLen.get(fenceLen);
      const matchIdx = runs ? findNextFromSorted(runs, fenceEnd) : -1;
      if (matchIdx !== -1 && matchIdx > fenceEnd) {
        if (!phTag) {
          let codeText = raw.slice(fenceEnd, matchIdx);
          if (
            codeText.length >= 2 &&
            codeText.startsWith(' ') &&
            codeText.endsWith(' ') &&
            /[^ ]/.test(codeText)
          ) {
            codeText = codeText.slice(1, -1);
          }
          flush();
          out.push({ code: true, text: codeText });
        }
        i = matchIdx + fenceLen;
        continue;
      }
      if (!phTag) textBuf += raw.slice(i, fenceEnd);
      i = fenceEnd;
      continue;
    }

    if (
      closeBrackets &&
      ((ch === '!' && raw[i + 1] === '[') || (ch === '[' && allowLinks))
    ) {
      const isImg = ch === '!';
      const labelStart = isImg ? i + 2 : i + 1;
      const closeBracket = findNextFromSorted(closeBrackets, labelStart);
      if (
        closeBracket !== -1 &&
        (isImg || closeBracket > labelStart) &&
        raw[closeBracket + 1] === '('
      ) {
        const dest = getLinkDest(closeBracket + 1);
        if (dest) {
          if (phTag) {
            if (!isImg) {
              parseInlineMarkdown(
                raw.slice(labelStart, closeBracket),
                false,
                phTag,
                phBase + labelStart,
                phOut,
                parseCtx
              );
            }
          } else if (isImg) {
            const alt = unescapeMarkdownText(
              raw.slice(labelStart, closeBracket)
            );
            const safe = sanitizeMarkdownImageUrl(decodeHtmlEntities(dest[1]));
            flush();
            if (safe) {
              out.push({
                alt,
                children: [{ text: '' }],
                type: 'image',
                url: safe,
              });
            } else if (alt.length > 0) {
              out.push({ text: alt });
            }
          } else {
            const labelChildren = parseInlineMarkdown(
              raw.slice(labelStart, closeBracket),
              false,
              undefined,
              0,
              undefined,
              parseCtx
            );
            const safe = sanitizeMarkdownLinkUrl(
              decodeHtmlEntities(dest[1]),
              parseCtx?.allowedSchemes
            );
            flush();
            if (safe) {
              out.push({ children: labelChildren, type: 'link', url: safe });
            } else out.push(...labelChildren);
          }
          i = dest[0] + 1;
          continue;
        }
      }
      if (!phTag) textBuf += ch;
      i += 1;
      continue;
    }

    if (!phTag && ch === '<') {
      const kbdMatch = /^<(kbd|u|sub|sup|mark|del)>([\s\S]*?)<\/\1>/i.exec(
        raw.slice(i)
      );
      if (kbdMatch) {
        const tag = kbdMatch[1].toLowerCase();
        const markKey =
          tag === 'u'
            ? 'underline'
            : tag === 'sub'
              ? 'subscript'
              : tag === 'sup'
                ? 'superscript'
                : tag === 'mark'
                  ? 'highlight'
                  : tag === 'del'
                    ? 'strikethrough'
                    : 'kbd';
        flush();
        out.push({
          [markKey]: true,
          text: decodeHtmlEntities(kbdMatch[2]),
        });
        i += kbdMatch[0].length;
        continue;
      }
    }

    if (phTag) {
      if (ch === '<' && raw.startsWith('<!--', i)) {
        const endIdx = noMore['-->'] ? -1 : raw.indexOf('-->', i + 2);
        if (endIdx !== -1) {
          i = endIdx + 3;
          continue;
        }
        noMore['-->'] = true;
        i += 4;
        continue;
      }
      if (ch === '<' && i < lastGt) {
        const isAlpha = (c: number) =>
          (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
        const isIdent = (c: number) =>
          isAlpha(c) || (c >= 48 && c <= 57) || c === 45 || c === 95;
        let nameEnd = i + 1;
        if (isAlpha(raw.charCodeAt(nameEnd))) {
          nameEnd += 1;
          while (nameEnd < n && isIdent(raw.charCodeAt(nameEnd))) nameEnd += 1;
        }
        const afterName = nameEnd > i + 1 && nameEnd < n ? raw[nameEnd] : '';
        if (isInlineWs(afterName) || afterName === '/' || afterName === '>') {
          const tagName = raw.slice(i + 1, nameEnd);
          let j = nameEnd;
          let closedAt = -1;
          let selfClosing = false;
          let foundRef: string | null = null;
          let firstSpecial = -1;
          while (j <= lastGt) {
            while (j <= lastGt && isInlineWs(raw[j])) j += 1;
            if (j > lastGt) break;
            if (raw[j] === '>') {
              closedAt = j;
              break;
            }
            if (raw[j] === '/' && raw[j + 1] === '>') {
              selfClosing = true;
              closedAt = j + 1;
              break;
            }
            const c0 = raw.charCodeAt(j);
            if (!isAlpha(c0) && c0 !== 95 && c0 !== 58) break;
            const attrStart = j;
            j += 1;
            while (
              j <= lastGt &&
              (isIdent(raw.charCodeAt(j)) ||
                raw.charCodeAt(j) === 58 ||
                raw.charCodeAt(j) === 46)
            ) {
              j += 1;
            }
            const attrName = raw.slice(attrStart, j);
            while (j <= lastGt && isInlineWs(raw[j])) j += 1;
            if (j <= lastGt && raw[j] === '=') {
              j += 1;
              while (j <= lastGt && isInlineWs(raw[j])) j += 1;
              if (j > lastGt) break;
              const vc = raw[j];
              if (vc === '"' || vc === "'") {
                const qEnd = noMore[vc] ? -1 : raw.indexOf(vc, j + 1);
                if (qEnd === -1 || qEnd > lastGt) {
                  if (qEnd === -1) noMore[vc] = true;
                  break;
                }
                const val = raw.slice(j + 1, qEnd);
                if (firstSpecial === -1) {
                  const sp = val.search(/[<`[!\\]/);
                  if (sp !== -1) firstSpecial = j + 1 + sp;
                }
                j = qEnd + 1;
                if (
                  j <= lastGt &&
                  !isInlineWs(raw[j]) &&
                  raw[j] !== '/' &&
                  raw[j] !== '>'
                ) {
                  break;
                }
                if (attrName === 'ref' && val.length > 0 && foundRef === null) {
                  foundRef = val;
                }
              } else {
                const valStart = j;
                while (
                  j <= lastGt &&
                  !isInlineWs(raw[j]) &&
                  !'><"=\'`/'.includes(raw[j])
                ) {
                  if (firstSpecial === -1 && '[!\\'.includes(raw[j])) {
                    firstSpecial = j;
                  }
                  j += 1;
                }
                if (j === valStart) break;
              }
            }
          }
          if (closedAt !== -1) {
            const lowerTag = tagName.toLowerCase();
            if (!selfClosing && RAW_HTML_TAGS.has(lowerTag)) {
              const closeTag = `</${lowerTag}>`;
              if (!noMore[closeTag]) {
                lowerRaw ??= raw.toLowerCase();
                const endIdx = lowerRaw.indexOf(closeTag, closedAt + 1);
                if (endIdx !== -1) {
                  i = endIdx + closeTag.length;
                  continue;
                }
                noMore[closeTag] = true;
              }
            } else if (tagName === phTag && selfClosing && foundRef !== null) {
              phOut?.push([phBase + i, phBase + closedAt + 1, foundRef]);
            }
            i = closedAt + 1;
            continue;
          }
          i = firstSpecial !== -1 ? firstSpecial : Math.max(i + 1, j);
          continue;
        }
      }
      i += 1;
      continue;
    }

    if (!phTag && parseCtx?.math && ch === '$') {
      let runEnd = i;
      while (runEnd < n && raw[runEnd] === '$') runEnd += 1;
      const runLen = runEnd - i;
      if (runLen >= 2 || (runLen === 1 && parseCtx.math.singleDollar)) {
        let search = runEnd;
        let closeStart = -1;
        while (search < n) {
          if (raw[search] === '\\' && search + 1 < n) {
            search += 2;
            continue;
          }
          if (raw[search] === '$') {
            let closeEnd = search;
            while (closeEnd < n && raw[closeEnd] === '$') closeEnd += 1;
            if (closeEnd - search === runLen) {
              closeStart = search;
              break;
            }
            search = closeEnd;
            continue;
          }
          search += 1;
        }
        if (closeStart > runEnd) {
          let latex = raw.slice(runEnd, closeStart);
          if (
            latex.length >= 2 &&
            latex.startsWith(' ') &&
            latex.endsWith(' ') &&
            latex.trim().length > 0
          ) {
            latex = latex.slice(1, -1);
          }
          if (latex.length > 0) {
            flush();
            out.push({
              children: [{ text: '' }],
              latex,
              tex: latex,
              type: 'inlineEquation',
            });
            i = closeStart + runLen;
            continue;
          }
        }
      }
      textBuf += raw.slice(i, runEnd);
      i = runEnd;
      continue;
    }

    if (ch === '*' || ch === '~') {
      let matched = false;
      for (const [delim, mark] of INLINE_MARKS) {
        if (noMore[delim] || !raw.startsWith(delim, i)) continue;
        const end = raw.indexOf(delim, i + delim.length);
        if (end !== -1 && end > i + delim.length) {
          flush();
          out.push({
            ...mark,
            text: unescapeMarkdownText(raw.slice(i + delim.length, end)),
          });
          i = end + delim.length;
          matched = true;
          break;
        }
        if (end === -1) noMore[delim] = true;
      }
      if (matched) continue;
    }

    textBuf += ch;
    i += 1;
  }

  if (phTag) return [];
  flush();
  return out.length > 0 ? out : [{ text: '' }];
}

/** Parses a Markdown string directly into Plate descendant nodes. */
export function deserializeMarkdown(
  markdown: string,
  parseCtx?: MarkdownInternalParseContext
): Descendant[] {
  return parseBlocksWithExactSpans(
    markdown,
    0,
    undefined,
    undefined,
    0,
    parseCtx
  ).children;
}

/** Byte, depth, and node-count limits enforced when parsing Markdown text. */
export type MarkdownParseLimits = Readonly<{
  maxBytes: number;
  maxDepth: number;
  maxNodes: number;
}>;

/** Character, depth, and node-count limits enforced when decoding mdast trees. */
export type MarkdownAstDecodeLimits = Readonly<{
  maxCharacters: number;
  maxDepth: number;
  maxNodes: number;
}>;

/** Line, column, and offset location in a Markdown source string. */
export type MarkdownSourceLocation = Readonly<{
  end?: Readonly<{ column: number; line: number; offset?: number }>;
  excerpt?: string;
  nodeType?: string;
  start?: Readonly<{ column: number; line: number; offset?: number }>;
}>;

/** Document path, property, and root location associated with a Markdown diagnostic. */
export type MarkdownModelLocation = Readonly<{
  path?: readonly number[];
  property?: string;
  root?: string;
}>;

type MarkdownDiagnosticContext = Readonly<{
  model?: MarkdownModelLocation;
  source?: MarkdownSourceLocation;
}>;

type PolicyDiagnostic<T extends object> =
  | Readonly<T & { severity: 'error' }>
  | Readonly<T & { severity: 'info' }>
  | Readonly<T & { severity: 'warning' }>;

/** Leading front matter block stored at `meta['markdown.frontmatter']`. */
export type MarkdownFrontmatter = Readonly<{
  format: 'toml' | 'yaml';
  value: string;
}>;

/** Warning or error diagnostic emitted during Markdown parsing or serialization. */
export type MarkdownDiagnostic =
  | Readonly<{
      code: 'authored-lossy-projection';
      message: string;
      severity: 'warning';
    }>
  | Readonly<{
      code: 'authored-uncorrected';
      message: string;
      path: readonly number[];
      severity: 'warning';
      type: string | null;
    }>
  | PolicyDiagnostic<{
      code: 'markdown-frontmatter-omitted';
      impact: 'lossy';
      message: string;
      reason: 'format' | 'shape' | 'unreadable';
    }>
  | Readonly<{
      actual: number;
      code: 'markdown-inline-blocks';
      message: string;
      severity: 'error';
    }>
  | (MarkdownDiagnosticContext &
      Readonly<{
        actual: number;
        code: 'markdown-limit-exceeded';
        limit: keyof MarkdownAstDecodeLimits | keyof MarkdownParseLimits;
        maximum: number;
        message: string;
        severity: 'error';
      }>)
  | (MarkdownDiagnosticContext &
      Readonly<{
        code: 'markdown-property-omitted';
        impact: 'lossy';
        key: string;
        message: string;
        owner: string;
        phase: 'parse' | 'serialize';
        reason: 'invalid' | 'unsupported';
        severity: 'warning';
      }>)
  | (MarkdownDiagnosticContext &
      Readonly<{
        code: 'markdown-tag-repair';
        impact: 'lossless';
        message: string;
        reason: 'misplaced' | 'unclosed' | 'unmatched';
        severity: 'warning';
        tag: string;
      }>)
  | (MarkdownDiagnosticContext &
      Readonly<{
        code: 'markdown-schema-invalid';
        message: string;
        schema?: unknown;
        severity: 'error';
      }>)
  | (MarkdownDiagnosticContext &
      PolicyDiagnostic<{
        code: 'markdown-schema-repair';
        impact: 'lossless' | 'lossy';
        inputs: readonly MarkdownModelLocation[];
        message: string;
        outputs: readonly MarkdownModelLocation[];
        owner: 'document' | 'grammar' | 'property' | 'representation';
        repair: string;
      }>)
  | Readonly<{
      code: 'markdown-unsupported-metadata';
      impact: 'lossy';
      key: string;
      message: string;
      severity: 'warning';
    }>
  | (MarkdownDiagnosticContext &
      PolicyDiagnostic<{
        action: 'dropped' | 'replaced' | 'unwrapped';
        code: 'markdown-unsupported-node';
        impact: 'lossless' | 'lossy';
        message: string;
        nodeType: string;
        owner: string;
        phase: 'parse' | 'serialize';
      }>)
  | Readonly<{
      code: 'markdown-unsupported-root';
      impact: 'lossy';
      message: string;
      root: string;
      severity: 'warning';
    }>
  | (MarkdownDiagnosticContext &
      PolicyDiagnostic<{
        code: 'markdown-unsafe-content';
        impact: 'lossless' | 'lossy';
        message: string;
        nodeType: string;
        phase: 'parse' | 'serialize';
      }>);

/** Subset of Markdown diagnostics with warning severity. */
export type MarkdownWarningDiagnostic = Extract<
  MarkdownDiagnostic,
  { severity: 'warning' }
>;

/** Subset of Markdown diagnostics with error severity. */
export type MarkdownErrorDiagnostic = Extract<
  MarkdownDiagnostic,
  { severity: 'error' }
>;

/** Parsed Markdown fragment with open boundary depths and optional roots. */
export type MarkdownContentSlice<V = readonly Descendant[]> = Readonly<{
  content: V;
  openEnd: number;
  openStart: number;
  records?: EditorDocumentRecords;
  roots?: Readonly<Record<string, readonly Descendant[]>>;
}>;

/** Result union returned when parsing Markdown into a full document value. */
export type MarkdownDocumentParseResult<V = readonly Descendant[]> =
  | Readonly<{
      diagnostics: readonly MarkdownWarningDiagnostic[];
      document: DocumentValue & Readonly<{ children: V }>;
      ok: true;
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

/** Result union returned when parsing Markdown into a content slice. */
export type MarkdownSliceParseResult<V = readonly Descendant[]> =
  | Readonly<{
      diagnostics: readonly MarkdownWarningDiagnostic[];
      ok: true;
      slice: MarkdownContentSlice<V>;
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

/** Result union returned when serializing a document to Markdown with options. */
export type MarkdownSerializeResult =
  | Readonly<{
      data: string;
      diagnostics: readonly MarkdownWarningDiagnostic[];
      ok: true;
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

/** Policy options controlling limits and loss handling during Markdown parsing. */
export type MarkdownParsePolicy = Readonly<{
  limits?: Partial<MarkdownParseLimits>;
  lossPolicy?: 'allow' | 'reject';
}>;

/** Full options for parsing Markdown with optional plugins, schema, and remark hooks. */
export type MarkdownParseOptions = MarkdownParsePolicy &
  Readonly<{
    plugins?: readonly unknown[];
    remarkPlugins?: readonly MarkdownSyncPluggable[];
    schema?: unknown;
  }>;

/** Options configuring Markdown serialization projection, loss policy, and remark plugins. */
export type MarkdownSerializeOptions = Readonly<{
  document?: DocumentValue;
  lossPolicy?: 'allow' | 'reject';
  plainMarks?: readonly string[] | null;
  plugins?: readonly unknown[];
  projection?: 'accepted' | 'current' | 'proposed' | 'rejected' | (string & {});
  remarkPlugins?: readonly MarkdownSyncPluggable[];
  remarkStringifyOptions?: Readonly<Record<string, unknown>> | null;
  schema?: unknown;
  [key: string]: unknown;
}>;

export { type MarkdownSerializeOptions as MarkdownEditorSerializeOptions };

/** Synchronous remark plugin function, tuple, or phased configuration object. */
export type MarkdownSyncPluggable =
  | ((...args: any[]) => any)
  | readonly [(...args: any[]) => any, ...unknown[]]
  | Readonly<{
      local?: boolean;
      phase?: 'both' | 'parse' | 'serialize';
      plugin:
        | ((...args: any[]) => any)
        | readonly [(...args: any[]) => any, ...unknown[]];
      unsafe?: ReadonlyArray<Readonly<Record<string, unknown>>>;
    }>;

/** Mutable runtime state storing Markdown plugin remark and mark settings. */
export type MarkdownPluginState = {
  plainMarks: readonly string[] | null;
  remarkPlugins: readonly MarkdownSyncPluggable[];
  remarkStringifyOptions: Readonly<Record<string, unknown>> | null;
};

/** Configuration options passed when configuring `MarkdownPlugin`. */
export interface MarkdownPluginOptions {
  readonly initialState?: Partial<MarkdownPluginState>;
  readonly plainMarks?: readonly string[] | null;
  readonly remarkPlugins?: readonly MarkdownSyncPluggable[];
  readonly remarkStringifyOptions?: Readonly<Record<string, unknown>> | null;
}

/** Options controlling incremental Markdown streaming mode, limits, and link handling. */
export type MarkdownStreamOptions = Readonly<{
  incompleteLinks?: 'placeholder' | 'text';
  limits?: Partial<MarkdownParseLimits>;
  lossPolicy?: 'allow' | 'reject';
  mode?: 'blocks' | 'inline';
}>;

/** Current parsed nodes or error diagnostics produced by a Markdown stream. */
export type MarkdownStreamSnapshot =
  | Readonly<{
      diagnostics: readonly MarkdownWarningDiagnostic[];
      nodes: readonly Descendant[];
      ok: true;
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

/** Stateful incremental parser accepting streamed Markdown text chunks. */
export type MarkdownStream<V = readonly Descendant[]> = Readonly<{
  append: (chunk: string) => MarkdownStreamSnapshot;
  finish: () => MarkdownSliceParseResult<V>;
  reset: () => void;
  set: (source: string) => MarkdownStreamSnapshot;
  readonly source: string;
  snapshot: () => MarkdownStreamSnapshot;
}>;

/** Either parsed descendant nodes or a preserved placeholder tag reference. */
export type MarkdownPlaceholderSegment<V = readonly Descendant[]> =
  | Readonly<{
      kind: 'nodes';
      nodes: V;
    }>
  | Readonly<{
      kind: 'placeholder';
      ref: string;
    }>;

/** Options configuring tag names, limits, and loss policy for placeholder parsing. */
export type MarkdownPlaceholderParseOptions = Readonly<{
  limits?: Partial<MarkdownParseLimits>;
  lossPolicy?: 'allow' | 'reject';
  tag?: string;
  tagName?: string;
}>;

/** Result union returned when parsing Markdown containing placeholder segments. */
export type MarkdownPlaceholderParseResult<V = readonly Descendant[]> =
  | Readonly<{
      diagnostics: readonly MarkdownWarningDiagnostic[];
      ok: true;
      segments: ReadonlyArray<MarkdownPlaceholderSegment<V>>;
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

/** Character start and end offsets identifying a Markdown source range. */
export type MarkdownTextSourceSpan = Readonly<{
  endOffset: number;
  startOffset: number;
}>;

/** Source offset and hash metadata recording a parsed Markdown block span. */
export type ParsedMarkdownBlockSpan = Readonly<{
  blockIndex: number;
  encodedHash: string;
  endOffset: number;
  explicitBlockId?: string;
  fidelity: 'exact' | 'lossy';
  groupEndOffset: number;
  groupStartOffset: number;
  rawHash: string;
  startOffset: number;
}>;

/** Result union returning a parsed document alongside exact source block spans. */
export type MarkdownSpanParseResult<V = readonly Descendant[]> =
  | Readonly<{
      blockSpans: readonly ParsedMarkdownBlockSpan[];
      diagnostics: readonly MarkdownWarningDiagnostic[];
      document: DocumentValue & Readonly<{ children: V }>;
      frontmatterSpan?: MarkdownTextSourceSpan;
      ok: true;
      rawLineEnding: '\n' | '\r\n';
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

/** Input payload for round-trip Markdown serialization that preserves unchanged source spans. */
export type SerializeMarkdownPreservingSpansInput = Readonly<{
  baseDoc: DocumentValue;
  baseSpans: Readonly<
    Record<
      string,
      Readonly<{
        endOffset: number;
        startOffset: number;
      }>
    >
  >;
  baseText: string;
  nextDoc: DocumentValue;
  options?: MarkdownSerializeOptions;
  parseOptions?: Omit<MarkdownParseOptions, 'plugins' | 'schema'>;
}>;

/** Result union from span-preserving Markdown serialization with rewrite statistics. */
export type MarkdownSpanSerializeResult =
  | Readonly<{
      blockSpans: readonly ParsedMarkdownBlockSpan[];
      diagnostics: readonly MarkdownWarningDiagnostic[];
      fellBackToFresh: boolean;
      frontmatterSpan?: MarkdownTextSourceSpan;
      ok: true;
      preservedSpanCount: number;
      rewrittenSpanCount: number;
      text: string;
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

/** Configuration options for creating a span-preserving Markdown editing session. */
export type MarkdownSpanSessionOptions = Readonly<{
  emptyDocument?: DocumentValue;
  idPrefix?: string;
  initialSource?: string;
  parseOptions?: MarkdownParsePolicy;
  plugins?: readonly unknown[];
  schema?: unknown;
  serializeOptions?: MarkdownSerializeOptions;
}>;

function findNextLineBreak(
  text: string,
  from: number
): readonly [lineEnd: number, breakEnd: number] | null {
  const n = text.length;
  for (let i = from; i < n; i += 1) {
    const ch = text[i];
    if (ch === '\n') return [i, i + 1];
    if (ch === '\r') {
      return [i, i + 1 < n && text[i + 1] === '\n' ? i + 2 : i + 1];
    }
  }
  return null;
}

function splitMarkdownFrontmatter(
  markdown: string
): readonly [
  body: string,
  frontmatter: MarkdownFrontmatter | null,
  fmEnd: number,
] {
  const start = markdown.charCodeAt(0) === 0xfe_ff ? 1 : 0;
  const firstBreak = findNextLineBreak(markdown, start);
  if (!firstBreak) return [markdown, null, 0];
  const opener = markdown.slice(start, firstBreak[0]).replace(/[ \t]+$/, '');
  const format: 'toml' | 'yaml' | null =
    opener === '---' ? 'yaml' : opener === '+++' ? 'toml' : null;
  if (!format) return [markdown, null, 0];

  const contentStart = firstBreak[1];
  let pos = contentStart;
  let prevLineEnd = contentStart;
  const n = markdown.length;
  while (pos <= n) {
    const br = findNextLineBreak(markdown, pos);
    const lineEnd = br ? br[0] : n;
    if (markdown.slice(pos, lineEnd).replace(/[ \t]+$/, '') === opener) {
      const valueEnd = pos === contentStart ? contentStart : prevLineEnd;
      const fmEnd = br ? br[1] : n;
      const rawValue = markdown.slice(contentStart, valueEnd);
      const value = rawValue.includes('\r')
        ? rawValue.replace(/\r\n?/g, '\n')
        : rawValue;
      return [markdown.slice(fmEnd), { format, value }, fmEnd];
    }
    if (!br) break;
    prevLineEnd = br[0];
    pos = br[1];
  }
  return [markdown, null, 0];
}

function hashSpanText(value: string): string {
  let h1 = 0x81_1c_9d_c5;
  let h2 = 0x05_0c_5d_1f;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01_00_01_93) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x01_00_01_93) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function makeBlockSpan(
  blockIndex: number,
  startOffset: number,
  endOffset: number,
  rawText: string,
  encodedText: string
): ParsedMarkdownBlockSpan {
  return {
    blockIndex,
    encodedHash: hashSpanText(encodedText),
    endOffset,
    fidelity: 'exact',
    groupEndOffset: endOffset,
    groupStartOffset: startOffset,
    rawHash: hashSpanText(rawText),
    startOffset,
  };
}

type SourceLine = readonly [start: number, end: number, text: string];

function splitSourceLines(markdown: string, fromOffset: number): SourceLine[] {
  const lines: SourceLine[] = [];
  const n = markdown.length;
  let pos = fromOffset;
  while (pos <= n) {
    const br = findNextLineBreak(markdown, pos);
    if (!br) {
      lines.push([pos, n, markdown.slice(pos, n)]);
      break;
    }
    lines.push([pos, br[0], markdown.slice(pos, br[0])]);
    pos = br[1];
    if (pos === n) break;
  }
  return lines;
}

function isMarkdownTableSeparator(line: string): boolean {
  let trimmed = line.trim();
  if (trimmed.length === 0) return false;
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  if (trimmed.length === 0) return false;
  for (const rawCell of trimmed.split('|')) {
    const cell = rawCell.trim();
    let start = 0;
    let end = cell.length;
    if (start < end && cell[start] === ':') start += 1;
    if (end > start && cell[end - 1] === ':') end -= 1;
    if (end - start < 3) return false;
    for (let i = start; i < end; i += 1) {
      if (cell[i] !== '-') return false;
    }
  }
  return true;
}

function splitMarkdownTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) {
    trimmed = trimmed.slice(1);
  }
  // Strip trailing pipe only when unescaped (preceded by even number of backslashes).
  if (trimmed.endsWith('|')) {
    let bs = 0;
    for (let k = trimmed.length - 2; k >= 0 && trimmed[k] === '\\'; k -= 1) {
      bs += 1;
    }
    if (bs % 2 === 0) {
      trimmed = trimmed.slice(0, -1);
    }
  }
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '\\' && i + 1 < trimmed.length) {
      cur += ch + trimmed[i + 1];
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

const REGISTERED_BLOCK_TAGS: ReadonlyMap<string, 'container' | 'void'> =
  new Map([
    ['ai_block', 'container'],
    ['audio', 'void'],
    ['callout', 'container'],
    ['column', 'container'],
    ['columnGroup', 'container'],
    ['column_group', 'container'],
    ['database', 'void'],
    ['details', 'container'],
    ['file', 'void'],
    ['mediaEmbed', 'void'],
    ['media_embed', 'void'],
    ['summary', 'container'],
    ['toc', 'void'],
    ['video', 'void'],
  ]);

const REGISTERED_MEDIA_URL_TAGS = new Set([
  'audio',
  'file',
  'mediaEmbed',
  'media_embed',
  'video',
]);

const REGISTERED_TAG_NAMES: readonly string[] = [
  ...REGISTERED_BLOCK_TAGS.keys(),
  'del',
  'kbd',
  'mark',
  'sub',
  'sup',
  'u',
];

const REGISTERED_TAG_NAME_SET = new Set(REGISTERED_TAG_NAMES);

const UNSAFE_TAG_ATTRS = new Set([
  '__proto__',
  'children',
  'constructor',
  'dangerouslySetInnerHTML',
  'prototype',
  'style',
  'type',
]);

const MAX_REGISTERED_TAG_DEPTH = 64;
const MAX_INCOMPLETE_TAG_LENGTH = 256;

interface ParsedRegisteredTag {
  readonly attrs: Readonly<Record<string, boolean | string>>;
  readonly closing: boolean;
  readonly end: number;
  readonly name: string;
  readonly selfClosing: boolean;
}

function parseRegisteredTag(
  raw: string,
  start: number,
  allowedTags: ReadonlyMap<string, unknown> = REGISTERED_BLOCK_TAGS
): ParsedRegisteredTag | null {
  const n = raw.length;
  if (start >= n || raw[start] !== '<') return null;
  let i = start + 1;
  let closing = false;
  if (i < n && raw[i] === '/') {
    closing = true;
    i += 1;
  }
  const nameStart = i;
  if (i >= n) return null;
  const c0 = raw.charCodeAt(i);
  const isAlpha = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
  const isNameChar = (c: number) =>
    isAlpha(c) || (c >= 48 && c <= 57) || c === 45 || c === 95;
  if (!isAlpha(c0)) return null;
  i += 1;
  while (i < n && isNameChar(raw.charCodeAt(i))) i += 1;
  const name = raw.slice(nameStart, i);
  if (!allowedTags.has(name)) return null;

  if (closing) {
    while (i < n && (raw[i] === ' ' || raw[i] === '\t')) i += 1;
    if (i < n && raw[i] === '>') {
      return { attrs: {}, closing: true, end: i + 1, name, selfClosing: false };
    }
    return null;
  }

  const attrs: Record<string, boolean | string> = Object.create(null);
  while (i < n) {
    const wsStart = i;
    while (i < n && (raw[i] === ' ' || raw[i] === '\t')) i += 1;
    if (i >= n) return null;
    if (raw[i] === '>') {
      return { attrs, closing: false, end: i + 1, name, selfClosing: false };
    }
    if (raw[i] === '/' && raw[i + 1] === '>') {
      return { attrs, closing: false, end: i + 2, name, selfClosing: true };
    }
    if (i === wsStart) return null;
    const ac0 = raw.charCodeAt(i);
    if (!isAlpha(ac0) && ac0 !== 95 && ac0 !== 58) return null;
    const attrStart = i;
    i += 1;
    while (
      i < n &&
      (isNameChar(raw.charCodeAt(i)) ||
        raw.charCodeAt(i) === 58 ||
        raw.charCodeAt(i) === 46)
    ) {
      i += 1;
    }
    const rawAttrName = raw.slice(attrStart, i);
    while (i < n && (raw[i] === ' ' || raw[i] === '\t')) i += 1;
    let attrVal: boolean | string = true;
    if (i < n && raw[i] === '=') {
      i += 1;
      while (i < n && (raw[i] === ' ' || raw[i] === '\t')) i += 1;
      if (i >= n) return null;
      const quote = raw[i];
      if (quote === '"' || quote === "'") {
        i += 1;
        const valStart = i;
        while (
          i < n &&
          raw[i] !== quote &&
          raw[i] !== '\n' &&
          raw[i] !== '\r'
        ) {
          i += 1;
        }
        if (i >= n || raw[i] !== quote) return null;
        attrVal = decodeHtmlEntities(raw.slice(valStart, i));
        i += 1;
      } else {
        const valStart = i;
        while (
          i < n &&
          raw[i] !== ' ' &&
          raw[i] !== '\t' &&
          raw[i] !== '\n' &&
          raw[i] !== '\r' &&
          raw[i] !== '>' &&
          !(raw[i] === '/' && raw[i + 1] === '>')
        ) {
          if (`"'<=\``.includes(raw[i])) return null;
          i += 1;
        }
        if (i === valStart) return null;
        attrVal = decodeHtmlEntities(raw.slice(valStart, i));
      }
    }

    const lowerAttr = rawAttrName.toLowerCase();
    if (UNSAFE_TAG_ATTRS.has(rawAttrName) || UNSAFE_TAG_ATTRS.has(lowerAttr)) {
      continue;
    }
    if (lowerAttr.startsWith('on')) continue;

    if (lowerAttr === 'src' || lowerAttr === 'url' || lowerAttr === 'href') {
      if (typeof attrVal !== 'string') continue;
      const safe = sanitizeInterchangeUrl(attrVal);
      if (!safe) continue;
      const targetKey =
        lowerAttr === 'src' && REGISTERED_MEDIA_URL_TAGS.has(name)
          ? 'url'
          : rawAttrName;
      attrs[targetKey] = safe;
    } else {
      attrs[rawAttrName] = attrVal;
    }
  }
  return null;
}

function isInsideOpenCodeContext(source: string): boolean {
  let inFenceChar = '';
  let inFenceLen = 0;
  let pos = 0;
  const n = source.length;
  while (pos < n) {
    const br = findNextLineBreak(source, pos);
    const lineEnd = br ? br[0] : n;
    const line = source.slice(pos, lineEnd);
    const trimmed = line.replace(/^ {0,3}/, '');
    if (inFenceChar) {
      const tail = trimmed.trimEnd();
      if (
        tail.length >= inFenceLen &&
        tail.startsWith(inFenceChar) &&
        tail.replaceAll(inFenceChar, '') === ''
      ) {
        inFenceChar = '';
        inFenceLen = 0;
      }
    } else {
      const fm = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
      if (fm && (!fm[1].startsWith('`') || !fm[2].includes('`'))) {
        inFenceChar = fm[1][0];
        inFenceLen = fm[1].length;
      }
    }
    if (!br) break;
    pos = br[1];
  }
  return inFenceChar !== '';
}

function isInsideInlineCodeOnLine(
  source: string,
  pos: number,
  lineStart: number
): boolean {
  let openLen = 0;
  let i = lineStart;
  while (i < pos) {
    if (source[i] === '\\' && openLen === 0) {
      i += 2;
      continue;
    }
    if (source[i] === '`') {
      let end = i + 1;
      while (end < pos && source[end] === '`') end += 1;
      const len = end - i;
      if (openLen === 0) openLen = len;
      else if (len === openLen) openLen = 0;
      i = end;
      continue;
    }
    i += 1;
  }
  return openLen > 0;
}

function trimIncompleteRegisteredTag(source: string): string {
  const lt = source.lastIndexOf('<');
  if (
    lt === -1 ||
    source.length - lt > MAX_INCOMPLETE_TAG_LENGTH ||
    /[>\n\r]/.test(source.slice(lt))
  ) {
    return source;
  }
  if (isInsideOpenCodeContext(source.slice(0, lt))) {
    return source;
  }
  const lineStart =
    Math.max(
      source.lastIndexOf('\n', lt - 1),
      source.lastIndexOf('\r', lt - 1)
    ) + 1;
  if (isInsideInlineCodeOnLine(source, lt, lineStart)) {
    return source;
  }
  let backslashes = 0;
  for (let i = lt - 1; i >= lineStart && source[i] === '\\'; i -= 1) {
    backslashes += 1;
  }
  if (backslashes % 2 === 1) return source;

  const match = /^<\/?([A-Za-z][\w-]*)?/.exec(source.slice(lt));
  if (!match) return source;
  const name = match[1] ?? '';
  const typingName = match[0].length === source.length - lt;
  const couldBeTag = typingName
    ? REGISTERED_TAG_NAMES.some((tag) => tag.startsWith(name))
    : REGISTERED_TAG_NAME_SET.has(name);
  return couldBeTag ? source.slice(0, lt) : source;
}

// Single shared CommonMark block parser powering both AST+span parsing and
// inline-span collection for placeholder extraction.
function parseBlocksWithExactSpans(
  markdown: string,
  bodyStartOffset: number,
  maxNodes?: number,
  inlineSpans?: Array<[number, number]>,
  tagDepth = 0,
  parseCtx?: MarkdownInternalParseContext
): {
  readonly blockSpans: readonly ParsedMarkdownBlockSpan[];
  readonly children: Descendant[];
} {
  const lines = splitSourceLines(markdown, bodyStartOffset);
  const children: Descendant[] = [];
  const spans: ParsedMarkdownBlockSpan[] = [];
  const collectOnly = inlineSpans !== undefined;
  const blockLimit =
    maxNodes !== undefined && Number.isFinite(maxNodes) && maxNodes >= 0
      ? maxNodes
      : Number.POSITIVE_INFINITY;

  // Cursor tuple: [pos, col, vSpaces]
  const measure = (
    text: string,
    c: [number, number, number]
  ): [number, number, number] => {
    let indent = c[2];
    let col = c[1] + indent;
    let pos = c[0];
    while (pos < text.length) {
      const ch = text[pos];
      if (ch === ' ') {
        indent += 1;
        col += 1;
        pos += 1;
      } else if (ch === '\t') {
        const w = 4 - (col % 4);
        indent += w;
        col += w;
        pos += 1;
      } else break;
    }
    return [pos, col, indent];
  };
  const consume = (
    text: string,
    c: [number, number, number],
    maxCols: number
  ) => {
    let rem = maxCols;
    if (c[2] > 0) {
      const take = Math.min(rem, c[2]);
      c[2] -= take;
      c[1] += take;
      rem -= take;
    }
    while (rem > 0 && c[0] < text.length) {
      const ch = text[c[0]];
      if (ch === ' ') {
        c[0] += 1;
        c[1] += 1;
        rem -= 1;
      } else if (ch === '\t') {
        const w = 4 - (c[1] % 4);
        c[0] += 1;
        if (w <= rem) {
          c[1] += w;
          rem -= w;
        } else {
          c[1] += rem;
          c[2] = w - rem;
          rem = 0;
        }
      } else break;
    }
  };
  const stripCols = (text: string, n: number) => {
    if (n <= 0) return text;
    const c: [number, number, number] = [0, 0, 0];
    consume(text, c, n);
    return ' '.repeat(c[2]) + text.slice(c[0]);
  };
  const pushBlock = (
    block: Descendant,
    startOffset: number,
    endOffset: number
  ) => {
    const blockIndex = children.length;
    children.push(block);
    spans.push(
      makeBlockSpan(
        blockIndex,
        startOffset,
        endOffset,
        markdown.slice(startOffset, endOffset),
        serializeSingleBlock(block)
      )
    );
  };

  // Container stack: -1 = blockquote, >= 0 = list contentCol
  const containers: number[] = [];
  // Raw leaf state: 0=none, 1=fence, 2=indented_code, 3=html
  let leafKind = 0;
  let leafDepth = 0;
  let leafChar = '';
  let leafLen = 0;
  let leafIndent = 0;
  let leafLang = '';
  let leafEndTag = '';
  let leafStart = 0;
  let leafEnd = 0;
  let leafLines: string[] = [];

  let activePara: [number, number] | null = null;
  let listItems: ElementNode[] | null = null;
  let listOrdered = false;
  let listStart = 0;
  let listEnd = 0;

  const flushList = () => {
    if (!listItems) return;
    pushBlock(
      {
        children: listItems,
        type: listOrdered ? 'numbered-list' : 'bulleted-list',
      },
      listStart,
      listEnd
    );
    listItems = null;
  };
  const flushLeaf = () => {
    if (leafKind === 0) return;
    if (!collectOnly && (leafKind === 1 || leafKind === 2)) {
      if (leafKind === 2) {
        while (leafLines.length > 0 && leafLines.at(-1) === '') leafLines.pop();
      }
      pushBlock(
        {
          children: [{ text: leafLines.join('\n') }],
          ...(leafLang ? { lang: leafLang } : {}),
          type: 'code-block',
        },
        leafStart,
        leafEnd
      );
    } else if (!collectOnly && leafKind === 4) {
      const latex = leafLines.join('\n');
      pushBlock(
        {
          children: [{ text: '' }],
          latex,
          tex: latex,
          type: 'equation',
        },
        leafStart,
        leafEnd
      );
    }
    leafKind = 0;
  };
  const htmlEnds = (text: string, from: number) =>
    leafEndTag
      ? text.slice(from).toLowerCase().includes(leafEndTag)
      : text.includes('-->', from);

  for (let i = 0; i < lines.length; i += 1) {
    if (!collectOnly && children.length > blockLimit) break;
    const [lineStart, lineEnd, lineText] = lines[i];
    const cur: [number, number, number] = [0, 0, 0];

    let matched = 0;
    for (const cc of containers) {
      const [pos, col, ind] = measure(lineText, cur);
      if (cc < 0) {
        if (ind <= 3 && pos < lineText.length && lineText[pos] === '>') {
          cur[0] = pos + 1;
          cur[1] = col + 1;
          cur[2] = 0;
          consume(lineText, cur, 1);
          matched += 1;
        } else break;
      } else if (pos >= lineText.length || ind >= cc) {
        consume(lineText, cur, cc);
        matched += 1;
      } else break;
    }

    if (leafKind !== 0) {
      if (matched < leafDepth) {
        flushLeaf();
        containers.length = matched;
        activePara = null;
      } else if (leafKind === 1) {
        const [pos, , ind] = measure(lineText, cur);
        const tail = lineText.slice(pos).trimEnd();
        if (
          ind <= 3 &&
          tail.length >= leafLen &&
          tail.startsWith(leafChar) &&
          tail.replaceAll(leafChar, '') === ''
        ) {
          leafEnd = lineEnd;
          flushLeaf();
        } else if (!collectOnly) {
          leafLines.push(stripCols(lineText, leafIndent));
          leafEnd = lineEnd;
        }
        continue;
      } else if (leafKind === 2) {
        const [pos, , ind] = measure(lineText, cur);
        if (pos >= lineText.length) {
          if (!collectOnly) leafLines.push('');
          continue;
        }
        if (ind >= 4) {
          if (!collectOnly) {
            consume(lineText, cur, 4);
            leafLines.push(' '.repeat(cur[2]) + lineText.slice(cur[0]));
            leafEnd = lineEnd;
          }
          continue;
        }
        flushLeaf();
      } else if (leafKind === 4) {
        const [pos, , ind] = measure(lineText, cur);
        const tail = lineText.slice(pos).trimEnd();
        if (
          ind <= 3 &&
          tail.length >= leafLen &&
          tail.startsWith('$') &&
          tail.replaceAll('$', '') === ''
        ) {
          leafEnd = lineEnd;
          flushLeaf();
        } else if (!collectOnly) {
          leafLines.push(stripCols(lineText, leafIndent));
          leafEnd = lineEnd;
        }
        continue;
      } else {
        if (htmlEnds(lineText, cur[0])) leafKind = 0;
        continue;
      }
    }

    if (measure(lineText, cur)[0] >= lineText.length) {
      flushList();
      containers.length = matched;
      activePara = null;
      continue;
    }
    if (matched < containers.length) {
      containers.length = matched;
      activePara = null;
    }

    while (true) {
      const [pos, col, ind] = measure(lineText, cur);
      if (pos >= lineText.length) {
        activePara = null;
        break;
      }
      if (ind >= 4 && activePara === null && !listItems) {
        leafKind = 2;
        leafDepth = containers.length;
        leafLang = '';
        leafStart = lineStart;
        leafEnd = lineEnd;
        leafLines = collectOnly
          ? []
          : [stripCols(lineText.slice(cur[0]), 4 - cur[2])];
        break;
      }
      if (ind <= 3) {
        const rest = lineText.slice(pos);
        if (rest.startsWith('>')) {
          activePara = null;
          if (!collectOnly) {
            flushList();
            if (lineText.startsWith('> ')) {
              pushBlock(
                {
                  children: parseInlineMarkdown(
                    lineText.slice(2),
                    true,
                    undefined,
                    0,
                    undefined,
                    parseCtx
                  ),
                  type: 'blockquote',
                },
                lineStart,
                lineEnd
              );
              break;
            }
          } else {
            containers.push(-1);
            cur[0] = pos + 1;
            cur[1] = col + 1;
            cur[2] = 0;
            consume(lineText, cur, 1);
            continue;
          }
        }
        const fm = /^(`{3,}|~{3,})(.*)$/.exec(rest);
        if (fm && (!fm[1].startsWith('`') || !fm[2].includes('`'))) {
          flushList();
          activePara = null;
          leafKind = 1;
          leafDepth = containers.length;
          leafChar = fm[1][0];
          leafLen = fm[1].length;
          leafIndent = ind;
          leafLang = sanitizeCodeFenceLang(fm[2].trim());
          leafStart = lineStart;
          leafEnd = lineEnd;
          leafLines = [];
          break;
        }
        if (parseCtx?.math && rest.startsWith('$$')) {
          const dm = /^(\${2,})(.*)$/.exec(rest);
          if (dm) {
            const fenceLen = dm[1].length;
            const after = dm[2];
            const trimmedAfter = after.trimEnd();
            const closeDollar = '$'.repeat(fenceLen);
            if (
              trimmedAfter.length >= fenceLen &&
              trimmedAfter.endsWith(closeDollar)
            ) {
              const inner = trimmedAfter.slice(0, -fenceLen);
              if (inner.trim().length > 0 && !inner.includes('$')) {
                flushList();
                activePara = null;
                if (!collectOnly) {
                  const latex = inner.trim();
                  pushBlock(
                    {
                      children: [{ text: '' }],
                      latex,
                      tex: latex,
                      type: 'equation',
                    },
                    lineStart,
                    lineEnd
                  );
                }
                break;
              }
            }
            if (!after.includes('$')) {
              flushList();
              activePara = null;
              leafKind = 4;
              leafDepth = containers.length;
              leafChar = '$';
              leafLen = fenceLen;
              leafIndent = ind;
              leafLang = '';
              leafStart = lineStart;
              leafEnd = lineEnd;
              leafLines = [];
              break;
            }
          }
        }
        if (/^([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(rest)) {
          flushList();
          activePara = null;
          if (!collectOnly) {
            pushBlock(
              { children: [{ text: '' }], type: 'hr' },
              lineStart,
              lineEnd
            );
          }
          break;
        }
        const hm = /^(#{1,6})(?:[ \t]+|$)/.exec(rest);
        if (hm) {
          flushList();
          activePara = null;
          const cPos = pos + hm[0].length;
          if (collectOnly) {
            if (cPos < lineText.length) {
              inlineSpans.push([lineStart + cPos, lineEnd]);
            }
          } else if (cPos > pos + hm[1].length) {
            pushBlock(
              {
                children: parseInlineMarkdown(
                  lineText.slice(cPos),
                  true,
                  undefined,
                  0,
                  undefined,
                  parseCtx
                ),
                type: `h${hm[1].length}`,
              },
              lineStart,
              lineEnd
            );
          } else {
            pushBlock(
              {
                children: parseInlineMarkdown(
                  lineText,
                  true,
                  undefined,
                  0,
                  undefined,
                  parseCtx
                ),
                type: 'paragraph',
              },
              lineStart,
              lineEnd
            );
          }
          break;
        }
        const htmlM = collectOnly
          ? /^(?:(<!--)|<(pre|script|style|textarea)(?=[\s>]|$))/iu.exec(rest)
          : null;
        if (htmlM) {
          activePara = null;
          leafEndTag = htmlM[2] ? `</${htmlM[2].toLowerCase()}>` : '';
          if (!htmlEnds(lineText, leafEndTag ? pos : pos + 2)) {
            leafKind = 3;
            leafDepth = containers.length;
          }
          break;
        }
        if (rest.startsWith('<')) {
          const parsedTag = parseRegisteredTag(rest, 0);
          if (parsedTag) {
            const afterTag = rest.slice(parsedTag.end);
            if (parsedTag.closing) {
              if (collectOnly && afterTag.trim() === '') {
                activePara = null;
                break;
              }
            } else {
              const tagKind = REGISTERED_BLOCK_TAGS.get(parsedTag.name);
              const isSelfClosing = parsedTag.selfClosing || tagKind === 'void';
              if (isSelfClosing && afterTag.trim() === '') {
                flushList();
                activePara = null;
                if (!collectOnly) {
                  pushBlock(
                    {
                      ...parsedTag.attrs,
                      children:
                        tagKind === 'void'
                          ? [{ text: '' }]
                          : [{ children: [{ text: '' }], type: 'paragraph' }],
                      type: parsedTag.name,
                    },
                    lineStart,
                    lineEnd
                  );
                }
                break;
              }

              const closeToken = `</${parsedTag.name}>`;
              const trimmedAfter = afterTag.trimEnd();
              if (!isSelfClosing && trimmedAfter.endsWith(closeToken)) {
                const innerRaw = trimmedAfter.slice(0, -closeToken.length);
                flushList();
                activePara = null;
                if (collectOnly) {
                  if (innerRaw.length > 0) {
                    const innerStart = lineStart + pos + parsedTag.end;
                    inlineSpans.push([
                      innerStart,
                      innerStart + innerRaw.length,
                    ]);
                  }
                } else {
                  pushBlock(
                    {
                      ...parsedTag.attrs,
                      children: [
                        {
                          children: parseInlineMarkdown(
                            innerRaw,
                            true,
                            undefined,
                            0,
                            undefined,
                            parseCtx
                          ),
                          type: 'paragraph',
                        },
                      ],
                      type: parsedTag.name,
                    },
                    lineStart,
                    lineEnd
                  );
                }
                break;
              }

              if (
                !isSelfClosing &&
                afterTag.trim() === '' &&
                tagDepth < MAX_REGISTERED_TAG_DEPTH
              ) {
                if (collectOnly) {
                  activePara = null;
                  break;
                }
                flushList();
                activePara = null;
                let depth = 1;
                let closeIdx = -1;
                let innerFenceChar = '';
                let innerFenceLen = 0;
                for (let j = i + 1; j < lines.length; j += 1) {
                  const candidate = lines[j][2].replace(/^ {0,3}/, '');
                  if (innerFenceChar) {
                    const tail = candidate.trimEnd();
                    if (
                      tail.length >= innerFenceLen &&
                      tail.startsWith(innerFenceChar) &&
                      tail.replaceAll(innerFenceChar, '') === ''
                    ) {
                      innerFenceChar = '';
                      innerFenceLen = 0;
                    }
                    continue;
                  }
                  const cfm = /^(`{3,}|~{3,})(.*)$/.exec(candidate);
                  if (
                    cfm &&
                    (!cfm[1].startsWith('`') || !cfm[2].includes('`'))
                  ) {
                    innerFenceChar = cfm[1][0];
                    innerFenceLen = cfm[1].length;
                    continue;
                  }
                  if (candidate.startsWith('<')) {
                    const nested = parseRegisteredTag(candidate, 0);
                    if (nested && nested.name === parsedTag.name) {
                      const nestedTail = candidate.slice(nested.end).trim();
                      if (nested.closing && nestedTail === '') {
                        depth -= 1;
                        if (depth === 0) {
                          closeIdx = j;
                          break;
                        }
                      } else if (
                        !nested.closing &&
                        !nested.selfClosing &&
                        nestedTail === ''
                      ) {
                        depth += 1;
                      }
                    }
                  }
                }

                const bodyEndLine =
                  closeIdx !== -1 ? closeIdx - 1 : lines.length - 1;
                const blockEndOffset =
                  closeIdx !== -1 ? lines[closeIdx][1] : lines[bodyEndLine][1];
                let innerChildren: Descendant[];
                if (bodyEndLine >= i + 1) {
                  const innerText = markdown.slice(
                    lines[i + 1][0],
                    lines[bodyEndLine][1]
                  );
                  const remainingLimit = Number.isFinite(blockLimit)
                    ? Math.max(0, blockLimit - children.length)
                    : undefined;
                  innerChildren = parseBlocksWithExactSpans(
                    innerText,
                    0,
                    remainingLimit,
                    undefined,
                    tagDepth + 1,
                    parseCtx
                  ).children;
                } else {
                  innerChildren = [
                    { children: [{ text: '' }], type: 'paragraph' },
                  ];
                }
                pushBlock(
                  {
                    ...parsedTag.attrs,
                    children: innerChildren,
                    type: parsedTag.name,
                  },
                  lineStart,
                  blockEndOffset
                );
                i = closeIdx !== -1 ? closeIdx : lines.length - 1;
                break;
              }
            }
          }
        }
        if (
          !collectOnly &&
          lineText.includes('|') &&
          i + 1 < lines.length &&
          isMarkdownTableSeparator(lines[i + 1][2])
        ) {
          flushList();
          activePara = null;
          const makeRow = (t: string, cellType: 'td' | 'th'): ElementNode => ({
            children: splitMarkdownTableRow(t).map((c) => ({
              children: parseInlineMarkdown(
                c,
                true,
                undefined,
                0,
                undefined,
                parseCtx
              ),
              type: cellType,
            })),
            type: 'tr',
          });
          const rows: ElementNode[] = [makeRow(lineText, 'th')];
          let endOffset = lines[i + 1][1];
          i += 1;
          while (
            i + 1 < lines.length &&
            lines[i + 1][2].trim() !== '' &&
            lines[i + 1][2].includes('|')
          ) {
            i += 1;
            rows.push(makeRow(lines[i][2], 'td'));
            endOffset = lines[i][1];
          }
          pushBlock({ children: rows, type: 'table' }, lineStart, endOffset);
          break;
        }
        if (collectOnly) {
          const lm = /^(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$)/.exec(rest);
          if (lm) {
            activePara = null;
            const mw = lm[0].length;
            cur[0] = pos + mw;
            cur[1] = col + mw;
            cur[2] = 0;
            const [ap, , ai] = measure(lineText, cur);
            const sp = ap >= lineText.length || ai >= 5 ? 1 : ai;
            consume(lineText, cur, sp);
            containers.push(ind + mw + sp);
            continue;
          }
        } else if (/^[-*]\s+/.test(lineText) || /^\d+\.\s+/.test(lineText)) {
          const ordered = /^\d+\.\s+/.test(lineText);
          if (listItems && listOrdered !== ordered) flushList();
          if (!listItems) {
            listItems = [];
            listOrdered = ordered;
            listStart = lineStart;
          }
          const body = lineText.replace(ordered ? /^\d+\.\s+/ : /^[-*]\s+/, '');
          const tm = !ordered ? /^\[( |x|X)\]\s+(.*)$/.exec(body) : null;
          listItems.push({
            ...(tm ? { checked: tm[1].toLowerCase() === 'x' } : {}),
            children: parseInlineMarkdown(
              tm ? tm[2] : body,
              true,
              undefined,
              0,
              undefined,
              parseCtx
            ),
            type: 'li',
          });
          listEnd = lineEnd;
          activePara = null;
          break;
        }
      }

      if (collectOnly) {
        if (activePara !== null) activePara[1] = lineEnd;
        else {
          activePara = [lineStart + cur[0], lineEnd];
          inlineSpans.push(activePara);
        }
      } else {
        flushList();
        pushBlock(
          {
            children: parseInlineMarkdown(
              lineText,
              true,
              undefined,
              0,
              undefined,
              parseCtx
            ),
            type: 'paragraph',
          },
          lineStart,
          lineEnd
        );
        activePara = [lineStart, lineEnd];
      }
      break;
    }
  }

  flushList();
  flushLeaf();

  if (!collectOnly && children.length === 0) {
    return {
      blockSpans: [
        makeBlockSpan(
          0,
          bodyStartOffset,
          markdown.length,
          markdown.slice(bodyStartOffset),
          ''
        ),
      ],
      children: [{ children: [{ text: '' }], type: 'paragraph' }],
    };
  }

  return { blockSpans: spans, children };
}

function normalizeBlockForSpanCompare(node: Descendant): unknown {
  if (isTextNode(node)) return node;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(node)) {
    if (key === 'id') continue;
    if (key === 'children') {
      out.children = node.children.map(normalizeBlockForSpanCompare);
    } else {
      out[key] = (node as Record<string, unknown>)[key];
    }
  }
  return out;
}

function blocksMatchForSpanReuse(a: Descendant, b: Descendant): boolean {
  return sameValue(
    normalizeBlockForSpanCompare(a),
    normalizeBlockForSpanCompare(b)
  );
}

/** Reads stored YAML or TOML Markdown frontmatter metadata from a document. */
export function getMarkdownFrontmatter(
  document:
    | DocumentValue
    | Readonly<{ meta?: Readonly<Record<string, unknown>> }>
): MarkdownFrontmatter | undefined {
  const raw = document?.meta?.['markdown.frontmatter'];
  if (
    typeof raw === 'object' &&
    raw !== null &&
    'format' in raw &&
    'value' in raw &&
    ((raw as { format?: unknown }).format === 'yaml' ||
      (raw as { format?: unknown }).format === 'toml') &&
    typeof (raw as { value?: unknown }).value === 'string'
  ) {
    return raw as MarkdownFrontmatter;
  }
  return undefined;
}

const UTF8_ENCODER = new TextEncoder();

function markdownLimitError(
  limit: 'maxBytes' | 'maxCharacters' | 'maxDepth' | 'maxNodes',
  actual: number,
  maximum: number,
  message: string
): MarkdownErrorDiagnostic {
  return {
    actual,
    code: 'markdown-limit-exceeded',
    limit,
    maximum,
    message,
    severity: 'error',
  };
}

const isInvalidLimit = (v: unknown): boolean =>
  typeof v !== 'number' || !Number.isFinite(v) || v < 0;

function checkByteCountLimit(
  candidateBytes: number,
  limits?: Partial<MarkdownParseLimits>,
  label = 'Markdown input size'
): MarkdownErrorDiagnostic | null {
  if (!limits || limits.maxBytes === undefined) return null;
  const { maxBytes } = limits;
  if (isInvalidLimit(maxBytes)) {
    return markdownLimitError(
      'maxBytes',
      candidateBytes,
      0,
      `Invalid maxBytes limit (${String(maxBytes)}).`
    );
  }
  if (candidateBytes > maxBytes) {
    return markdownLimitError(
      'maxBytes',
      candidateBytes,
      maxBytes,
      `${label} (${candidateBytes} bytes) exceeds maxBytes (${maxBytes}).`
    );
  }
  return null;
}

function checkMarkdownSourceByteLimit(
  source: string,
  limits?: Partial<MarkdownParseLimits>
): MarkdownErrorDiagnostic | null {
  if (!limits || limits.maxBytes === undefined) return null;
  return (
    checkByteCountLimit(source.length, limits) ??
    checkByteCountLimit(UTF8_ENCODER.encode(source).byteLength, limits)
  );
}

function checkParsedNodesLimits(
  nodes: readonly Descendant[],
  limits?: Partial<MarkdownParseLimits>,
  counter?: { count: number }
): MarkdownErrorDiagnostic | null {
  if (!limits) return null;
  const { maxDepth, maxNodes } = limits;
  if (maxNodes !== undefined && isInvalidLimit(maxNodes)) {
    return markdownLimitError(
      'maxNodes',
      0,
      0,
      `Invalid maxNodes limit (${String(maxNodes)}).`
    );
  }
  if (maxDepth !== undefined && isInvalidLimit(maxDepth)) {
    return markdownLimitError(
      'maxDepth',
      0,
      0,
      `Invalid maxDepth limit (${String(maxDepth)}).`
    );
  }
  if (maxNodes === undefined && maxDepth === undefined) return null;

  let count = counter?.count ?? 0;
  const stack: Array<[number, Descendant]> = [];
  for (let i = nodes.length - 1; i >= 0; i -= 1) stack.push([1, nodes[i]]);
  while (stack.length > 0) {
    const entry = stack.pop();
    if (!entry) break;
    const [depth, node] = entry;
    count += 1;
    if (counter) counter.count = count;
    if (maxNodes !== undefined && count > maxNodes) {
      return markdownLimitError(
        'maxNodes',
        count,
        maxNodes,
        `Markdown node count (${count}) exceeds maxNodes (${maxNodes}).`
      );
    }
    if (maxDepth !== undefined && depth > maxDepth) {
      return markdownLimitError(
        'maxDepth',
        depth,
        maxDepth,
        `Markdown depth (${depth}) exceeds maxDepth (${maxDepth}).`
      );
    }
    if (isElementNode(node) && Array.isArray(node.children)) {
      for (let i = node.children.length - 1; i >= 0; i -= 1) {
        stack.push([depth + 1, node.children[i]]);
      }
    }
  }
  return null;
}

function normalizeStandaloneCr(source: string): string {
  return source.includes('\r') ? source.replace(/\r(?!\n)/gu, '\n') : source;
}

function extractPlaceholdersFromBody(
  body: string,
  tag: string
): PlaceholderMatch[] {
  if (!body.includes(`<${tag}`) || !body.includes('>')) return [];
  const inlineSpans: Array<[number, number]> = [];
  parseBlocksWithExactSpans(body, 0, undefined, inlineSpans);
  const matches: PlaceholderMatch[] = [];
  for (const [start, end] of inlineSpans) {
    parseInlineMarkdown(body.slice(start, end), true, tag, start, matches);
  }
  return matches;
}

function stripUnsupportedFootnotes(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const definedLabels = new Set<string>();
  const keptLines: string[] = [];
  for (const line of lines) {
    const defMatch = /^\[\^([^\]\s]+)\]:(?:\s|$)/.exec(line);
    if (defMatch) {
      definedLabels.add(defMatch[1]);
      continue;
    }
    keptLines.push(line);
  }
  if (definedLabels.size === 0) return markdown;
  return keptLines
    .join('\n')
    .replace(/\[\^([^\]\s]+)\]/g, (full, label: string) =>
      definedLabels.has(label) ? '' : full
    );
}

/** Parses a Markdown string into a structured document result with diagnostics. */
export function parseMarkdownDocument(
  markdown: string,
  options?: MarkdownParseOptions,
  parseCtx?: MarkdownInternalParseContext
): MarkdownDocumentParseResult {
  const byteErr = checkMarkdownSourceByteLimit(markdown, options?.limits);
  if (byteErr) return { diagnostics: [byteErr], ok: false };
  const effectiveMarkdown =
    options?.lossPolicy === 'allow'
      ? stripUnsupportedFootnotes(markdown)
      : markdown;
  const res = parseMarkdownWithSpans(effectiveMarkdown, options, parseCtx);
  return res.ok
    ? { diagnostics: res.diagnostics, document: res.document, ok: true }
    : res;
}

function resolveSchemaLookupFromOptions(options?: MarkdownParseOptions): {
  readonly read: {
    readonly schema: {
      readonly element: (type: string) => unknown;
    };
  };
} | null {
  const rawSchema = options?.schema as
    | {
        readonly element?: (type: string) => unknown;
        readonly nodes?: ReadonlyMap<string, unknown>;
      }
    | undefined;
  const elementFn = rawSchema?.element;
  if (rawSchema && typeof elementFn === 'function') {
    return {
      read: { schema: { element: (t) => elementFn.call(rawSchema, t) } },
    };
  }
  if (rawSchema?.nodes instanceof Map) {
    const nodesMap = rawSchema.nodes;
    return { read: { schema: { element: (t) => nodesMap.get(t) } } };
  }
  const rawPlugins = options?.plugins;
  if (!Array.isArray(rawPlugins) || rawPlugins.length === 0) return null;
  const knownTypes = new Set<string>();
  const visited = new Set<object>();
  const visit = (item: unknown): void => {
    if (!item) return;
    if (Array.isArray(item)) {
      for (const sub of item) visit(sub);
      return;
    }
    if (typeof item !== 'object') return;
    if (visited.has(item)) return;
    visited.add(item);
    const rec = item as Record<string, unknown>;
    if (rec.__configured === true && rec.handle) {
      visit(rec.handle);
    }
    if (rec.base && typeof rec.base === 'object') {
      visit(rec.base);
    }
    const spec =
      rec.spec && typeof rec.spec === 'object'
        ? (rec.spec as Record<string, unknown>)
        : rec;
    const nodeSpec =
      spec.node && typeof spec.node === 'object'
        ? (spec.node as Record<string, unknown>)
        : undefined;
    const schemaSpec =
      spec.schema && typeof spec.schema === 'object'
        ? (spec.schema as Record<string, unknown>)
        : undefined;
    const schemaEl =
      schemaSpec?.element && typeof schemaSpec.element === 'object'
        ? (schemaSpec.element as Record<string, unknown>)
        : undefined;
    const directSchema =
      rec.schema && typeof rec.schema === 'object'
        ? (rec.schema as Record<string, unknown>)
        : undefined;
    for (const candidate of [
      nodeSpec?.type,
      schemaEl?.type,
      schemaSpec?.type,
      directSchema?.type,
    ]) {
      if (typeof candidate === 'string' && candidate.length > 0) {
        knownTypes.add(candidate);
      }
    }
    if (Array.isArray(spec.dependencies)) visit(spec.dependencies);
    if (Array.isArray(spec.plugins)) visit(spec.plugins);
    if (Array.isArray(rec.dependencies)) visit(rec.dependencies);
    if (Array.isArray(rec.plugins)) visit(rec.plugins);
    if (Array.isArray(spec.nodes)) {
      for (const n of spec.nodes) {
        if (
          n &&
          typeof n === 'object' &&
          typeof (n as { readonly type?: unknown }).type === 'string'
        ) {
          knownTypes.add((n as { readonly type: string }).type);
        }
      }
    }
  };
  visit(rawPlugins);
  if (knownTypes.size === 0) return null;
  return {
    read: {
      schema: {
        element: (t) => (knownTypes.has(t) ? { type: t } : undefined),
      },
    },
  };
}

const WIKILINK_INLINE_RE = /(!)?\[\[([^\]\n]+)\]\]/gu;

function hasReferencePluginInOptions(options?: MarkdownParseOptions): boolean {
  const plugins = options?.plugins;
  if (!Array.isArray(plugins)) return false;
  return plugins.some((p) => {
    if (!p || typeof p !== 'object') return false;
    const rec = p as {
      readonly handle?: { readonly key?: unknown };
      readonly key?: unknown;
      readonly name?: unknown;
    };
    return (
      rec.key === 'reference' ||
      rec.name === 'reference' ||
      rec.handle?.key === 'reference'
    );
  });
}

function expandWikilinksInDescendants(
  nodes: readonly Descendant[]
): Descendant[] {
  const out: Descendant[] = [];
  for (const node of nodes) {
    if (isTextNode(node)) {
      if (node.code || !node.text.includes('[[')) {
        out.push(node);
        continue;
      }
      WIKILINK_INLINE_RE.lastIndex = 0;
      let cursor = 0;
      let match: RegExpExecArray | null;
      let matchedAny = false;
      while ((match = WIKILINK_INLINE_RE.exec(node.text)) !== null) {
        matchedAny = true;
        if (match.index > cursor) {
          out.push({ ...node, text: node.text.slice(cursor, match.index) });
        }
        const isEmbed = match[1] === '!';
        const inner = match[2];
        const pipeIdx = inner.indexOf('|');
        const targetPart = (
          pipeIdx === -1 ? inner : inner.slice(0, pipeIdx)
        ).trim();
        const aliasPart = pipeIdx === -1 ? '' : inner.slice(pipeIdx + 1).trim();
        const hashIdx = targetPart.indexOf('#');
        const refTarget = (
          hashIdx === -1 ? targetPart : targetPart.slice(0, hashIdx)
        ).trim();
        const rawFrag =
          hashIdx === -1 ? '' : targetPart.slice(hashIdx + 1).trim();
        const blockId = rawFrag.startsWith('^')
          ? rawFrag.slice(1).trim()
          : rawFrag;
        if (refTarget.length > 0) {
          out.push({
            ...(aliasPart.length > 0 ? { alias: aliasPart } : {}),
            ...(blockId.length > 0 ? { blockId } : {}),
            children: [{ text: '' }],
            ...(isEmbed ? { embed: true } : {}),
            ref: refTarget,
            type: 'reference',
          });
        } else {
          out.push({ ...node, text: match[0] });
        }
        cursor = match.index + match[0].length;
      }
      if (!matchedAny) {
        out.push(node);
      } else if (cursor < node.text.length) {
        out.push({ ...node, text: node.text.slice(cursor) });
      }
    } else if (isElementNode(node)) {
      if (
        node.type === 'code-block' ||
        node.type === 'code_block' ||
        node.type === 'codeBlock'
      ) {
        out.push(node);
      } else {
        out.push({
          ...node,
          children: expandWikilinksInDescendants(node.children),
        });
      }
    } else {
      out.push(node);
    }
  }
  return out;
}

/** Parses Markdown into a document while tracking exact source offsets for each block. */
export function parseMarkdownWithSpans(
  markdown: string,
  options?: MarkdownParseOptions,
  parseCtx?: MarkdownInternalParseContext
): MarkdownSpanParseResult {
  const byteErr = checkMarkdownSourceByteLimit(markdown, options?.limits);
  if (byteErr) {
    return { diagnostics: [byteErr], ok: false };
  }
  const normalized = normalizeStandaloneCr(markdown);
  const [, frontmatter, frontmatterEndOffset] =
    splitMarkdownFrontmatter(normalized);
  const optionMath =
    parseCtx?.math === undefined
      ? readRemarkMathConfig(options?.remarkPlugins)
      : undefined;
  const effectiveParseCtx = optionMath
    ? { ...parseCtx, math: optionMath }
    : parseCtx;
  const { blockSpans: rawSpans, children: parsedChildren } =
    parseBlocksWithExactSpans(
      normalized,
      frontmatterEndOffset,
      options?.limits?.maxNodes,
      undefined,
      0,
      effectiveParseCtx
    );
  const rawChildren = hasReferencePluginInOptions(options)
    ? expandWikilinksInDescendants(parsedChildren)
    : parsedChildren;
  const schemaHost = resolveSchemaLookupFromOptions(options);
  let children: Descendant[] = rawChildren;
  let blockSpans: readonly ParsedMarkdownBlockSpan[] = rawSpans;
  if (schemaHost) {
    const adaptedChildren: Descendant[] = [];
    const adaptedSpans: ParsedMarkdownBlockSpan[] = [];
    for (let i = 0; i < rawChildren.length; i += 1) {
      const origBlock = rawChildren[i];
      const origSpan = rawSpans[i];
      const mapped = adaptParsedBlocksToEditorSchema([origBlock], schemaHost);
      if (mapped.length === 1) {
        const blk = mapped[0];
        const nextIdx = adaptedChildren.length;
        adaptedChildren.push(blk);
        if (origSpan) {
          adaptedSpans.push(
            makeBlockSpan(
              nextIdx,
              origSpan.startOffset,
              origSpan.endOffset,
              normalized.slice(origSpan.startOffset, origSpan.endOffset),
              serializeSingleBlock(blk)
            )
          );
        }
      } else if (mapped.length > 1) {
        const itemLines = origSpan
          ? splitSourceLines(
              normalized.slice(origSpan.startOffset, origSpan.endOffset),
              0
            )
          : [];
        for (let k = 0; k < mapped.length; k += 1) {
          const blk = mapped[k];
          const nextIdx = adaptedChildren.length;
          adaptedChildren.push(blk);
          if (origSpan) {
            const lineInfo = itemLines[k];
            const startOff = lineInfo
              ? origSpan.startOffset + lineInfo[0]
              : origSpan.startOffset;
            const endOff = lineInfo
              ? origSpan.startOffset + lineInfo[1]
              : origSpan.endOffset;
            adaptedSpans.push(
              makeBlockSpan(
                nextIdx,
                startOff,
                endOff,
                normalized.slice(startOff, endOff),
                serializeSingleBlock(blk)
              )
            );
          }
        }
      }
    }
    children =
      adaptedChildren.length > 0
        ? adaptedChildren
        : [{ children: [{ text: '' }], type: 'paragraph' }];
    blockSpans = adaptedSpans;
  }
  const treeErr = checkParsedNodesLimits(children, options?.limits);
  if (treeErr) {
    return { diagnostics: [treeErr], ok: false };
  }
  const rawLineEnding: '\n' | '\r\n' = markdown.includes('\r\n')
    ? '\r\n'
    : '\n';
  return {
    blockSpans,
    diagnostics: [],
    document: {
      children,
      ...(frontmatter ? { meta: { 'markdown.frontmatter': frontmatter } } : {}),
    },
    ...(frontmatter
      ? {
          frontmatterSpan: {
            endOffset: frontmatterEndOffset,
            startOffset: 0,
          },
        }
      : {}),
    ok: true,
    rawLineEnding,
  };
}

/** Serializes an updated document to Markdown while preserving unchanged source spans. */
export function serializeMarkdownPreservingSpans(
  input: SerializeMarkdownPreservingSpansInput
): MarkdownSpanSerializeResult;
/** Serializes a document value or node list directly into a Markdown string. */
export function serializeMarkdownPreservingSpans(
  source: DocumentValue | readonly Descendant[]
): string;
export function serializeMarkdownPreservingSpans(
  inputOrSource:
    | SerializeMarkdownPreservingSpansInput
    | DocumentValue
    | readonly Descendant[]
): MarkdownSpanSerializeResult | string {
  if (
    typeof inputOrSource === 'object' &&
    inputOrSource !== null &&
    !Array.isArray(inputOrSource) &&
    'nextDoc' in inputOrSource
  ) {
    const input = inputOrSource;
    const { baseDoc, baseSpans, baseText, options } = input;
    const projectedNext = projectMarkdownSource(
      input.nextDoc,
      options?.projection
    ) as DocumentValue;
    const eol = baseText.includes('\r\n') ? '\r\n' : '\n';

    const [, baseFm, baseFmEnd] = splitMarkdownFrontmatter(baseText);
    const nextFm = getMarkdownFrontmatter(projectedNext);
    const diagnostics: MarkdownWarningDiagnostic[] = [];
    let prefix = '';
    let frontmatterSpan: MarkdownTextSourceSpan | undefined;
    let hasEmittedFrontmatter = false;
    if (nextFm) {
      if (frontmatterContainsClosingFence(nextFm)) {
        if (options?.lossPolicy === 'reject') {
          return {
            diagnostics: [frontmatterOmittedDiag(nextFm, 'error')],
            ok: false,
          };
        }
        diagnostics.push(frontmatterOmittedDiag(nextFm, 'warning'));
      } else if (
        baseFm &&
        baseFm.format === nextFm.format &&
        baseFm.value === nextFm.value.replace(/\r\n?/g, '\n')
      ) {
        prefix = baseText.slice(0, baseFmEnd);
        frontmatterSpan = { endOffset: prefix.length, startOffset: 0 };
        hasEmittedFrontmatter = true;
      } else {
        const fmRes = serializeFrontmatterBlock(nextFm, eol);
        if (fmRes.ok) {
          prefix = fmRes.text;
          frontmatterSpan = { endOffset: prefix.length, startOffset: 0 };
          hasEmittedFrontmatter = true;
        }
      }
    }

    type BaseEntry = readonly [
      block: Descendant,
      id: string | null,
      index: number,
      span: MarkdownTextSourceSpan,
    ];
    const baseById = new Map<string, BaseEntry>();
    const baseByIndex = new Map<number, BaseEntry>();
    const validBaseSpans: MarkdownTextSourceSpan[] = [];

    for (let i = 0; i < baseDoc.children.length; i += 1) {
      const b = baseDoc.children[i];
      const id =
        isElementNode(b) && typeof b.id === 'string' && b.id.length > 0
          ? b.id
          : null;
      const span =
        (id && Object.hasOwn(baseSpans, id) ? baseSpans[id] : undefined) ??
        (Object.hasOwn(baseSpans, String(i))
          ? baseSpans[String(i)]
          : undefined);
      if (
        span &&
        span.startOffset >= 0 &&
        span.endOffset >= span.startOffset &&
        span.endOffset <= baseText.length
      ) {
        const entry: BaseEntry = [b, id, i, span];
        if (id) baseById.set(id, entry);
        baseByIndex.set(i, entry);
        validBaseSpans.push(span);
      }
    }

    let leadingGap = '';
    if (hasEmittedFrontmatter && projectedNext.children.length > 0) {
      if (
        baseFm &&
        validBaseSpans.length > 0 &&
        validBaseSpans[0].startOffset >= baseFmEnd
      ) {
        leadingGap = baseText.slice(baseFmEnd, validBaseSpans[0].startOffset);
      } else {
        leadingGap = eol;
      }
    } else if (
      !hasEmittedFrontmatter &&
      !baseFm &&
      validBaseSpans.length > 0 &&
      validBaseSpans[0].startOffset > 0
    ) {
      const gap = baseText.slice(0, validBaseSpans[0].startOffset);
      if (/^[\r\n \t]*$/.test(gap)) {
        leadingGap = gap;
      }
    }

    const hasNonEmptyBody =
      projectedNext.children.length > 1 ||
      (projectedNext.children.length === 1 &&
        serializeSingleBlock(projectedNext.children[0]).length > 0);
    if (
      hasEmittedFrontmatter &&
      hasNonEmptyBody &&
      !prefix.endsWith('\n') &&
      !prefix.endsWith('\r') &&
      !leadingGap.startsWith('\n') &&
      !leadingGap.startsWith('\r')
    ) {
      prefix = `${prefix}${eol}`;
      frontmatterSpan = { endOffset: prefix.length, startOffset: 0 };
      if (leadingGap.length === 0) {
        leadingGap = eol;
      }
    }

    let out = prefix + leadingGap;
    let preservedSpanCount = 0;
    let rewrittenSpanCount = 0;
    const outSpans: ParsedMarkdownBlockSpan[] = [];
    let prevPreservedEntry: BaseEntry | null = null;

    for (let j = 0; j < projectedNext.children.length; j += 1) {
      const nextBlock = projectedNext.children[j];
      const nextId =
        isElementNode(nextBlock) &&
        typeof nextBlock.id === 'string' &&
        nextBlock.id.length > 0
          ? nextBlock.id
          : null;
      let matched: BaseEntry | undefined;
      if (nextId) {
        matched = baseById.get(nextId);
        if (!matched) {
          const byIdx = baseByIndex.get(j);
          if (byIdx && byIdx[1] === null) matched = byIdx;
        }
      } else {
        matched = baseByIndex.get(j);
      }

      const canPreserve = Boolean(
        matched && blocksMatchForSpanReuse(matched[0], nextBlock)
      );

      if (j > 0) {
        let sep = `${eol}${eol}`;
        if (
          prevPreservedEntry &&
          canPreserve &&
          matched &&
          matched[2] === prevPreservedEntry[2] + 1 &&
          matched[3].startOffset >= prevPreservedEntry[3].endOffset
        ) {
          sep = baseText.slice(
            prevPreservedEntry[3].endOffset,
            matched[3].startOffset
          );
        }
        out += sep;
      }

      const startOffset = out.length;
      const encodedText = serializeSingleBlock(nextBlock).replaceAll('\n', eol);
      let blockText: string;
      if (canPreserve && matched) {
        blockText = baseText.slice(
          matched[3].startOffset,
          matched[3].endOffset
        );
        preservedSpanCount += 1;
        prevPreservedEntry = matched;
      } else {
        blockText = encodedText;
        rewrittenSpanCount += 1;
        prevPreservedEntry = null;
      }
      out += blockText;
      const endOffset = out.length;
      outSpans.push(
        makeBlockSpan(j, startOffset, endOffset, blockText, encodedText)
      );
    }

    const lastBaseSpan = validBaseSpans.at(-1);
    if (
      lastBaseSpan &&
      prevPreservedEntry &&
      prevPreservedEntry[2] === baseDoc.children.length - 1 &&
      lastBaseSpan.endOffset < baseText.length
    ) {
      const trailing = baseText.slice(lastBaseSpan.endOffset);
      if (/^[\r\n \t]*$/.test(trailing)) {
        out += trailing;
      }
    }

    return {
      blockSpans: outSpans,
      diagnostics,
      fellBackToFresh:
        preservedSpanCount === 0 && Object.keys(baseSpans).length === 0,
      ...(frontmatterSpan ? { frontmatterSpan } : {}),
      ok: true,
      preservedSpanCount,
      rewrittenSpanCount,
      text: out,
    };
  }
  return serializeMarkdownString(
    inputOrSource as DocumentValue | readonly Descendant[]
  );
}

/** Options configuring a span-preserving Markdown bridge codec. */
export interface MarkdownBridgeCodecOptions {
  readonly defaultReferenceFormat?: 'ref' | 'wikilink';
  readonly parseOptions?: MarkdownParseOptions;
  readonly plugins?: readonly unknown[];
  readonly schema?: unknown;
  readonly serializeOptions?: MarkdownSerializeOptions;
}

/** Parse result union returned by the Markdown bridge codec. */
export type MarkdownBridgeCodecParseResult =
  | Readonly<{
      blockSpans: readonly ParsedMarkdownBlockSpan[];
      document: DocumentValue;
      frontmatterSpan?: MarkdownTextSourceSpan;
      ok: true;
      rawLineEnding: '\n' | '\r\n';
    }>
  | Readonly<{
      message: string;
      ok: false;
    }>;

/** Serialize result union returned by the Markdown bridge codec. */
export type MarkdownBridgeCodecSerializeResult =
  | Readonly<{
      blockSpans: readonly ParsedMarkdownBlockSpan[];
      fellBackToFresh: boolean;
      frontmatterSpan?: MarkdownTextSourceSpan;
      ok: true;
      preservedSpanCount: number;
      rewrittenSpanCount: number;
      text: string;
    }>
  | Readonly<{
      message: string;
      ok: false;
    }>;

/** Creates a bridge codec pairing span-preserving Markdown parsing and serialization. */
export function createMarkdownBridgeCodec(
  options?: MarkdownBridgeCodecOptions
) {
  const parseOpts: MarkdownParseOptions = {
    plugins: options?.plugins,
    schema: options?.schema,
    ...options?.parseOptions,
  };
  const serializeOpts: MarkdownSerializeOptions = {
    plugins: options?.plugins,
    schema: options?.schema,
    ...options?.serializeOptions,
  };
  const fail = (r: {
    readonly diagnostics: readonly [{ readonly message: string }, ...unknown[]];
  }) => ({ message: r.diagnostics[0].message, ok: false as const });
  return {
    decode: (markdown: string) => {
      const parsed = parseMarkdownDocument(markdown, parseOpts);
      return parsed.ok ? parsed.document : { children: [] };
    },
    encode: (source: DocumentValue | readonly Descendant[]) =>
      serializeMarkdownString(source, serializeOpts.projection),
    parse: (markdown: string) => parseMarkdownDocument(markdown, parseOpts),
    parseWithSpans: (source: string): MarkdownBridgeCodecParseResult => {
      const parsed = parseMarkdownWithSpans(source, parseOpts);
      if (!parsed.ok) return fail(parsed);
      return {
        blockSpans: parsed.blockSpans,
        document: parsed.document,
        ...(parsed.frontmatterSpan
          ? { frontmatterSpan: parsed.frontmatterSpan }
          : {}),
        ok: true,
        rawLineEnding: parsed.rawLineEnding,
      };
    },
    serialize: (source: DocumentValue | readonly Descendant[]) =>
      serializeMarkdown(source, serializeOpts),
    serializeFresh: (
      document: DocumentValue
    ): MarkdownBridgeCodecSerializeResult => {
      const serialized = serializeMarkdownWithDiagnostics(
        document,
        serializeOpts
      );
      if (!serialized.ok) return fail(serialized);
      const text = serialized.data;
      const parsed = parseMarkdownWithSpans(text, parseOpts);
      return {
        blockSpans: parsed.ok ? parsed.blockSpans : [],
        fellBackToFresh: true,
        ...(parsed.ok && parsed.frontmatterSpan
          ? { frontmatterSpan: parsed.frontmatterSpan }
          : {}),
        ok: true,
        preservedSpanCount: 0,
        rewrittenSpanCount: document.children.length,
        text,
      };
    },
    serializePreservingSpans: (
      input: Omit<
        SerializeMarkdownPreservingSpansInput,
        'options' | 'parseOptions'
      >
    ): MarkdownBridgeCodecSerializeResult => {
      const serialized = serializeMarkdownPreservingSpans({
        ...input,
        options: serializeOpts,
        parseOptions: options?.parseOptions,
      });
      if (!serialized.ok) return fail(serialized);
      return {
        blockSpans: serialized.blockSpans,
        fellBackToFresh: serialized.fellBackToFresh,
        ...(serialized.frontmatterSpan
          ? { frontmatterSpan: serialized.frontmatterSpan }
          : {}),
        ok: true,
        preservedSpanCount: serialized.preservedSpanCount,
        rewrittenSpanCount: serialized.rewrittenSpanCount,
        text: serialized.text,
      };
    },
  };
}

/** Creates an incremental Markdown stream parser for chunked text input. */
export function createMarkdownStream(
  options?: MarkdownStreamOptions,
  adapt?: (nodes: readonly Descendant[]) => Descendant[],
  parseCtx?: MarkdownInternalParseContext
): MarkdownStream {
  let buffer = '';
  let bufferBytes = 0;
  const limits = options?.limits;

  const parseSource = (src: string, isFinal: boolean): Descendant[] => {
    const effective = isFinal ? src : trimIncompleteRegisteredTag(src);
    if (options?.mode === 'inline') {
      return parseInlineMarkdown(
        effective,
        true,
        undefined,
        0,
        undefined,
        parseCtx
      );
    }
    const frontmatterEndOffset = splitMarkdownFrontmatter(effective)[2];
    const parsed = parseBlocksWithExactSpans(
      effective,
      frontmatterEndOffset,
      undefined,
      undefined,
      0,
      parseCtx
    ).children;
    return adapt ? adapt(parsed) : parsed;
  };

  const evaluateCandidate = (
    candidateSource: string,
    candidateBytes: number,
    isFinal = false
  ): MarkdownStreamSnapshot => {
    const err = checkByteCountLimit(
      candidateBytes,
      limits,
      'Markdown stream size'
    );
    if (err) return { diagnostics: [err], ok: false };
    const nodes = parseSource(candidateSource, isFinal);
    const treeErr = checkParsedNodesLimits(nodes, limits);
    if (treeErr) return { diagnostics: [treeErr], ok: false };
    return {
      diagnostics: [],
      nodes,
      ok: true,
    };
  };

  return {
    append: (chunk) => {
      const joinsSurrogatePair =
        buffer.length > 0 &&
        chunk.length > 0 &&
        buffer.charCodeAt(buffer.length - 1) >= 0xd8_00 &&
        buffer.charCodeAt(buffer.length - 1) <= 0xdb_ff &&
        chunk.charCodeAt(0) >= 0xdc_00 &&
        chunk.charCodeAt(0) <= 0xdf_ff;
      if (limits?.maxBytes !== undefined) {
        const fastErr = checkByteCountLimit(
          bufferBytes + chunk.length,
          limits,
          'Markdown stream size'
        );
        if (fastErr) return { diagnostics: [fastErr], ok: false };
      }
      const nextBytes =
        bufferBytes +
        UTF8_ENCODER.encode(chunk).byteLength -
        (joinsSurrogatePair ? 2 : 0);
      const snap = evaluateCandidate(buffer + chunk, nextBytes, false);
      if (!snap.ok) return snap;
      buffer += chunk;
      bufferBytes = nextBytes;
      return snap;
    },
    finish: () => {
      const snap = evaluateCandidate(buffer, bufferBytes, true);
      if (!snap.ok) return snap;
      return {
        diagnostics: [],
        ok: true,
        slice: {
          content: snap.nodes,
          openEnd: 0,
          openStart: 0,
        },
      };
    },
    reset: () => {
      buffer = '';
      bufferBytes = 0;
    },
    set: (source) => {
      const byteErr = checkMarkdownSourceByteLimit(source, limits);
      if (byteErr) return { diagnostics: [byteErr], ok: false };
      const nextBytes = UTF8_ENCODER.encode(source).byteLength;
      const snap = evaluateCandidate(source, nextBytes, false);
      if (!snap.ok) return snap;
      buffer = source;
      bufferBytes = nextBytes;
      return snap;
    },
    snapshot: () => evaluateCandidate(buffer, bufferBytes, false),
    get source() {
      return buffer;
    },
  };
}

/** Minimal mdast root node shape containing child AST nodes. */
export type MdRoot = Readonly<{
  children: readonly unknown[];
  type: 'root';
}>;

/** Policy options controlling limits and loss handling when decoding mdast trees. */
export type MarkdownAstDecodePolicy = Readonly<{
  limits?: Partial<MarkdownAstDecodeLimits>;
  lossPolicy?: 'allow' | 'reject';
}>;

/** Options for decoding an mdast root with optional plugins and schema. */
export type MarkdownAstDecodeOptions = MarkdownAstDecodePolicy &
  Readonly<{
    plugins?: readonly unknown[];
    schema?: unknown;
  }>;

/** Policy options controlling loss handling, marks, and projection when encoding mdast. */
export type MarkdownAstEncodePolicy = Readonly<{
  lossPolicy?: 'allow' | 'reject';
  plainMarks?: readonly string[] | null;
  projection?: 'accepted' | 'current' | 'proposed' | 'rejected' | (string & {});
}>;

/** Options for encoding a document into mdast with optional plugins and schema. */
export type MarkdownAstEncodeOptions = MarkdownAstEncodePolicy &
  Readonly<{
    plugins?: readonly unknown[];
    schema?: unknown;
  }>;

/** Editor API options for encoding the current or given document into mdast. */
export type MarkdownAstEditorEncodeOptions<V = readonly Descendant[]> =
  MarkdownAstEncodePolicy &
    Readonly<{
      document?: DocumentValue & Readonly<{ children: V }>;
    }>;

/** Result union returned when encoding a Plate document into an mdast root. */
export type MarkdownAstEncodeResult =
  | Readonly<{
      ast: MdRoot;
      children: readonly unknown[];
      diagnostics: readonly MarkdownWarningDiagnostic[];
      ok: true;
      type: 'root';
    }>
  | Readonly<{
      diagnostics: readonly [MarkdownErrorDiagnostic, ...MarkdownDiagnostic[]];
      ok: false;
    }>;

/** Policy options configuring editor Markdown serialization without schema overrides. */
export type MarkdownSerializePolicy = Readonly<{
  lossPolicy?: 'allow' | 'reject';
  plainMarks?: readonly string[] | null;
  projection?: 'accepted' | 'current' | 'proposed' | 'rejected' | (string & {});
  remarkStringifyOptions?: Readonly<Record<string, unknown>> | null;
}>;

/** Public Markdown parsing, streaming, mdast, and serialization API on `MarkdownPlugin`. */
export type MarkdownApi<V = readonly Descendant[]> = Readonly<{
  decodeMdast: (
    ast: MdRoot,
    options?: MarkdownAstDecodePolicy
  ) => MarkdownDocumentParseResult<V>;
  deserialize: (md: string) => Descendant[];
  encodeMdast: (
    options?: MarkdownAstEditorEncodeOptions<V>
  ) => MarkdownAstEncodeResult;
  parse: (
    source: string,
    options?: MarkdownParsePolicy
  ) => MarkdownDocumentParseResult<V>;
  parseInline: (
    source: string,
    options?: MarkdownParsePolicy
  ) => MarkdownSliceParseResult<V>;
  parsePlaceholders: (
    source: string,
    options: MarkdownPlaceholderParseOptions
  ) => MarkdownPlaceholderParseResult<V>;
  parseSlice: (
    source: string,
    options?: MarkdownParsePolicy
  ) => MarkdownSliceParseResult<V>;
  serialize: (
    sourceOrOptions?:
      | DocumentValue
      | MarkdownSerializeOptions
      | readonly Descendant[]
  ) => MarkdownSerializeResult;
  stream: (options?: MarkdownStreamOptions) => MarkdownStream<V>;
}>;

interface MdNode {
  readonly alt?: string | null;
  readonly checked?: boolean | null;
  readonly children?: readonly MdNode[];
  readonly depth?: number;
  readonly lang?: string | null;
  readonly ordered?: boolean | null;
  readonly start?: number | null;
  readonly title?: string | null;
  readonly type: string;
  readonly url?: string;
  readonly value?: string;
}

function encodeInlineToMdast(nodes: readonly Descendant[]): MdNode[] {
  const out: MdNode[] = [];
  for (const node of nodes) {
    if (isTextNode(node)) {
      if (node.text.length === 0) continue;
      let cur: MdNode = node.code
        ? { type: 'inlineCode', value: node.text }
        : { type: 'text', value: node.text };
      if (node.strikethrough) cur = { children: [cur], type: 'delete' };
      if (node.italic) cur = { children: [cur], type: 'emphasis' };
      if (node.bold) cur = { children: [cur], type: 'strong' };
      out.push(cur);
    } else if (isElementNode(node)) {
      if (node.type === 'link' || node.type === 'a') {
        const href =
          typeof node.url === 'string'
            ? sanitizeInterchangeUrl(node.url)
            : null;
        const inner = encodeInlineToMdast(node.children);
        if (href) {
          out.push({ children: inner, type: 'link', url: href });
        } else {
          out.push(...inner);
        }
      } else if (node.type === 'img' || node.type === 'image') {
        const src =
          typeof node.url === 'string'
            ? sanitizeMarkdownImageUrl(node.url)
            : null;
        if (src) {
          out.push({
            ...(typeof node.alt === 'string' ? { alt: node.alt } : {}),
            type: 'image',
            url: src,
          });
        }
      } else {
        out.push(...encodeInlineToMdast(node.children));
      }
    }
  }
  return out;
}

const encodeContainerKids = (kids: readonly Descendant[]): MdNode[] =>
  kids.some(
    (c) =>
      isElementNode(c) &&
      c.type !== 'link' &&
      c.type !== 'a' &&
      c.type !== 'img' &&
      c.type !== 'image'
  )
    ? kids.map(encodeBlockToMdast)
    : [{ children: encodeInlineToMdast(kids), type: 'paragraph' }];

function encodeBlockToMdast(node: Descendant): MdNode {
  if (isTextNode(node)) {
    return {
      children: node.text.length > 0 ? encodeInlineToMdast([node]) : [],
      type: 'paragraph',
    };
  }
  const el = node;
  const hLvl = resolveHeadingLevel(el);
  if (hLvl !== null) {
    return {
      children: encodeInlineToMdast(el.children),
      depth: hLvl,
      type: 'heading',
    };
  }
  if (el.type === 'blockquote') {
    return { children: encodeContainerKids(el.children), type: 'blockquote' };
  }
  if (
    el.type === 'code-block' ||
    el.type === 'code_block' ||
    el.type === 'codeBlock'
  ) {
    const rawLang =
      typeof el.language === 'string' && el.language.length > 0
        ? el.language
        : typeof el.lang === 'string'
          ? el.lang
          : '';
    const lang = rawLang ? sanitizeCodeFenceLang(rawLang) : null;
    return {
      lang: lang || null,
      type: 'code',
      value: extractRawCodeText(el.children),
    };
  }
  if (el.type === 'hr' || el.type === 'horizontalRule') {
    return { type: 'thematicBreak' };
  }
  if (
    el.type === 'bulleted-list' ||
    el.type === 'ul' ||
    el.type === 'numbered-list' ||
    el.type === 'ol'
  ) {
    const ordered = el.type === 'numbered-list' || el.type === 'ol';
    const items: MdNode[] = el.children.filter(isElementNode).map((child) => ({
      ...(typeof child.checked === 'boolean' ? { checked: child.checked } : {}),
      children: encodeContainerKids(child.children),
      type: 'listItem',
    }));
    return {
      children: items,
      ordered,
      ...(ordered ? { start: 1 } : {}),
      type: 'list',
    };
  }
  if (el.type === 'table') {
    return {
      children: collectTableRows(el).map((row) => ({
        children: row.children.filter(isElementNode).map((cell) => ({
          children: encodeInlineToMdast(cell.children),
          type: 'tableCell',
        })),
        type: 'tableRow',
      })),
      type: 'table',
    };
  }
  if (el.type === 'img' || el.type === 'image') {
    const src =
      typeof el.url === 'string' ? sanitizeMarkdownImageUrl(el.url) : null;
    if (src) {
      return {
        children: [
          {
            ...(typeof el.alt === 'string' ? { alt: el.alt } : {}),
            type: 'image',
            url: src,
          },
        ],
        type: 'paragraph',
      };
    }
  }
  return {
    children: encodeInlineToMdast(el.children),
    type: 'paragraph',
  };
}

interface InlineMarks {
  readonly bold?: true;
  readonly italic?: true;
  readonly strikethrough?: true;
}

interface MdastDecodeState {
  readonly lossPolicy: 'allow' | 'reject';
  readonly unsafeErrors: MarkdownErrorDiagnostic[];
  readonly warnings: MarkdownWarningDiagnostic[];
}

function recordUnsafeMdastHtml(state: MdastDecodeState): void {
  const base = {
    code: 'markdown-unsafe-content' as const,
    impact: 'lossy' as const,
    message: 'Raw HTML node in mdast was omitted for safety.',
    nodeType: 'html',
    phase: 'parse' as const,
  };
  if (state.lossPolicy === 'reject') {
    state.unsafeErrors.push({ ...base, severity: 'error' });
  } else {
    state.warnings.push({ ...base, severity: 'warning' });
  }
}

const MDAST_PHRASING_MARKS: Readonly<Record<string, InlineMarks>> = {
  delete: { strikethrough: true },
  emphasis: { italic: true },
  strong: { bold: true },
};

function decodeMdastPhrasing(
  nodes: readonly MdNode[] | undefined,
  marks: InlineMarks = {},
  state?: MdastDecodeState
): Descendant[] {
  if (!Array.isArray(nodes) || nodes.length === 0) return [{ text: '' }];
  const out: Descendant[] = [];
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    if (node.type === 'html') {
      if (state) recordUnsafeMdastHtml(state);
      continue;
    }
    const extraMark = MDAST_PHRASING_MARKS[node.type];
    if (extraMark) {
      out.push(
        ...decodeMdastPhrasing(node.children, { ...marks, ...extraMark }, state)
      );
    } else if (node.type === 'text' || node.type === 'inlineCode') {
      const text = typeof node.value === 'string' ? node.value : '';
      out.push(
        node.type === 'inlineCode'
          ? { ...marks, code: true, text }
          : { ...marks, text }
      );
    } else if (node.type === 'break') {
      out.push({ ...marks, text: '\n' });
    } else if (node.type === 'link') {
      const safe =
        typeof node.url === 'string' ? sanitizeInterchangeUrl(node.url) : null;
      const children = decodeMdastPhrasing(node.children, marks, state);
      if (safe) out.push({ children, type: 'link', url: safe });
      else out.push(...children);
    } else if (node.type === 'image') {
      const safe =
        typeof node.url === 'string'
          ? sanitizeMarkdownImageUrl(node.url)
          : null;
      if (safe) {
        out.push({
          ...(typeof node.alt === 'string' ? { alt: node.alt } : {}),
          children: [{ text: '' }],
          type: 'image',
          url: safe,
        });
      } else if (typeof node.alt === 'string' && node.alt.length > 0) {
        out.push({ ...marks, text: node.alt });
      }
    } else if (Array.isArray(node.children)) {
      out.push(...decodeMdastPhrasing(node.children, marks, state));
    } else if (typeof node.value === 'string') {
      out.push({ ...marks, text: node.value });
    }
  }
  return out.length > 0 ? out : [{ text: '' }];
}

function decodeMdastContainerKids(
  rawKids: readonly MdNode[] | undefined,
  state?: MdastDecodeState
): Descendant[] {
  const valid = Array.isArray(rawKids)
    ? rawKids.filter((c): c is MdNode => Boolean(c) && typeof c === 'object')
    : [];
  if (valid.length === 1 && valid[0].type === 'paragraph') {
    return decodeMdastPhrasing(valid[0].children, {}, state);
  }
  const out: Descendant[] = [];
  for (const child of valid) {
    const blk = decodeMdastBlock(child, state);
    if (blk) out.push(blk);
  }
  return out.length > 0 ? out : [{ text: '' }];
}

function decodeMdastBlock(
  node: MdNode,
  state?: MdastDecodeState
): ElementNode | null {
  if (!node || typeof node !== 'object') return null;
  if (node.type === 'html') {
    if (state) recordUnsafeMdastHtml(state);
    return null;
  }
  if (node.type === 'heading') {
    const raw =
      typeof node.depth === 'number' && Number.isFinite(node.depth)
        ? node.depth
        : 1;
    return {
      children: decodeMdastPhrasing(node.children, {}, state),
      type: `h${Math.min(6, Math.max(1, Math.floor(raw)))}`,
    };
  }
  if (node.type === 'paragraph') {
    return {
      children: decodeMdastPhrasing(node.children, {}, state),
      type: 'paragraph',
    };
  }
  if (node.type === 'blockquote') {
    return {
      children: decodeMdastContainerKids(node.children, state),
      type: 'blockquote',
    };
  }
  if (node.type === 'code') {
    const lang =
      typeof node.lang === 'string' ? sanitizeCodeFenceLang(node.lang) : '';
    return {
      children: [{ text: typeof node.value === 'string' ? node.value : '' }],
      ...(lang ? { lang } : {}),
      type: 'code-block',
    };
  }
  if (node.type === 'thematicBreak') {
    return { children: [{ text: '' }], type: 'hr' };
  }
  if (node.type === 'list') {
    const items: ElementNode[] = (
      Array.isArray(node.children) ? node.children : []
    )
      .filter(
        (c): c is MdNode =>
          Boolean(c) && typeof c === 'object' && c.type === 'listItem'
      )
      .map((child) => ({
        ...(typeof child.checked === 'boolean'
          ? { checked: child.checked }
          : {}),
        children: decodeMdastContainerKids(child.children, state),
        type: 'li',
      }));
    return {
      children:
        items.length > 0 ? items : [{ children: [{ text: '' }], type: 'li' }],
      type: node.ordered ? 'numbered-list' : 'bulleted-list',
    };
  }
  if (node.type === 'table') {
    const rows: ElementNode[] = (
      Array.isArray(node.children) ? node.children : []
    )
      .filter(
        (r): r is MdNode =>
          Boolean(r) && typeof r === 'object' && r.type === 'tableRow'
      )
      .map((row, rIdx) => {
        const cellType = rIdx === 0 ? 'th' : 'td';
        const cells = (Array.isArray(row.children) ? row.children : [])
          .filter((c): c is MdNode => Boolean(c) && typeof c === 'object')
          .map((cell) => ({
            children: decodeMdastPhrasing(cell.children, {}, state),
            type: cellType,
          }));
        return {
          children:
            cells.length > 0
              ? cells
              : [{ children: [{ text: '' }], type: cellType }],
          type: 'tr',
        };
      });
    return {
      children:
        rows.length > 0
          ? rows
          : [
              {
                children: [{ children: [{ text: '' }], type: 'td' }],
                type: 'tr',
              },
            ],
      type: 'table',
    };
  }
  if (typeof node.value === 'string') {
    return { children: [{ text: node.value }], type: 'paragraph' };
  }
  if (Array.isArray(node.children)) {
    return {
      children: decodeMdastPhrasing(node.children, {}, state),
      type: 'paragraph',
    };
  }
  return null;
}

const DEFAULT_MDAST_MAX_DEPTH = 256;
const DEFAULT_MDAST_MAX_NODES = 100_000;
const DEFAULT_MDAST_MAX_CHARACTERS = 2_000_000;

function validateMdastLimits(
  root: MdRoot,
  limits: Partial<MarkdownAstDecodeLimits> | undefined
): MarkdownErrorDiagnostic | null {
  const bounds: Record<keyof MarkdownAstDecodeLimits, number> = {
    maxCharacters: DEFAULT_MDAST_MAX_CHARACTERS,
    maxDepth: DEFAULT_MDAST_MAX_DEPTH,
    maxNodes: DEFAULT_MDAST_MAX_NODES,
  };
  for (const key of ['maxNodes', 'maxDepth', 'maxCharacters'] as const) {
    const raw = limits?.[key];
    if (raw === undefined) continue;
    if (isInvalidLimit(raw)) {
      return markdownLimitError(
        key,
        0,
        0,
        `Invalid ${key} limit (${String(raw)}).`
      );
    }
    bounds[key] = Math.floor(raw);
  }
  const { maxCharacters, maxDepth, maxNodes } = bounds;
  const astErr = (
    limit: keyof MarkdownAstDecodeLimits,
    actual: number,
    max: number,
    label: string
  ) =>
    markdownLimitError(
      limit,
      actual,
      max,
      `Markdown AST ${label} (${actual}) exceeds ${limit} (${max}).`
    );

  let seenCount = 1;
  let charCount = 0;
  if (seenCount > maxNodes) {
    return astErr('maxNodes', seenCount, maxNodes, 'node count');
  }
  if (maxDepth < 1) return astErr('maxDepth', 1, maxDepth, 'depth');

  const ancestors = new Set<object>([root]);
  const stack: Array<{
    readonly depth: number;
    index: number;
    readonly items: readonly unknown[];
    readonly parent: object;
  }> = [];
  if (root.children.length > 0) {
    seenCount += root.children.length;
    if (seenCount > maxNodes) {
      return astErr('maxNodes', seenCount, maxNodes, 'node count');
    }
    stack.push({ depth: 2, index: 0, items: root.children, parent: root });
  }

  while (stack.length > 0) {
    const frame = stack.at(-1);
    if (!frame) break;
    if (frame.index >= frame.items.length) {
      ancestors.delete(frame.parent);
      stack.pop();
      continue;
    }
    const raw = frame.items[frame.index];
    frame.index += 1;
    if (!raw || typeof raw !== 'object') continue;
    if (ancestors.has(raw)) {
      return {
        code: 'markdown-schema-invalid',
        message: 'Cyclic mdast structure detected.',
        severity: 'error',
      };
    }
    if (frame.depth > maxDepth) {
      return astErr('maxDepth', frame.depth, maxDepth, 'depth');
    }
    const node = raw as MdNode;
    for (const v of [node.value, node.url, node.alt, node.title, node.lang]) {
      if (typeof v === 'string') charCount += v.length;
    }
    if (charCount > maxCharacters) {
      return astErr(
        'maxCharacters',
        charCount,
        maxCharacters,
        'character count'
      );
    }

    if (Array.isArray(node.children) && node.children.length > 0) {
      seenCount += node.children.length;
      if (seenCount > maxNodes) {
        return astErr('maxNodes', seenCount, maxNodes, 'node count');
      }
      ancestors.add(raw);
      stack.push({
        depth: frame.depth + 1,
        index: 0,
        items: node.children,
        parent: raw,
      });
    }
  }
  return null;
}

/** Decodes an mdast root tree into a Plate document result with diagnostics. */
export function decodeMdast(
  ast: MdRoot | MarkdownAstEncodeResult,
  options?: MarkdownAstDecodeOptions
): MarkdownDocumentParseResult {
  const schemaInvalid = (message: string): MarkdownDocumentParseResult => ({
    diagnostics: [
      { code: 'markdown-schema-invalid', message, severity: 'error' },
    ],
    ok: false,
  });
  if (!ast || typeof ast !== 'object') {
    return schemaInvalid('Markdown AST root must be a non-null object.');
  }
  if ('ok' in ast && !ast.ok) {
    const failed = ast as {
      readonly diagnostics?: readonly [
        MarkdownErrorDiagnostic,
        ...MarkdownDiagnostic[],
      ];
    };
    return Array.isArray(failed.diagnostics) && failed.diagnostics.length > 0
      ? { diagnostics: failed.diagnostics, ok: false }
      : schemaInvalid('Cannot decode failed mdast encode result.');
  }
  const root: MdRoot =
    'ast' in ast && ast.ast && typeof ast.ast === 'object' ? ast.ast : ast;

  if (root.type !== 'root' || !Array.isArray(root.children)) {
    return schemaInvalid(
      'Markdown AST root must have type "root" and an array of children.'
    );
  }

  const limitErr = validateMdastLimits(root, options?.limits);
  if (limitErr) {
    return {
      diagnostics: [limitErr],
      ok: false,
    };
  }

  const state: MdastDecodeState = {
    lossPolicy: options?.lossPolicy ?? 'allow',
    unsafeErrors: [],
    warnings: [],
  };

  const rawChildren = root.children as readonly MdNode[];
  let frontmatter: MarkdownFrontmatter | null = null;
  const blocks: ElementNode[] = [];

  for (let i = 0; i < rawChildren.length; i += 1) {
    const child = rawChildren[i];
    if (!child || typeof child !== 'object') continue;
    if (
      i === 0 &&
      (child.type === 'yaml' || child.type === 'toml') &&
      typeof child.value === 'string'
    ) {
      frontmatter = { format: child.type, value: child.value };
      continue;
    }
    const decoded = decodeMdastBlock(child, state);
    if (decoded) blocks.push(decoded);
  }

  if (state.unsafeErrors.length > 0) {
    return {
      diagnostics: [
        state.unsafeErrors[0],
        ...state.unsafeErrors.slice(1),
        ...state.warnings,
      ],
      ok: false,
    };
  }

  return {
    diagnostics: state.warnings,
    document: {
      children:
        blocks.length > 0
          ? blocks
          : [{ children: [{ text: '' }], type: 'paragraph' }],
      ...(frontmatter ? { meta: { 'markdown.frontmatter': frontmatter } } : {}),
    },
    ok: true,
  };
}

/** Encodes a Plate document value or node list into an mdast root tree. */
export function encodeMdast(
  source: DocumentValue | readonly Descendant[],
  options?: MarkdownAstEncodeOptions
): MarkdownAstEncodeResult {
  const projected = projectMarkdownSource(source, options?.projection);
  const frontmatter = !Array.isArray(projected)
    ? getMarkdownFrontmatter(projected as DocumentValue)
    : undefined;
  const blocks = Array.isArray(projected)
    ? projected
    : (projected as DocumentValue).children;

  const mdChildren: MdNode[] = [];
  if (frontmatter) {
    mdChildren.push({
      type: frontmatter.format,
      value: frontmatter.value,
    });
  }
  for (const block of blocks) {
    mdChildren.push(encodeBlockToMdast(block));
  }

  const ast: MdRoot = { children: mdChildren, type: 'root' };
  return {
    ast,
    children: ast.children,
    diagnostics: [],
    ok: true,
    type: 'root',
  };
}

function adaptParsedBlocksToEditorSchema(
  blocks: readonly Descendant[],
  editor: {
    readonly read: {
      readonly schema: {
        readonly element: (type: string) => unknown;
      };
    };
  }
): Descendant[] {
  const hasEl = (t: string): boolean => Boolean(editor.read.schema.element(t));
  const useUnifiedHeading = hasEl('heading') && !hasEl('h1');
  const paraType = hasEl('paragraph')
    ? 'paragraph'
    : hasEl('p')
      ? 'p'
      : 'paragraph';
  const useIndentList =
    !hasEl('bulleted-list') &&
    !hasEl('numbered-list') &&
    !hasEl('ul') &&
    !hasEl('ol') &&
    (hasEl('paragraph') || hasEl('p'));
  const useCamelTable = hasEl('tableRow') && hasEl('tableCell') && !hasEl('tr');
  const useUnifiedTdTable = hasEl('tr') && hasEl('td') && !hasEl('th');
  const headerCellType = useCamelTable
    ? hasEl('tableHeaderCell')
      ? 'tableHeaderCell'
      : 'tableCell'
    : 'td';
  const useCamelCodeBlock = hasEl('codeBlock') && !hasEl('code-block');
  const useCodeLine = hasEl('codeLine');
  const useHorizontalRule = hasEl('horizontalRule') && !hasEl('hr');
  const useImage = hasEl('image') && !hasEl('img');
  const useSnakeInlineEquation =
    hasEl('inline_equation') && !hasEl('inlineEquation');

  const adapt = (nodes: readonly Descendant[]): Descendant[] => {
    const out: Descendant[] = [];
    for (const node of nodes) {
      if (!isElementNode(node)) {
        out.push(node);
        continue;
      }
      if (useUnifiedHeading && /^h([1-6])$/.test(node.type)) {
        const level = Number(node.type.slice(1));
        out.push({
          ...node,
          children: adapt(node.children),
          level,
          type: 'heading',
        });
        continue;
      }
      if (
        useIndentList &&
        (node.type === 'bulleted-list' ||
          node.type === 'ul' ||
          node.type === 'numbered-list' ||
          node.type === 'ol')
      ) {
        const isOrdered = node.type === 'numbered-list' || node.type === 'ol';
        for (const item of node.children) {
          if (!isElementNode(item)) continue;
          const isTask = typeof item.checked === 'boolean';
          const listType = isOrdered
            ? 'numbered'
            : isTask
              ? 'task'
              : 'bulleted';
          out.push({
            ...(isTask ? { checked: item.checked } : {}),
            children:
              item.children.length > 0 ? adapt(item.children) : [{ text: '' }],
            indent: 1,
            listType,
            type: paraType,
          });
        }
        continue;
      }
      if ((useCamelTable || useUnifiedTdTable) && node.type === 'table') {
        const rowType = useCamelTable ? 'tableRow' : 'tr';
        const bodyCellType = useCamelTable ? 'tableCell' : 'td';
        const rows: ElementNode[] = [];
        for (const row of node.children) {
          if (!isElementNode(row)) continue;
          const cells: ElementNode[] = [];
          for (const cell of row.children) {
            if (!isElementNode(cell)) continue;
            const cellType = cell.type === 'th' ? headerCellType : bodyCellType;
            const rawKids = adapt(cell.children);
            const hasBlockKid = rawKids.some(
              (k) =>
                isElementNode(k) &&
                (k.type === paraType || k.type === 'heading')
            );
            cells.push({
              children: hasBlockKid
                ? rawKids
                : [
                    {
                      children: rawKids.length > 0 ? rawKids : [{ text: '' }],
                      type: paraType,
                    },
                  ],
              ...(cell.type === 'th' && cellType === bodyCellType
                ? { header: true }
                : {}),
              type: cellType,
            });
          }
          rows.push({
            children: cells,
            type: rowType,
          });
        }
        out.push({
          ...node,
          children: rows,
          type: 'table',
        });
        continue;
      }
      if (useCamelCodeBlock && node.type === 'code-block') {
        const rawText = extractRawCodeText(node.children);
        const { lang, language, meta, ...rest } = node as ElementNode & {
          readonly lang?: unknown;
          readonly language?: unknown;
          readonly meta?: unknown;
        };
        const resolvedLanguage =
          typeof language === 'string' && language.length > 0
            ? language
            : typeof lang === 'string' && lang.length > 0
              ? lang
              : undefined;
        const resolvedMeta =
          typeof meta === 'string' && meta.length > 0 ? meta : undefined;
        out.push({
          ...rest,
          ...(resolvedLanguage !== undefined
            ? { language: resolvedLanguage }
            : {}),
          ...(resolvedMeta !== undefined ? { meta: resolvedMeta } : {}),
          children: useCodeLine
            ? rawText.split('\n').map((line) => ({
                children: [{ text: line }],
                type: 'codeLine',
              }))
            : node.children,
          type: 'codeBlock',
        });
        continue;
      }
      if (useHorizontalRule && node.type === 'hr') {
        out.push({
          ...node,
          children: adapt(node.children),
          type: 'horizontalRule',
        });
        continue;
      }
      if (useImage && node.type === 'img') {
        out.push({
          ...node,
          children: adapt(node.children),
          type: 'image',
        });
        continue;
      }
      if (useSnakeInlineEquation && node.type === 'inlineEquation') {
        out.push({
          ...node,
          children: adapt(node.children),
          type: 'inline_equation',
        });
        continue;
      }
      out.push({
        ...node,
        children: adapt(node.children),
      });
    }
    return out;
  };

  return adapt(blocks);
}

const defaultMarkdownPluginOptions: MarkdownPluginOptions = {};

const hasRichClipboardHtml = (snapshot: unknown): boolean => {
  const getData = (
    snapshot as { readonly getData?: (mime: string) => string } | undefined
  )?.getData;
  if (typeof getData !== 'function') return false;
  const html = getData.call(snapshot, 'text/html');
  if (!html) return false;
  const stripped = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!doctype[^>]*>/gi, '')
    .replace(/<meta\b[^>]*>/gi, '')
    .replace(/<\/?(?:html|head|body)\s*>/gi, '');
  return /<[a-z!/]/i.test(stripped);
};

const looksLikePlainMarkdownFallback = (text: string): boolean =>
  (/\n\s*\n/.test(text) && !/(?:^|\n)(?: {4}|\t)\S/.test(text)) ||
  /\*\*[^*\n]+\*\*/.test(text) ||
  /__[^_\n]+__/.test(text) ||
  /~~[^~\n]+~~/.test(text) ||
  /`[^`\n]+`/.test(text) ||
  /!?\[[^\]]+\]\([^)\s]+\)/.test(text) ||
  /(?:^|\n)#{1,6}\s+\S/.test(text) ||
  /(?:^|\n)```/.test(text) ||
  /(?:^|\n)(?:>\s+\S|[-*+]\s+\S|\d+\.\s+\S)/.test(text);

const extractTransferSliceNodes = (slice: unknown): readonly Descendant[] => {
  if (Array.isArray(slice)) return slice as readonly Descendant[];
  if (slice && typeof slice === 'object') {
    const rec = slice as {
      readonly content?: unknown;
      readonly fragment?: unknown;
    };
    if (Array.isArray(rec.content)) return rec.content as readonly Descendant[];
    if (Array.isArray(rec.fragment)) {
      return rec.fragment as readonly Descendant[];
    }
  }
  return [];
};

interface MarkdownTransferEditorLike {
  readonly read: {
    readonly schema: {
      readonly element: (type: string) => unknown;
    };
  };
}

const resolveMarkdownTransferEditor = (
  editor: unknown,
  state: unknown
): MarkdownTransferEditorLike | null => {
  if (
    editor &&
    typeof editor === 'object' &&
    'read' in editor &&
    (
      editor as {
        readonly read?: { readonly schema?: { readonly element?: unknown } };
      }
    ).read?.schema &&
    typeof (
      editor as {
        readonly read: { readonly schema: { readonly element?: unknown } };
      }
    ).read.schema.element === 'function'
  ) {
    return editor as MarkdownTransferEditorLike;
  }
  if (
    state &&
    typeof state === 'object' &&
    'schema' in state &&
    (state as { readonly schema?: { readonly element?: unknown } }).schema &&
    typeof (state as { readonly schema: { readonly element?: unknown } }).schema
      .element === 'function'
  ) {
    return { read: state } as MarkdownTransferEditorLike;
  }
  return null;
};

const decodeMarkdownTransferSlice = (
  data: unknown,
  editor: unknown,
  state?: unknown
): {
  readonly content: readonly Descendant[];
  readonly openEnd: 0;
  readonly openStart: 0;
} | null => {
  if (typeof data !== 'string' || data.trim().length === 0) return null;
  const rawNodes = deserializeMarkdown(data);
  if (rawNodes.length === 0) return null;
  const schemaHost = resolveMarkdownTransferEditor(editor, state);
  const content = schemaHost
    ? adaptParsedBlocksToEditorSchema(rawNodes, schemaHost)
    : rawNodes;
  return { content, openEnd: 0, openStart: 0 };
};

const PLAIN_TEXT_CODE_BLOCK_TYPES = new Set([
  'code-block',
  'code-line',
  'codeBlock',
  'codeLine',
  'code_block',
  'code_line',
]);

const isSelectionInsidePlainTextElement = (
  editor: unknown,
  state: unknown
): boolean => {
  const readHost =
    editor &&
    typeof editor === 'object' &&
    'read' in editor &&
    (editor as { readonly read?: unknown }).read &&
    typeof (editor as { readonly read?: unknown }).read === 'object'
      ? (editor as { readonly read: Record<string, unknown> }).read
      : state && typeof state === 'object'
        ? (state as Record<string, unknown>)
        : null;
  if (!readHost) return false;

  const rawSel =
    typeof readHost.selection === 'function'
      ? (readHost.selection as () => unknown)()
      : readHost.selection &&
          typeof readHost.selection === 'object' &&
          typeof (readHost.selection as { readonly value?: unknown }).value ===
            'function'
        ? (readHost.selection as { readonly value: () => unknown }).value()
        : null;
  if (!rawSel || typeof rawSel !== 'object') return false;

  const schema =
    readHost.schema && typeof readHost.schema === 'object'
      ? (readHost.schema as {
          readonly element?: (type: string) => unknown;
          readonly getElementSlicePolicy?: (
            input: ElementNode | string
          ) => { readonly plainText?: boolean } | undefined;
        })
      : null;

  const readNodeAt = (
    path: readonly number[],
    root: string | undefined
  ): unknown => {
    if (typeof readHost.node === 'function') {
      return (readHost.node as (p: readonly number[], r?: string) => unknown)(
        path,
        root
      );
    }
    const nodesHelper = readHost.nodes as
      | { readonly get?: (p: readonly number[], r?: string) => unknown }
      | undefined;
    const entry = nodesHelper?.get?.(path, root);
    return Array.isArray(entry) ? entry[0] : entry;
  };

  const isPlainTextPath = (
    path: readonly number[],
    root: string | undefined
  ): boolean => {
    for (let depth = path.length; depth >= 1; depth -= 1) {
      const node = readNodeAt(path.slice(0, depth), root);
      if (!isElementNode(node)) continue;
      if (PLAIN_TEXT_CODE_BLOCK_TYPES.has(node.type)) return true;
      if (schema?.getElementSlicePolicy?.(node)?.plainText === true) {
        return true;
      }
      const elDef = schema?.element?.(node.type) as
        | { readonly slice?: { readonly plainText?: boolean } }
        | undefined;
      if (elDef?.slice?.plainText === true) return true;
    }
    return false;
  };

  const sel = rawSel as Record<string, unknown>;
  const root = typeof sel.root === 'string' ? sel.root : undefined;

  if (
    sel.kind === 'multi-range' &&
    Array.isArray(sel.ranges) &&
    sel.ranges.length > 0
  ) {
    return sel.ranges.every((r) => {
      if (!r || typeof r !== 'object') return false;
      const rec = r as {
        readonly anchor?: { readonly path?: unknown; readonly root?: unknown };
        readonly focus?: { readonly path?: unknown; readonly root?: unknown };
      };
      if (!Array.isArray(rec.anchor?.path) || !Array.isArray(rec.focus?.path)) {
        return false;
      }
      const anchorPoint = rec.anchor;
      const rRoot =
        typeof anchorPoint.root === 'string' ? anchorPoint.root : root;
      return (
        isPlainTextPath(rec.anchor.path as readonly number[], rRoot) &&
        isPlainTextPath(rec.focus.path as readonly number[], rRoot)
      );
    });
  }

  if (
    'anchor' in sel &&
    'focus' in sel &&
    sel.anchor &&
    sel.focus &&
    typeof sel.anchor === 'object' &&
    typeof sel.focus === 'object'
  ) {
    const anchor = sel.anchor as {
      readonly path?: unknown;
      readonly root?: unknown;
    };
    const focus = sel.focus as {
      readonly path?: unknown;
      readonly root?: unknown;
    };
    if (!Array.isArray(anchor.path) || !Array.isArray(focus.path)) {
      return false;
    }
    const selRoot = typeof anchor.root === 'string' ? anchor.root : root;
    return (
      isPlainTextPath(anchor.path as readonly number[], selRoot) &&
      isPlainTextPath(focus.path as readonly number[], selRoot)
    );
  }

  return false;
};

const markdownDataTransferFormats = Object.freeze([
  {
    decode: (ctx: {
      readonly data?: unknown;
      readonly editor?: unknown;
      readonly state?: unknown;
    }) => decodeMarkdownTransferSlice(ctx.data, ctx.editor, ctx.state),
    encode: (ctx: { readonly slice?: unknown }) => {
      const nodes = extractTransferSliceNodes(ctx.slice);
      if (nodes.length === 0) return '';
      const serialized = serializeMarkdownString(nodes);
      if (!serialized) return '';
      return serialized.endsWith('\n') ? serialized : `${serialized}\n`;
    },
    mimeType: 'text/markdown',
    priority: 20,
  },
  {
    accept: (ctx: {
      readonly data?: unknown;
      readonly editor?: unknown;
      readonly snapshot?: unknown;
      readonly state?: unknown;
    }) =>
      typeof ctx.data === 'string' &&
      ctx.data.trim().length > 0 &&
      !hasRichClipboardHtml(ctx.snapshot) &&
      !isSelectionInsidePlainTextElement(ctx.editor, ctx.state) &&
      looksLikePlainMarkdownFallback(ctx.data),
    decode: (ctx: {
      readonly data?: unknown;
      readonly editor?: unknown;
      readonly state?: unknown;
    }) => decodeMarkdownTransferSlice(ctx.data, ctx.editor, ctx.state),
    mimeType: 'text/plain',
    priority: -10,
  },
]);

/** Editor plugin providing Markdown parse, serialize, clipboard, and mdast APIs. */
export const MarkdownPlugin = definePlugin({
  ...({
    dataTransferFormats: markdownDataTransferFormats,
  } as unknown as Record<string, never>),
  api: ({ editor, state }): MarkdownApi => {
    const readPluginStoreField = (key: string, field: string): unknown => {
      try {
        const ed = editor as unknown as {
          readonly kit?: {
            readonly pluginsByKey?: ReadonlyMap<
              string,
              { readonly handle: unknown }
            >;
          };
          readonly plugin?: (handle: unknown) => {
            readonly installed?: boolean;
            readonly store?: { readonly get?: (k: string) => unknown };
          };
        };
        const handle = ed.kit?.pluginsByKey?.get(key)?.handle;
        if (!handle) return undefined;
        const plugin = ed.plugin?.(handle);
        if (!plugin?.installed) return undefined;
        return plugin.store?.get?.(field);
      } catch {
        return undefined;
      }
    };
    const readDatabaseSnapshots = (): Readonly<
      Record<string, unknown>
    > | null => {
      const snaps = readPluginStoreField('database', 'exportSnapshots');
      return snaps && typeof snaps === 'object'
        ? (snaps as Readonly<Record<string, unknown>>)
        : null;
    };
    const readLinkAllowedSchemes = (): readonly string[] | undefined => {
      const schemes = readPluginStoreField('link', 'allowedSchemes');
      return Array.isArray(schemes) &&
        schemes.every((s): s is string => typeof s === 'string')
        ? schemes
        : undefined;
    };
    const readParseContext = (): MarkdownInternalParseContext => {
      const allowedSchemes = readLinkAllowedSchemes();
      const math = readRemarkMathConfig(state.get('remarkPlugins'));
      return {
        ...(allowedSchemes ? { allowedSchemes } : {}),
        ...(math ? { math } : {}),
      };
    };
    const api: MarkdownApi = {
      decodeMdast: (ast: MdRoot, options?: MarkdownAstDecodePolicy) => {
        const res = decodeMdast(ast, options);
        if (!res.ok) return res;
        return {
          ...res,
          document: {
            ...res.document,
            children: adaptParsedBlocksToEditorSchema(
              res.document.children,
              editor
            ),
          },
        };
      },
      deserialize: (md: string) =>
        adaptParsedBlocksToEditorSchema(
          deserializeMarkdown(md, readParseContext()),
          editor
        ),
      encodeMdast: (options?: MarkdownAstEditorEncodeOptions) =>
        encodeMdast(options?.document ?? editor.read.value(), options),
      parse: (source: string, options?: MarkdownParsePolicy) => {
        const res = parseMarkdownDocument(source, options, readParseContext());
        if (!res.ok) return res;
        return {
          ...res,
          document: {
            ...res.document,
            children: adaptParsedBlocksToEditorSchema(
              res.document.children,
              editor
            ),
          },
        };
      },
      parseInline: (
        source: string,
        options?: MarkdownParsePolicy
      ): MarkdownSliceParseResult => {
        const byteErr = checkMarkdownSourceByteLimit(source, options?.limits);
        if (byteErr) return { diagnostics: [byteErr], ok: false };
        const content = parseInlineMarkdown(
          source,
          true,
          undefined,
          0,
          undefined,
          readParseContext()
        );
        const treeErr = checkParsedNodesLimits(content, options?.limits);
        if (treeErr) return { diagnostics: [treeErr], ok: false };
        return {
          diagnostics: [],
          ok: true,
          slice: {
            content,
            openEnd: 0,
            openStart: 0,
          },
        };
      },
      parsePlaceholders: (
        source: string,
        options: MarkdownPlaceholderParseOptions
      ): MarkdownPlaceholderParseResult => {
        const byteErr = checkMarkdownSourceByteLimit(source, options?.limits);
        if (byteErr) return { diagnostics: [byteErr], ok: false };
        const nodeCounter = { count: 0 };
        const limitErr = checkParsedNodesLimits(
          [],
          options?.limits,
          nodeCounter
        );
        if (limitErr) return { diagnostics: [limitErr], ok: false };
        const normalizedSource = source.includes('\r')
          ? source.replace(/\r\n?/gu, '\n')
          : source;
        const [body] = splitMarkdownFrontmatter(normalizedSource);
        const tag = (options?.tag ?? options?.tagName ?? '').trim();
        const maxNodes = options?.limits?.maxNodes;
        const maxDepth = options?.limits?.maxDepth;
        const parseCtx = readParseContext();
        const segments: MarkdownPlaceholderSegment[] = [];
        const pushNodes = (chunk: string): MarkdownErrorDiagnostic | null => {
          const nodes = parseBlocksWithExactSpans(
            chunk,
            0,
            maxNodes !== undefined
              ? Math.max(0, maxNodes - nodeCounter.count)
              : undefined,
            undefined,
            0,
            parseCtx
          ).children;
          const err = checkParsedNodesLimits(
            nodes,
            options?.limits,
            nodeCounter
          );
          if (err) return err;
          segments.push({
            kind: 'nodes',
            nodes: adaptParsedBlocksToEditorSchema(nodes, editor),
          });
          return null;
        };

        if (!tag || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(tag)) {
          const err = pushNodes(body);
          return err
            ? { diagnostics: [err], ok: false }
            : { diagnostics: [], ok: true, segments };
        }
        let cursor = 0;
        for (const [start, end, ref] of extractPlaceholdersFromBody(
          body,
          tag
        )) {
          const before = body.slice(cursor, start);
          if (before.trim().length > 0) {
            const err = pushNodes(before);
            if (err) return { diagnostics: [err], ok: false };
          }
          if (maxDepth !== undefined && maxDepth < 1) {
            return {
              diagnostics: [
                markdownLimitError(
                  'maxDepth',
                  1,
                  maxDepth,
                  `Markdown depth (1) exceeds maxDepth (${maxDepth}).`
                ),
              ],
              ok: false,
            };
          }
          nodeCounter.count += 1;
          if (maxNodes !== undefined && nodeCounter.count > maxNodes) {
            return {
              diagnostics: [
                markdownLimitError(
                  'maxNodes',
                  nodeCounter.count,
                  maxNodes,
                  `Markdown node count (${nodeCounter.count}) exceeds maxNodes (${maxNodes}).`
                ),
              ],
              ok: false,
            };
          }
          segments.push({ kind: 'placeholder', ref });
          cursor = end;
        }
        const tail = body.slice(cursor);
        if (tail.trim().length > 0 || segments.length === 0) {
          const err = pushNodes(tail);
          if (err) return { diagnostics: [err], ok: false };
        }
        return { diagnostics: [], ok: true, segments };
      },
      parseSlice: (
        source: string,
        options?: MarkdownParsePolicy
      ): MarkdownSliceParseResult => {
        const byteErr = checkMarkdownSourceByteLimit(source, options?.limits);
        if (byteErr) return { diagnostics: [byteErr], ok: false };
        const content = deserializeMarkdown(source, readParseContext());
        const treeErr = checkParsedNodesLimits(content, options?.limits);
        if (treeErr) return { diagnostics: [treeErr], ok: false };
        return {
          diagnostics: [],
          ok: true,
          slice: {
            content: adaptParsedBlocksToEditorSchema(content, editor),
            openEnd: 0,
            openStart: 0,
          },
        };
      },
      serialize: (
        sourceOrOptions?:
          | DocumentValue
          | readonly Descendant[]
          | MarkdownSerializeOptions
      ): MarkdownSerializeResult => {
        const isDirectSource =
          sourceOrOptions !== undefined &&
          sourceOrOptions !== null &&
          (Array.isArray(sourceOrOptions) ||
            (typeof sourceOrOptions === 'object' &&
              'children' in sourceOrOptions));
        const opts =
          isDirectSource || sourceOrOptions === null
            ? undefined
            : (sourceOrOptions as MarkdownSerializeOptions | undefined);
        const target = isDirectSource
          ? (sourceOrOptions as DocumentValue | readonly Descendant[])
          : (opts?.document ?? editor.read.value());
        const allowedSchemes = readLinkAllowedSchemes();
        return serializeMarkdownWithDiagnostics(target, opts, {
          ...(allowedSchemes ? { allowedSchemes } : {}),
          databaseSnapshots: readDatabaseSnapshots(),
          editor,
          kit: (editor as unknown as { readonly kit?: unknown }).kit ?? null,
        });
      },
      stream: (options?: MarkdownStreamOptions) =>
        createMarkdownStream(
          options,
          (nodes) => adaptParsedBlocksToEditorSchema(nodes, editor),
          readParseContext()
        ),
    };
    return api;
  },
  formats: {
    markdown: {
      deserialize: (input) =>
        typeof input === 'string' ? deserializeMarkdown(input) : [],
      serialize: (node) =>
        serializeMarkdownString(
          Array.isArray(node) ? (node as Descendant[]) : [node as Descendant]
        ),
    },
  },
  key: 'markdown',
  options: defaultMarkdownPluginOptions,
  stateFields: (): MarkdownPluginState => ({
    plainMarks: null,
    remarkPlugins: [],
    remarkStringifyOptions: null,
  }),
});
