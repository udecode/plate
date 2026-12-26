import {
  type Descendant,
  type Editor,
  EditorHtmlApiPort,
  type EditorHtmlPortApi,
  facet,
  formatFacet,
  hasPlugin,
  HtmlCodecPort,
  type HtmlCodecPortApi,
  isElementNode,
  pluginOptions,
} from '../core';
import { getRawSession } from '../core/commit-pipeline';
import { escapeHtmlAttr } from '../core/render-values';
import {
  assertOptionsObject,
  type FormatLossPolicy,
  partitionErrorFirstDiagnostics,
  resolveLossPolicy,
  resolveTextParseLimits,
  type TextParseLimits,
} from '../interchange/conversion-laws';
import {
  decodeListAwareHtmlViaCompiler,
  type ListHtmlDiagnostic,
  type ListHtmlMode,
} from './compiler';
import { htmlSerialize } from './editor-html';
import { parseStyleDeclarations } from './html-parse';
import { words } from './html-scan';
import type { CodecHtmlAstElement as AstEl } from './htmlParserBackend.types.internal';
import {
  getBaseEditorHtmlApi,
  indentTargetTypes,
  type ListMarkerReader,
  NUMBERED_ONLY_LIST_STYLES,
  num,
  resolveIndentOptions,
  type ResolvedListLevels,
} from './list-shared';

type BaseHtmlRuntimeApi = {
  readonly deserialize?: (html?: string) => readonly Descendant[];
  readonly parseDocument?: (
    html?: string,
    options?: Record<string, unknown>
  ) => {
    readonly diagnostics?: readonly ListHtmlDiagnostic[];
    readonly document?: {
      readonly children: readonly Descendant[];
      readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
    };
    readonly ok?: boolean;
  };
};
type SessionPortHost = {
  readonly replacePort?: (token: unknown, impl: unknown) => void;
  readonly unregisterPort?: (token: unknown, impl: unknown) => void;
};

const VALID_ALIGNS = words('center end justify left right start');
const MARKER_ATTRS = [
  'data-editor-html-list-type',
  'data-editor-html-list-id',
  'data-editor-html-list-start',
  'data-editor-html-list-restart',
  'data-editor-html-checked',
  'data-editor-html-list-style',
  'data-editor-html-list-levels',
  'data-editor-html-indent',
  'data-indent',
] as const;
const MARKERS = [
  '<ul',
  '<ol',
  '<li',
  'editor-image',
  'data-editor-html-indent',
  'data-editor-html-indent-start',
  'data-indent',
  'data-editor-html-list-',
  'data-editor-html-checked',
  'margin-left',
  'margin-right',
  'margin-inline-start',
  'margin-inline-end',
  'text-indent',
] as const;
const PX_UNIT: Record<string, number> = {
  cm: 96 / 2.54,
  em: 16,
  in: 96,
  mm: 96 / 25.4,
  pt: 96 / 72,
  px: 1,
  rem: 16,
};
let seq = 0;

const safeInt = (raw?: string) => {
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : undefined;
};
const parseLevels = (raw?: string): ResolvedListLevels | undefined => {
  if (!raw) return undefined;
  try {
    const p: unknown = JSON.parse(raw);
    return p && typeof p === 'object' && !Array.isArray(p)
      ? (p as ResolvedListLevels)
      : undefined;
  } catch {
    return undefined;
  }
};

const stripLiCheckbox = (listTag: string, liEl: AstEl) => {
  const cur = liEl.attrs['data-editor-html-checked'];
  if (cur === 'true' || cur === 'false') return;
  let state: boolean | undefined;
  const walk = (p: AstEl): boolean => {
    for (let i = 0; i < p.children.length; i += 1) {
      const c = p.children[i];
      if (c.kind === 'text') {
        if (!c.text.trim()) continue;
        const m =
          listTag === 'ul' ? /^\s*\[([ xX])\](?:\s+|$)/.exec(c.text) : null;
        if (m) {
          state = m[1].toLowerCase() === 'x';
          c.text = c.text.slice(m[0].length);
          return true;
        }
        return false;
      }
      if (c.tag === 'input' && c.attrs.type?.toLowerCase() === 'checkbox') {
        state = Object.hasOwn(c.attrs, 'checked');
        p.children.splice(i, 1);
        const next = p.children[i];
        if (next?.kind === 'text') next.text = next.text.replace(/^\s+/, '');
        return true;
      }
      const cls = c.attrs.class?.split(/\s+/) ?? [];
      if (cls.includes('checkbox')) {
        state = cls.includes('checkbox-on');
        p.children.splice(i, 1);
        return true;
      }
      if (
        c.tag === 'ul' ||
        c.tag === 'ol' ||
        !['p', 'div', 'span', 'label'].includes(c.tag)
      ) {
        return false;
      }
      if (walk(c)) return true;
      if (c.children.some((g) => g.kind === 'element' || g.text.trim())) {
        return false;
      }
    }
    return false;
  };
  walk(liEl);
  if (state !== undefined) {
    liEl.attrs['data-editor-html-checked'] = String(state);
    liEl.attrs['data-editor-html-list-type'] = 'task';
  }
};

const createListHtmlMode = (
  editor: Editor,
  parseOptions: Record<string, unknown> | undefined,
  diagnostics: ListHtmlDiagnostic[],
  resolveMarker?: ListMarkerReader
): ListHtmlMode => {
  const listOpts = pluginOptions(editor, 'list') ?? {};
  const listTargets = new Set(indentTargetTypes(listOpts));
  const indentOpts = pluginOptions(editor, 'indent') ?? {};
  const continuationTargets = new Set(
    indentTargetTypes(indentOpts.targetPlugins ? indentOpts : listOpts)
  );
  if (!Array.isArray(listOpts.targetPlugins)) listTargets.add('image');
  const keys = editor.state.plugins.pluginKeys;
  const hasAlign = keys.has('textAlign') || keys.has('align');
  const hasLh = keys.has('lineHeight');
  const hasIndent = keys.has('indent');
  const hasList = keys.has('list');
  const { indentMax, offset, unit } = resolveIndentOptions(indentOpts);
  const cssLen = (v?: string) => {
    const m = v?.trim().match(/^(-?\d*\.?\d+)(px|em|rem|pt|in|cm|mm)?$/i);
    const n = m
      ? (Number(m[1]) * (PX_UNIT[m[2]?.toLowerCase() ?? 'px'] ?? 1)) /
        (PX_UNIT[unit] ?? 1)
      : 0;
    return Number.isFinite(n) ? n : 0;
  };
  const remapped = new Map<string, string>();
  const nextListId = () => `list_${(seq += 1)}`;
  const resolveId = (raw: string | undefined, fb: string) => {
    if (!raw) return fb;
    let m = remapped.get(raw);
    if (!m) remapped.set(raw, (m = nextListId()));
    return m;
  };
  const extractBlockStyleProps = (el: AstEl, includeIndent = true) => {
    const out: Record<string, unknown> = {};
    const css = parseStyleDeclarations(el.attrs.style);
    const align = hasAlign ? css['text-align']?.trim().toLowerCase() : '';
    if (align && VALID_ALIGNS.has(align)) out.textAlign = align;
    if (hasLh && css['line-height']) {
      const raw = css['line-height'].trim();
      const pct = /^(\d+(?:\.\d+)?)%$/.exec(raw);
      const val = pct
        ? Math.round(Number(pct[1])) / 100
        : /^\d+(?:\.\d+)?$/.test(raw)
          ? Number(raw)
          : Number.NaN;
      if (Number.isFinite(val) && val > 0) out.lineHeight = val;
    }
    if (includeIndent && hasIndent) {
      const rtl = el.attrs.dir?.toLowerCase() === 'rtl';
      const margin =
        cssLen(css['margin-inline-start']) ||
        cssLen(css[rtl ? 'margin-right' : 'margin-left']);
      const end =
        cssLen(css['margin-inline-end']) ||
        cssLen(css[rtl ? 'margin-left' : 'margin-right']);
      const line = cssLen(css['text-indent']);
      const start = Number(el.attrs['data-editor-html-indent-start']);
      const level =
        safeInt(
          el.attrs['data-editor-html-indent'] ?? el.attrs['data-indent']
        ) ?? Math.round(margin / offset);
      if (Number.isFinite(start) && start > 0) out.indentStart = start;
      else if (Number.isSafeInteger(level) && level > 0 && indentMax > 0) {
        out.indent = Math.min(level, indentMax);
      }
      if (end > 0) out.indentEnd = end;
      if (line) out.firstLineIndent = line;
    }
    return out;
  };
  const extractListAttrs: ListHtmlMode['extractListAttrs'] = (el, ctx) => {
    if (ctx && !hasList) return extractBlockStyleProps(el);
    if (!ctx && !MARKER_ATTRS.some((k) => Object.hasOwn(el.attrs, k))) {
      return null;
    }
    const listEl = ctx?.listEl;
    const rawId =
      el.attrs['data-editor-html-list-id'] ||
      listEl?.attrs['data-editor-html-list-id'] ||
      undefined;
    const hasMarkers =
      Boolean(
        listEl && Object.hasOwn(listEl.attrs, 'data-editor-html-list-id')
      ) || MARKER_ATTRS.slice(0, 4).some((k) => Object.hasOwn(el.attrs, k));
    const rawChecked =
      el.attrs['data-editor-html-checked'] ??
      (ctx ? el.attrs['data-checked'] : undefined);
    const checked =
      rawChecked === 'true' ? true : rawChecked === 'false' ? false : undefined;
    const rawType = el.attrs['data-editor-html-list-type'];
    const listType =
      rawType === 'bulleted' || rawType === 'numbered' || rawType === 'task'
        ? rawType
        : checked !== undefined
          ? 'task'
          : listEl?.tag === 'ol'
            ? 'numbered'
            : listEl
              ? 'bulleted'
              : undefined;
    const aria =
      ctx && !hasMarkers ? safeInt(el.attrs['aria-level']) : undefined;
    const parsedInd =
      aria && aria > 0
        ? aria
        : (safeInt(el.attrs['data-editor-html-indent']) ??
          (ctx ? Number(extractBlockStyleProps(el).indent) : undefined));
    const indent =
      parsedInd && parsedInd > 0
        ? parsedInd
        : ctx
          ? ctx.depth
          : listType
            ? 1
            : undefined;
    const listId = ctx
      ? resolveId(rawId, ctx.fallbackId)
      : rawId
        ? resolveId(rawId, nextListId())
        : undefined;
    const olStart =
      ctx && !rawId && ctx.isFirst && listEl?.tag === 'ol'
        ? safeInt(listEl.attrs.start)
        : undefined;
    const listStart =
      safeInt(el.attrs['data-editor-html-list-start']) ??
      (olStart !== 1 ? olStart : undefined);
    const listRestart = safeInt(el.attrs['data-editor-html-list-restart']);
    const listLevels = parseLevels(
      el.attrs['data-editor-html-list-levels'] ??
        (listEl?.attrs['data-editor-html-list-id'] === rawId
          ? listEl?.attrs['data-editor-html-list-levels']
          : undefined)
    );
    const rawStyle = el.attrs['data-editor-html-list-style'];
    const cssStyle =
      ctx && !hasMarkers && !rawStyle
        ? (
            parseStyleDeclarations(el.attrs.style)['list-style-type'] ??
            parseStyleDeclarations(listEl?.attrs.style)['list-style-type']
          )
            ?.trim()
            .toLowerCase()
        : undefined;
    const css =
      cssStyle &&
      cssStyle !== 'none' &&
      !(listType === 'bulleted' && cssStyle === 'disc') &&
      !(listType === 'numbered' && cssStyle === 'decimal')
        ? cssStyle
        : undefined;
    const listStyle =
      listType !== 'task'
        ? rawStyle || css
        : rawStyle === 'no-strikethrough'
          ? rawStyle
          : undefined;
    const out: Record<string, unknown> = {
      ...(checked !== undefined ? { checked } : {}),
      ...(indent !== undefined ? { indent } : {}),
      ...(listId !== undefined ? { listId } : {}),
      ...(listLevels !== undefined ? { listLevels } : {}),
      ...(listRestart !== undefined ? { listRestart } : {}),
      ...(listStart !== undefined ? { listStart } : {}),
      ...(listStyle !== undefined ? { listStyle } : {}),
      ...(listType !== undefined ? { listType } : {}),
    };
    return ctx || Object.keys(out).length ? out : null;
  };
  return {
    continuationTargets,
    extractBlockStyleProps,
    extractListAttrs,
    listTargets,
    loss: (action, tag, message, attribute) => {
      diagnostics.push({
        action,
        code: 'html-unsupported-content',
        kind: attribute ? 'attribute' : 'element',
        message,
        severity:
          parseOptions?.lossPolicy === 'allow' ||
          (attribute && parseOptions?.lossPolicy !== 'reject')
            ? 'warning'
            : 'error',
        source: { kind: 'tree', tag, ...(attribute ? { attribute } : {}) },
      });
    },
    nextListId,
    numberedOnlyStyles: NUMBERED_ONLY_LIST_STYLES,
    parseOptions,
    resolveMarker,
    stripLiCheckbox,
  };
};

const swapPort = <T>(
  ed: Editor,
  host: SessionPortHost,
  token: Parameters<Editor['getPort']>[0],
  impl: T,
  prior: T | undefined
) => {
  if (
    typeof host?.replacePort !== 'function' ||
    typeof host?.unregisterPort !== 'function'
  ) {
    return undefined;
  }
  host.replacePort(token, impl);
  return () => {
    if (ed.getPort(token) !== impl) return;
    if (prior) host.replacePort?.(token, prior);
    else host.unregisterPort?.(token, impl);
  };
};

export function activateListHtml(ed: Editor, resolveMarker?: ListMarkerReader) {
  if (!hasPlugin(ed, 'html')) return undefined;
  const priorHtmlPort = ed.getPort(EditorHtmlApiPort);
  const htmlApi = { ...priorHtmlPort } as Record<string | symbol, unknown>;
  const getBase = () =>
    (getBaseEditorHtmlApi(ed) ?? priorHtmlPort) as unknown as
      | BaseHtmlRuntimeApi
      | undefined;
  const portHost = (getRawSession(ed) ??
    ed.getSession()) as unknown as SessionPortHost;

  const preparedTypes = new Set<string>();
  for (const [key, codec] of facet(ed, formatFacet).get('html') ?? []) {
    if (
      codec &&
      typeof codec === 'object' &&
      'prepareDocument' in codec &&
      codec.prepareDocument
    ) {
      preparedTypes.add(key);
    }
  }
  const usesRoots = [...ed.state.schema.nodes.values()].some(
    (s) => s.contentRoots && Object.keys(s.contentRoots).length > 0
  );
  const hasPrepared = (items: readonly Descendant[]): boolean =>
    items.some(
      (i) =>
        isElementNode(i) &&
        (preparedTypes.has(i.type) || hasPrepared(i.children))
    );
  const parsePrepared = (html: string, options?: Record<string, unknown>) => {
    if (!preparedTypes.size && !usesRoots) return undefined;
    const res = getBase()?.parseDocument?.(html, options);
    return res &&
      (!res.ok ||
        res.document?.roots ||
        hasPrepared(res.document?.children ?? []))
      ? res
      : undefined;
  };

  const { nodes } = ed.state.schema;
  const useH = nodes.has('heading') && !nodes.has('h1');
  const useCell =
    (nodes.has('tableCell') || nodes.has('table')) && !nodes.has('td');
  const useRow =
    (nodes.has('tableRow') || nodes.has('table')) && !nodes.has('tr');
  const imgType = nodes.has('img')
    ? 'img'
    : nodes.has('image')
      ? 'image'
      : undefined;
  const adapt = (list: readonly Descendant[]): Descendant[] =>
    list.flatMap<Descendant>((n) => {
      if (!isElementNode(n)) return n;
      if (n.type === 'img' && !imgType) return [];
      const children = adapt(n.children);
      if (useH && /^h[1-6]$/.test(n.type)) {
        return { ...n, children, level: Number(n.type[1]), type: 'heading' };
      }
      if (useCell && (n.type === 'td' || n.type === 'th')) {
        return {
          ...n,
          children,
          ...(n.type === 'th' ? { header: true } : {}),
          type: 'tableCell',
        };
      }
      if (useRow && n.type === 'tr') {
        return { ...n, children, type: 'tableRow' };
      }
      if (imgType === 'image' && n.type === 'img') {
        return { ...n, children, type: 'image' };
      }
      return children === n.children ? n : { ...n, children };
    });

  const decode = (
    html: string,
    parseOptions: Record<string, unknown> | undefined,
    diagnostics: ListHtmlDiagnostic[]
  ) => {
    if (!html || !MARKERS.some((m) => html.includes(m))) {
      const parsed = getBase()?.parseDocument?.(html, parseOptions);
      if (parsed?.diagnostics?.length) diagnostics.push(...parsed.diagnostics);
      return adapt(
        parsed?.ok && parsed.document
          ? parsed.document.children
          : (getBase()?.deserialize?.(html) ?? [])
      );
    }
    return decodeListAwareHtmlViaCompiler(
      html,
      ed,
      createListHtmlMode(ed, parseOptions, diagnostics, resolveMarker),
      diagnostics
    );
  };
  const deserialize = (html = '') => {
    const src = typeof html === 'string' ? html : '';
    const res = parsePrepared(src);
    return res?.ok && res.document
      ? [...res.document.children]
      : [...decode(src, undefined, [])];
  };

  const priorCodec = ed.getPort(HtmlCodecPort);
  let disposed = false;
  const listHtmlCodec: HtmlCodecPortApi = {
    parse: deserialize,
    serialize: (list) => {
      const ser = (items: readonly Descendant[]) => {
        if (priorCodec) return priorCodec.serialize(items);
        const res = htmlSerialize(ed, { children: items });
        return res.ok ? res.data : '';
      };
      portHost.unregisterPort?.(HtmlCodecPort, listHtmlCodec);
      try {
        const { offset, unit } = resolveIndentOptions(
          pluginOptions(ed, 'indent')
        );
        const validUnit = /^[a-z%]+$/i.test(unit);
        return list
          .map((node) => {
            const body = ser([node]);
            if (!isElementNode(node)) return body;
            const attrs: string[] = [];
            const css: string[] = [];
            const attr = (k: string, v: unknown) => {
              if (
                typeof v === 'number' ||
                typeof v === 'boolean' ||
                typeof v === 'string'
              ) {
                attrs.push(
                  `data-editor-html-${k}="${escapeHtmlAttr(String(v))}"`
                );
              }
            };
            const len = (k: string, v: unknown) => {
              if (validUnit && typeof v === 'number' && Number.isFinite(v)) {
                css.push(`${k}: ${v}${unit}`);
              }
            };
            attr('indent', node.indent);
            attr('indent-start', node.indentStart);
            len(
              'margin-left',
              node.indentStart ??
                (node.indent ? num(node.indent) * offset : undefined)
            );
            len('margin-right', node.indentEnd);
            len('text-indent', node.firstLineIndent);
            const marker = resolveMarker?.(list, node);
            if (marker) {
              const tag = marker.type === 'numbered' ? 'ol' : 'ul';
              attr('list-type', marker.type);
              attr('list-id', node.listId ?? 'default');
              attr('list-start', node.listStart);
              attr('list-restart', node.listRestart);
              attr('checked', node.checked);
              attr('list-style', node.listStyle);
              if (node.listLevels) {
                attr('list-levels', JSON.stringify(node.listLevels));
              }
              if (/^[a-z0-9-]+$/i.test(marker.cssStyle)) {
                css.push(`list-style-type: ${marker.cssStyle}`);
              }
              return `<${tag}${marker.ordinal === undefined ? '' : ` start="${marker.ordinal}"`}><li ${attrs.join(' ')} style="${escapeHtmlAttr(css.join('; '))}">${body}</li></${tag}>`;
            }
            if (css.length) {
              attrs.push(`style="${escapeHtmlAttr(css.join('; '))}"`);
            }
            return attrs.length
              ? body.replace(
                  /^<([a-z0-9]+)/i,
                  (_: string, tag: string) => `<${tag} ${attrs.join(' ')}`
                )
              : body;
          })
          .join('');
      } finally {
        if (!disposed) portHost.replacePort?.(HtmlCodecPort, listHtmlCodec);
        else if (priorCodec && ed.getPort(HtmlCodecPort) === undefined) {
          portHost.replacePort?.(HtmlCodecPort, priorCodec);
        }
      }
    },
  };
  const unregCodec = swapPort(
    ed,
    portHost,
    HtmlCodecPort,
    listHtmlCodec,
    priorCodec
  );
  htmlApi[Symbol.for('platejs.vnext.listAwareHtml')] = true;
  const parse = (html = '', parseOptions?: Record<string, unknown>) => {
    assertOptionsObject('HTML parse', parseOptions, true);
    resolveLossPolicy(parseOptions?.lossPolicy as FormatLossPolicy | undefined);
    resolveTextParseLimits(
      'HTML',
      parseOptions?.limits as Partial<TextParseLimits> | undefined
    );
    const parsed = parsePrepared(html, parseOptions);
    if (parsed) {
      return parsed.ok ? { ...parsed, data: parsed.document } : parsed;
    }
    const diagnostics: ListHtmlDiagnostic[] = [];
    const document = { children: decode(html, parseOptions, diagnostics) };
    const partitioned = partitionErrorFirstDiagnostics(diagnostics);
    return partitioned
      ? { diagnostics: partitioned, ok: false }
      : { data: document, diagnostics, document, ok: true };
  };
  htmlApi.deserialize = deserialize;
  htmlApi.parse = parse;
  htmlApi.parseDocument = parse;
  htmlApi.parseSlice = (html = '', parseOptions?: Record<string, unknown>) => {
    const parsed = parse(html, parseOptions);
    if (!parsed.ok || !parsed.document) return parsed;
    const slice = {
      content: parsed.document.children,
      ...('roots' in parsed.document ? { roots: parsed.document.roots } : {}),
      openEnd: 0,
      openStart: 0,
    };
    return { data: slice, diagnostics: parsed.diagnostics, ok: true, slice };
  };
  const unregHtml = swapPort(
    ed,
    portHost,
    EditorHtmlApiPort,
    htmlApi as unknown as EditorHtmlPortApi,
    priorHtmlPort
  );
  return () => {
    disposed = true;
    unregHtml?.();
    unregCodec?.();
  };
}
